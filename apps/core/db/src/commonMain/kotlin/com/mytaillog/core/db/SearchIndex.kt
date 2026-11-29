package com.mytaillog.core.db

import app.cash.sqldelight.db.QueryResult
import app.cash.sqldelight.db.SqlDriver
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/** What a search result is (06 M-ASK-01 groups: Entries, Tracked items, ADs, Documents, Squawks, Equipment). */
enum class SearchKind(val wire: String) { Entry("entry"), Item("item"), Ad("ad"), Document("document"), Squawk("squawk"), Equipment("equipment") }

/**
 * One in-app search result. [title] is the row in the owner's words ("Engine overhaul"); [date] is its ISO date
 * (entry date, next due, reported); [pageId] is the page an entry sits on, so a result opens its page; [trust] is the
 * entry's TrustMark value (`ai_read` · `confirmed` · `signed`, 14 D3); [status] is a squawk's or AD's status.
 */
data class SearchHit(
    val kind: SearchKind,
    val id: String,
    val aircraftId: String,
    val title: String,
    val date: String?,
    val pageId: String?,
    val logbookId: String?,
    val trust: String?,
    val status: String?,
)

/**
 * The in-app search index in mirror.db (05 §6.2, §14; 06 M-ASK-01): entries, tracked items, ADs, documents,
 * squawks and equipment, kept current by [MirrorStore] as pulled rows land, so search works with no signal.
 *
 * FTS5 where the platform SQLite has it (iOS, the JVM test driver). Android's framework SQLite is not guaranteed to
 * ship FTS5, so the index falls back to FTS4 and, failing that, to a plain table searched with LIKE: the same results,
 * only slower. The tables are created here rather than in Mirror.sq, so an existing mirror.db gains them without a
 * schema migration, and a fresh index fills itself from the mirror once ([MirrorStore] calls [needsRebuild]).
 *
 * Metadata lives in `search_doc` (one row per indexed record, `docid` its rowid); the FTS table holds only the text
 * under the same rowid, so an update or delete touches one row by key instead of scanning the FTS table.
 */
class SearchIndex(private val driver: SqlDriver, forceMode: Mode? = null) {
    enum class Mode { Fts5, Fts4, Plain }

    val mode: Mode

    init {
        driver.execute(null, "CREATE TABLE IF NOT EXISTS search_meta (key TEXT NOT NULL PRIMARY KEY, value TEXT NOT NULL)", 0)
        driver.execute(null, """
            CREATE TABLE IF NOT EXISTS search_doc (
                docid INTEGER PRIMARY KEY, table_name TEXT NOT NULL, row_id TEXT NOT NULL, aircraft_id TEXT NOT NULL,
                kind TEXT NOT NULL, kind_order INTEGER NOT NULL, rank_hint INTEGER NOT NULL,
                title TEXT NOT NULL, body TEXT NOT NULL, sort_date TEXT, page_id TEXT, logbook_id TEXT, trust TEXT, status TEXT,
                UNIQUE (table_name, row_id)
            )
        """.trimIndent(), 0)
        driver.execute(null, "CREATE INDEX IF NOT EXISTS search_doc_aircraft ON search_doc(aircraft_id)", 0)
        val stored = meta(MODE)?.let { m -> Mode.entries.firstOrNull { it.name == m } }
        mode = stored ?: (forceMode?.let { listOf(it) } ?: Mode.entries).first(::create).also { chosen ->
            setMeta(MODE, chosen.name)
            setMeta(VERSION, "0") // a new index starts empty: fill it from the mirror
        }
    }

    private fun create(m: Mode): Boolean = when (m) {
        Mode.Plain -> true
        // unicode61 folds case and strips diacritics; FTS4's default tokenizer folds ASCII case, enough for logbooks.
        Mode.Fts5 -> tryExec("CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(title, body, tokenize = 'unicode61')")
        Mode.Fts4 -> tryExec("CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts4(title, body)")
    }

    private fun tryExec(sql: String): Boolean = try {
        driver.execute(null, sql, 0)
        true
    } catch (_: Exception) {
        false // "no such module": this SQLite was built without it
    }

