package com.mytaillog.core.db

import app.cash.sqldelight.db.QueryResult
import app.cash.sqldelight.db.SqlDriver
import app.cash.sqldelight.db.SqlPreparedStatement
import com.mytaillog.core.db.mirror.MirrorDatabase
import com.mytaillog.core.domain.PullPage
import com.mytaillog.core.domain.PullSink
import com.mytaillog.core.domain.SyncChange
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.longOrNull

const val MIRROR_DB = "mirror.db"
const val OUTBOX_DB = "outbox.db"

/** A page row as the page cache needs it: its id, aircraft and `updated_at` (the image URL's version). */
data class MirrorPage(val id: String, val aircraftId: String, val version: String?)

/**
 * mirror.db: server truth (05 §6.2, §6.3). Applies pulled pages to the typed tables
 * (unknown tables to unknown_record), keeps the cursor, and takes the rows the push
 * endpoint returns. The typed writes are built from [MirrorTables], one code path for
 * every table.
 */
class MirrorStore(private val driver: SqlDriver, searchMode: SearchIndex.Mode? = null) : PullSink {
    val db = MirrorDatabase(driver)

    /** In-app search over this mirror (06 M-ASK-01), updated in the same transaction as each row. */
    val search = SearchIndex(driver, searchMode)

    init {
        // A mirror that predates the index (or an older index): fill it once from the rows already here.
        if (search.needsRebuild()) db.transaction { search.rebuild(indexedRows()) }
    }

    override fun cursor(): Long = db.mirrorQueries.stateValue(CURSOR).executeAsOneOrNull()?.toLongOrNull() ?: 0

    /** One page in one transaction, cursor included, so a crash never skips or half-applies a page (05 §6.3). */
    override fun apply(page: PullPage) = db.transaction {
        applyChanges(page)
        db.mirrorQueries.setState(CURSOR, page.nextCursor.toString())
    }

    /**
     * One page of a single aircraft's history (a newly shared or transferred aircraft pulled from cursor 0). The
     * account's cursor stays where it is: the global feed already continues past this history.
     */
    fun applyAircraftPage(page: PullPage) = db.transaction { applyChanges(page) }

    private fun applyChanges(page: PullPage) {
        for (c in page.changes) when (c.op) {
            SyncChange.Op.Upsert -> upsert(c.table, requireNotNull(c.row) { "upsert without a row: ${c.table}/${c.id}" }, c.seq)
            SyncChange.Op.Delete -> delete(c.table, c.id)
        }
    }

    /** The aircraft this copy holds complete history for, as of the last access check; null before the first one. */
    fun knownAircraft(): Set<String>? =
        db.mirrorQueries.stateValue(KNOWN_AIRCRAFT).executeAsOneOrNull()?.let { v -> v.split(',').filter { it.isNotEmpty() }.toSet() }

    fun setKnownAircraft(ids: Set<String>) {
        db.mirrorQueries.setState(KNOWN_AIRCRAFT, ids.sorted().joinToString(","))
    }

    /**
     * The last minAppVersion the server sent (05 §6.8), or null when it sent none. Kept with the cursor so the gate
     * holds across launches; a rebuild clears it and the first page sets it again.
     */
    fun minAppVersion(): String? = db.mirrorQueries.stateValue(MIN_APP_VERSION).executeAsOneOrNull()?.takeIf { it.isNotBlank() }

    fun setMinAppVersion(version: String?) {
        db.mirrorQueries.setState(MIN_APP_VERSION, version?.trim().orEmpty())
    }

    /** Every aircraft row in the mirror. */
    fun mirroredAircraft(): Set<String> =
        driver.executeQuery(null, "SELECT id FROM aircraft", { cur ->
            val out = mutableSetOf<String>()
            while (cur.next().value) cur.getString(0)?.let(out::add)
            QueryResult.Value(out)
        }, 0).value

    /** The aircraft's tail number as the mirror has it, for "You no longer have access to N4321J." */
    fun tailNumber(aircraftId: String): String? =
        driver.executeQuery(null, "SELECT tail_number FROM aircraft WHERE id = ?", { cur ->
            QueryResult.Value(if (cur.next().value) cur.getString(0) else null)
        }, 1) { bindString(0, aircraftId) }.value

    /**
     * Access to an aircraft ended (share removed, transferred away, deleted): every mirrored row of it goes, typed and
     * unknown, in one transaction. The server sends no deletes for rows the caller can no longer see.
     */
    fun purgeAircraft(aircraftId: String) = db.transaction {
        for (table in MirrorTables.columns.keys) driver.execute(null, "DELETE FROM $table WHERE aircraft_id = ?", 1) { bindString(0, aircraftId) }
        val unknown = driver.executeQuery(null, "SELECT table_name, id, raw FROM unknown_record", { cur ->
            val out = mutableListOf<Pair<String, String>>()
            while (cur.next().value) {
                val raw = cur.getString(2) ?: continue
                val owner = runCatching { (Json.parseToJsonElement(raw).jsonObject["aircraft_id"] as? JsonPrimitive)?.content }.getOrNull()
                if (owner == aircraftId) out += cur.getString(0)!! to cur.getString(1)!!
            }
            QueryResult.Value(out)
        }, 0).value
        for ((table, id) in unknown) db.mirrorQueries.deleteUnknown(table, id)
        search.removeAircraft(aircraftId)
    }