    /** True when the index was created (or changed shape) after the mirror already held rows: fill it with [rebuild]. */
    fun needsRebuild(): Boolean = meta(VERSION) != INDEX_VERSION.toString()

    /** Re-index every row ([rows]: (table, raw row) for every indexed table the mirror holds). */
    fun rebuild(rows: Sequence<Pair<String, JsonObject>>) {
        clear()
        for ((table, row) in rows) index(table, row)
        setMeta(VERSION, INDEX_VERSION.toString())
    }

    /** Index [row] of [table], or drop it from the index when it no longer belongs (a replaced entry). */
    fun index(table: String, row: JsonObject) {
        if (table !in TABLES) return
        val id = row.text("id") ?: return
        val doc = docFor(table, id, row)
        val existing = docid(table, id)
        if (doc == null) {
            if (existing != null) drop(existing)
            return
        }
        if (existing != null) {
            driver.execute(null, "UPDATE search_doc SET aircraft_id = ?, kind = ?, kind_order = ?, rank_hint = ?, title = ?, body = ?, sort_date = ?, page_id = ?, logbook_id = ?, trust = ?, status = ? WHERE docid = ?", 12) {
                bindDoc(doc)
                bindLong(11, existing)
            }
            if (mode != Mode.Plain) driver.execute(null, "DELETE FROM search_fts WHERE rowid = ?", 1) { bindLong(0, existing) }
        } else {
            driver.execute(null, "INSERT INTO search_doc (aircraft_id, kind, kind_order, rank_hint, title, body, sort_date, page_id, logbook_id, trust, status, table_name, row_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", 13) {
                bindDoc(doc)
                bindString(11, table)
                bindString(12, id)
            }
        }
        if (mode != Mode.Plain) {
            val docid = existing ?: docid(table, id) ?: return
            driver.execute(null, "INSERT INTO search_fts (rowid, title, body) VALUES (?, ?, ?)", 3) {
                bindLong(0, docid)
                bindString(1, doc.title)
                bindString(2, doc.body)
            }
        }
    }

    fun remove(table: String, id: String) {
        if (table !in TABLES) return
        docid(table, id)?.let(::drop)
    }

    /** Access to an aircraft ended (or sign-out of it): its rows leave the index with the mirror's. */
    fun removeAircraft(aircraftId: String) {
        if (mode != Mode.Plain) driver.execute(null, "DELETE FROM search_fts WHERE rowid IN (SELECT docid FROM search_doc WHERE aircraft_id = ?)", 1) { bindString(0, aircraftId) }
        driver.execute(null, "DELETE FROM search_doc WHERE aircraft_id = ?", 1) { bindString(0, aircraftId) }
    }

    fun clear() {
        if (mode != Mode.Plain) driver.execute(null, "DELETE FROM search_fts", 0)
        driver.execute(null, "DELETE FROM search_doc", 0)
    }

    fun count(): Long = driver.executeQuery(null, "SELECT count(*) FROM search_doc", { c -> c.next(); QueryResult.Value(c.getLong(0) ?: 0) }, 0).value

    /**
     * The aircraft's records matching every word of [text] (prefixes count: "magn" finds "magneto"), grouped in the
     * M-ASK-01 order, confirmed entries before ones read by AI, newest first within a group.
     */
    fun search(aircraftId: String, text: String, limit: Int = 60): List<SearchHit> {
        val terms = SearchQuery.terms(text)
        if (terms.isEmpty()) return emptyList()
        val cols = "d.kind, d.row_id, d.aircraft_id, d.title, d.sort_date, d.page_id, d.logbook_id, d.trust, d.status"
        val order = "ORDER BY d.kind_order, d.rank_hint DESC, d.sort_date DESC, d.docid DESC LIMIT ?"
        val (sql, args) = if (mode == Mode.Plain) {
            val like = terms.joinToString(" AND ") { "lower(d.title || ' ' || d.body) LIKE ? ESCAPE '\\'" }
            "SELECT $cols FROM search_doc d WHERE d.aircraft_id = ? AND $like $order" to (listOf(aircraftId) + terms.map { "%${it.replace("%", "\\%").replace("_", "\\_")}%" })
        } else {
            "SELECT $cols FROM search_fts JOIN search_doc d ON d.docid = search_fts.rowid WHERE search_fts MATCH ? AND d.aircraft_id = ? $order" to
                listOf(SearchQuery.match(terms), aircraftId)
        }
        return driver.executeQuery(null, sql, { c ->
            val out = mutableListOf<SearchHit>()
            while (c.next().value) {
                val kind = SearchKind.entries.firstOrNull { it.wire == c.getString(0) } ?: continue
                out += SearchHit(kind, c.getString(1)!!, c.getString(2)!!, c.getString(3)!!, c.getString(4), c.getString(5), c.getString(6), c.getString(7), c.getString(8))
            }
            QueryResult.Value(out)
        }, args.size + 1) {
            args.forEachIndexed { i, a -> bindString(i, a) }
            bindLong(args.size, limit.toLong())
        }.value
    }