    /** "Rebuild from the server" and 410 resync_required: every mirrored row and the cursor go; the outbox is another file. */
    override fun reset() = db.transaction {
        for (table in MirrorTables.columns.keys) driver.execute(null, "DELETE FROM $table", 0)
        db.mirrorQueries.clearUnknown()
        db.mirrorQueries.clearState()
        search.clear()
    }

    /** A row the push endpoint returned (server truth after an accepted write, or "Take theirs"). Keeps the row's last seq. */
    fun upsertRow(table: String, row: JsonObject) = db.transaction { upsert(table, row, seq = null) }

    /** The stored row as the server sent it, or null. */
    fun raw(table: String, id: String): JsonObject? {
        val sql = if (MirrorTables.isTyped(table)) "SELECT _raw FROM $table WHERE id = ? AND ? IS NOT NULL" else "SELECT raw FROM unknown_record WHERE id = ? AND table_name = ?"
        return driver.executeQuery(null, sql, { cur -> QueryResult.Value(if (cur.next().value) cur.getString(0) else null) }, 2) {
            bindString(0, id)
            bindString(1, table)
        }.value?.let { Json.parseToJsonElement(it).jsonObject }
    }

    /** Every stored row of one aircraft (`_raw` of a typed table, or the raw JSON of unknown_record), oldest change first. */
    fun rows(table: String, aircraftId: String): List<JsonObject> {
        val typed = MirrorTables.isTyped(table)
        val sql = if (typed) "SELECT _raw FROM $table WHERE aircraft_id = ? ORDER BY _seq" else "SELECT raw FROM unknown_record WHERE table_name = ? ORDER BY seq"
        val out = driver.executeQuery(null, sql, { cur ->
            val list = mutableListOf<String>()
            while (cur.next().value) cur.getString(0)?.let(list::add)
            QueryResult.Value(list)
        }, 1) { bindString(0, if (typed) aircraftId else table) }.value.map { Json.parseToJsonElement(it).jsonObject }
        return if (typed) out else out.filter { (it["aircraft_id"] as? JsonPrimitive)?.content == aircraftId }
    }

    fun count(table: String): Long =
        driver.executeQuery(null, "SELECT count(*) FROM $table", { cur -> cur.next(); QueryResult.Value(cur.getLong(0) ?: 0) }, 0).value

    /** The aircraft's records matching [text] (06 M-ASK-01 offline search). */
    fun search(aircraftId: String, text: String, limit: Int = 60): List<SearchHit> = search.search(aircraftId, text, limit)

    /** Every page the mirror holds, by aircraft and filed order: what the thumbnail backfill and the offline copy fetch. */
    fun mirrorPages(aircraftId: String? = null): List<MirrorPage> =
        driver.executeQuery(null, "SELECT id, aircraft_id, updated_at FROM page WHERE ? IS NULL OR aircraft_id = ? ORDER BY aircraft_id, page_sequence, id", { cur ->
            val out = mutableListOf<MirrorPage>()
            while (cur.next().value) out += MirrorPage(cur.getString(0)!!, cur.getString(1)!!, cur.getString(2))
            QueryResult.Value(out)
        }, 2) { bindString(0, aircraftId); bindString(1, aircraftId) }.value