    // --- Rows to documents --------------------------------------------------------------------

    private class Doc(
        val aircraftId: String, val kind: SearchKind, val rankHint: Long, val title: String, val body: String,
        val date: String?, val pageId: String?, val logbookId: String?, val trust: String?, val status: String?,
    )

    private fun docFor(table: String, id: String, r: JsonObject): Doc? {
        val aircraft = r.text("aircraft_id") ?: return null
        fun body(vararg keys: String) = keys.mapNotNull { r.words(it) }.joinToString("\n")
        return when (table) {
            "log_entry" -> {
                if (r.text("replaced_by_entry_id") != null) return null // its replacement is the entry now
                val trust = r.text("trust") ?: if (r.flag("owner_confirmed")) "confirmed" else "ai_read"
                Doc(aircraft, SearchKind.Entry, if (trust == "ai_read") 0L else 1L,
                    firstSentence(r.text("description") ?: r.text("work_performed")) ?: "Logbook entry",
                    body("description", "work_performed", "parts", "signature_name", "mechanic_cert_number", "ad_refs", "sb_refs"),
                    r.text("entry_date"), r.text("page_id"), r.text("logbook_id"), trust, null)
            }
            "maintenance_item" -> Doc(aircraft, SearchKind.Item, 0L, r.text("label") ?: return null,
                body("label", "notes"), r.text("next_due_date"), null, null, null, null)
            "ad_compliance" -> {
                val ref = r.text("reference")
                val title = listOfNotNull(ref, r.text("title")).joinToString(" · ").ifEmpty { return null }
                Doc(aircraft, SearchKind.Ad, 0L, title, body("reference", "title", "applicability", "method", "notes"),
                    r.text("next_due_date") ?: r.text("complied_date"), null, null, null, r.text("status"))
            }
            "squawk" -> Doc(aircraft, SearchKind.Squawk, if (r.text("status") == "open") 1L else 0L,
                firstSentence(r.text("description")) ?: return null, body("description", "resolution_notes", "reporter_name"),
                r.text("reported_at")?.take(10), null, null, null, r.text("status"))
            "document" -> Doc(aircraft, SearchKind.Document, 0L,
                r.text("title") ?: r.text("file_name") ?: r.text("type")?.replace('_', ' ') ?: return null,
                body("title", "type", "reference", "notes", "file_name"),
                r.text("document_date") ?: r.text("expires_on"), null, null, null, null)
            "component" -> Doc(aircraft, SearchKind.Equipment, if (r.flag("is_installed", default = true)) 1L else 0L,
                r.text("name") ?: return null, body("name", "make", "model", "part_number", "serial_number", "category", "notes"),
                r.text("install_date"), null, null, null, null)
            else -> null
        }
    }

    private fun app.cash.sqldelight.db.SqlPreparedStatement.bindDoc(d: Doc) {
        bindString(0, d.aircraftId)
        bindString(1, d.kind.wire)
        bindLong(2, d.kind.ordinal.toLong())
        bindLong(3, d.rankHint)
        bindString(4, d.title)
        bindString(5, d.body)
        bindString(6, d.date)
        bindString(7, d.pageId)
        bindString(8, d.logbookId)
        bindString(9, d.trust)
        bindString(10, d.status)
    }

    private fun docid(table: String, id: String): Long? =
        driver.executeQuery(null, "SELECT docid FROM search_doc WHERE table_name = ? AND row_id = ?", { c ->
            QueryResult.Value(if (c.next().value) c.getLong(0) else null)
        }, 2) { bindString(0, table); bindString(1, id) }.value

    private fun drop(docid: Long) {
        if (mode != Mode.Plain) driver.execute(null, "DELETE FROM search_fts WHERE rowid = ?", 1) { bindLong(0, docid) }
        driver.execute(null, "DELETE FROM search_doc WHERE docid = ?", 1) { bindLong(0, docid) }
    }

    private fun meta(key: String): String? =
        driver.executeQuery(null, "SELECT value FROM search_meta WHERE key = ?", { c ->
            QueryResult.Value(if (c.next().value) c.getString(0) else null)
        }, 1) { bindString(0, key) }.value

    private fun setMeta(key: String, value: String) {
        driver.execute(null, "INSERT OR REPLACE INTO search_meta (key, value) VALUES (?, ?)", 2) { bindString(0, key); bindString(1, value) }
    }

    companion object {
        /** Tables the index reads: typed mirror tables and two the mirror keeps in unknown_record. */
        val TABLES = setOf("log_entry", "maintenance_item", "ad_compliance", "squawk", "document", "component")

        /** Bump when what a row indexes changes; an older index then refills from the mirror on the next open. */
        const val INDEX_VERSION = 1
        private const val MODE = "mode"
        private const val VERSION = "version"

        private fun JsonObject.text(key: String): String? = when (val v = this[key]) {
            null, JsonNull -> null
            is JsonPrimitive -> v.content.trim().ifEmpty { null }
            else -> null
        }

        /** A field's words: text as is, arrays (ad_refs, sb_refs) joined. */
        private fun JsonObject.words(key: String): String? = when (val v: JsonElement? = this[key]) {
            is JsonArray -> v.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p !is JsonNull }?.content }.joinToString(" ").ifEmpty { null }
            else -> text(key)
        }

        private fun JsonObject.flag(key: String, default: Boolean = false): Boolean =
            (this[key] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.let { it.booleanOrNull ?: (it.content == "1") } ?: default

        /** The first sentence in the owner's words, at most 80 characters ("Engine overhaul"). */
        internal fun firstSentence(text: String?): String? {
            val t = text?.trim()?.ifEmpty { null } ?: return null
            val end = listOf(t.indexOf(". "), t.indexOf('\n')).filter { it > 0 }.minOrNull() ?: t.length
            val s = t.take(end).trimEnd('.', ' ')
            return if (s.length <= 80) s else s.take(79).trimEnd() + "…"
        }
    }
}

/** Turns what the owner typed into index terms. Shared by both apps so a word finds the same rows on either phone. */
object SearchQuery {
    /** Words a question carries that never narrow a search ("When was the engine last overhauled?" searches engine, overhauled). */
    private val STOP = setOf(
        "a", "an", "and", "are", "did", "do", "does", "for", "how", "in", "is", "it", "its", "last", "of", "on", "or",
        "the", "to", "was", "were", "what", "when", "where", "which", "who", "why", "with", "my", "has", "have", "had",
    )

    /** Lower-cased words (letters and digits), stop words dropped while anything else is left, at most eight. */
    fun terms(text: String): List<String> {
        val words = mutableListOf<String>()
        val word = StringBuilder()
        for (ch in text.lowercase() + " ") {
            if (ch.isLetterOrDigit()) word.append(ch) else if (word.isNotEmpty()) { words += word.toString(); word.clear() }
        }
        val kept = words.filter { it !in STOP }.ifEmpty { words }
        return kept.distinct().take(8)
    }

    /** The FTS query: every term, each as a prefix ("engine* overh*"). Terms hold only letters and digits, so no operator can be injected. */
    fun match(terms: List<String>): String = terms.joinToString(" ") { "$it*" }
}