    /**
     * Pages cited by what is due (05 §7.3): for each tracked item and AD, the page of its last completion (and an AD's
     * reference entry or verified report page). 05 §7.3 also names "for each open squawk, the page of a linked entry",
     * but a squawk links an entry only when it is resolved (squawk.resolved_log_entry_id is its one entry column), so an
     * open squawk has no page to pin yet and squawks add nothing here. The page cache keeps these and never evicts
     * them, so "the page is one tap away" holds on Status with no signal.
     */
    fun citedPageIds(): Set<String> {
        val pageOfEntry = mutableMapOf<String, String>()
        driver.executeQuery(null, "SELECT id, page_id FROM log_entry WHERE page_id IS NOT NULL", { cur ->
            while (cur.next().value) pageOfEntry[cur.getString(0)!!] = cur.getString(1)!!
            QueryResult.Value(Unit)
        }, 0)
        // The newest completion per item or AD, by done date (ties: the later row).
        val latest = mutableMapOf<String, Pair<String, String?>>() // item key -> (entry id, done date)
        driver.executeQuery(null, "SELECT maintenance_item_id, ad_compliance_id, log_entry_id, done_date FROM item_completion WHERE log_entry_id IS NOT NULL ORDER BY done_date, _seq", { cur ->
            while (cur.next().value) {
                val key = cur.getString(0)?.let { "i:$it" } ?: cur.getString(1)?.let { "a:$it" } ?: continue
                latest[key] = cur.getString(2)!! to cur.getString(3)
            }
            QueryResult.Value(Unit)
        }, 0)
        val cited = latest.values.mapNotNull { (entry, _) -> pageOfEntry[entry] }.toMutableSet()
        fun raws(table: String) = driver.executeQuery(null, "SELECT _raw FROM $table", { cur ->
            val out = mutableListOf<JsonObject>()
            while (cur.next().value) cur.getString(0)?.let { runCatching { Json.parseToJsonElement(it).jsonObject }.getOrNull() }?.let(out::add)
            QueryResult.Value(out)
        }, 0).value
        fun JsonObject.str(key: String) = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
        for (ad in raws("ad_compliance")) {
            ad.str("reference_entry_id")?.let(pageOfEntry::get)?.let(cited::add)
            ad.str("verified_report_page_id")?.let(cited::add)
        }
        return cited
    }

    /** (table, raw row) for every row the search index reads, typed or kept in unknown_record. */
    private fun indexedRows(): Sequence<Pair<String, JsonObject>> = sequence {
        for (table in SearchIndex.TABLES) {
            val sql = if (MirrorTables.isTyped(table)) "SELECT _raw FROM $table WHERE ? IS NOT NULL" else "SELECT raw FROM unknown_record WHERE table_name = ?"
            val rows = driver.executeQuery(null, sql, { cur ->
                val out = mutableListOf<String>()
                while (cur.next().value) cur.getString(0)?.let(out::add)
                QueryResult.Value(out)
            }, 1) { bindString(0, table) }.value
            for (raw in rows) runCatching { Json.parseToJsonElement(raw).jsonObject }.getOrNull()?.let { yield(table to it) }
        }
    }

    private fun upsert(table: String, row: JsonObject, seq: Long?) {
        val id = (row["id"] as? JsonPrimitive)?.content ?: error("row without an id: $table")
        val cols = MirrorTables.columns[table]
        search.index(table, row)
        if (cols == null) {
            db.mirrorQueries.upsertUnknown(table, id, row.toString(), seq ?: 0)
            return
        }
        // A row of an aircraft carries aircraft_id; the aircraft row is its own aircraft.
        val aircraftId = (row["aircraft_id"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: id
        val names = listOf("id", "aircraft_id", "updated_at") + cols.map { it.first } + listOf("_raw", "_seq")
        val seqSql = if (seq != null) "?" else "coalesce((SELECT _seq FROM $table WHERE id = ?), 0)"
        val sql = "INSERT OR REPLACE INTO $table(${names.joinToString()}) VALUES (${List(names.size - 1) { "?" }.joinToString()}, $seqSql)"
        driver.execute(null, sql, names.size) {
            bindString(0, id)
            bindString(1, aircraftId)
            bindText(2, row["updated_at"])
            cols.forEachIndexed { k, (name, type) -> bind(3 + k, type, row[name]) }
            bindString(3 + cols.size, row.toString())
            if (seq != null) bindLong(4 + cols.size, seq) else bindString(4 + cols.size, id)
        }
    }

    private fun delete(table: String, id: String) {
        search.remove(table, id)
        if (MirrorTables.isTyped(table)) driver.execute(null, "DELETE FROM $table WHERE id = ?", 1) { bindString(0, id) }
        else db.mirrorQueries.deleteUnknown(table, id)
    }

    private fun SqlPreparedStatement.bindText(index: Int, v: kotlinx.serialization.json.JsonElement?) =
        bindString(index, when (v) { null, JsonNull -> null; is JsonPrimitive -> v.content; else -> v.toString() })

    private fun SqlPreparedStatement.bind(index: Int, type: MirrorTables.Type, v: kotlinx.serialization.json.JsonElement?) {
        val p = v as? JsonPrimitive
        when (type) {
            MirrorTables.Type.Text -> bindText(index, v)
            MirrorTables.Type.Integer -> bindLong(index, p?.takeIf { it !is JsonNull }?.let { it.booleanOrNull?.let { b -> if (b) 1L else 0L } ?: it.longOrNull ?: it.doubleOrNull?.toLong() })
            MirrorTables.Type.Real -> bindDouble(index, p?.takeIf { it !is JsonNull }?.doubleOrNull)
        }
    }

    private companion object {
        const val CURSOR = "cursor"
        const val KNOWN_AIRCRAFT = "known_aircraft"
        const val MIN_APP_VERSION = "min_app_version"
    }
}
