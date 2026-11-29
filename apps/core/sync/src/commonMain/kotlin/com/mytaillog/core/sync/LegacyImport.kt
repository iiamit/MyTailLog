package com.mytaillog.core.sync

import com.mytaillog.core.db.MirrorStore
import com.mytaillog.core.db.outbox.OutboxDatabase
import com.mytaillog.core.domain.Mutation
import com.mytaillog.core.domain.Mutations
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import kotlin.time.ExperimentalTime
import kotlin.time.Instant

/**
 * Where the previous app (the Capacitor build in apps/mobile, versions 1.x) kept work it had not sent yet, and the SQL
 * that reads it (05 §29.3). Both native apps install over it under the same identifier, so its files are still in the
 * container on the first launch of 2.0.
 *
 * - `@capacitor-community/sqlite` names the database `<name>SQLite.db`; apps/mobile/src/db.ts opens "mytaillog". On iOS
 *   the plugin keeps it in `Documents/`: apps/mobile/capacitor.config.ts never set `iosDatabaseLocation`, and without it
 *   the plugin's `databaseLocation` is "Documents" (CapacitorSQLite.swift init, UtilsFile.getDatabasesUrl). A
 *   `Library/CapacitorDatabase/` copy is also looked for, in case a build ever set that location. Android keeps it in
 *   the app's `databases/` folder (`Context.getDatabasePath`).
 * - Unsent changes are rows of `action_queue`, held page scans rows of `capture_queue` (base64 JPEG in the row).
 * - Held documents are file pairs `uploads/<id>.json` (metadata) and `uploads/<id>.b64` (base64 bytes) in
 *   `Directory.Data`: iOS `Documents/`, Android `files/` (apps/mobile/src/blob-upload.ts).
 *
 * The platforms open the files with their own SQLite (read-only) and hand the rows over as column maps, so the mapping
 * below is the one place that decides what each old row becomes. Migration code: ships in 2.x, removed in 3.0.
 */
object LegacyCapacitor {
    const val DB_FILE = "mytaillogSQLite.db"
    /** Relative to the app's home directory (`NSHomeDirectory()`): the plugin's default, the documents directory. */
    const val IOS_DB_DIR = "Documents"
    /** Looked for second on iOS: where the plugin puts the file when `iosDatabaseLocation` is "Library/CapacitorDatabase". */
    const val IOS_DB_FALLBACK_DIR = "Library/CapacitorDatabase"
    /** Android: `Context.getDatabasePath(DB_FILE)`, which lives in this folder of the app's data directory. */
    const val ANDROID_DB_DIR = "databases"
    /** Under iOS `Documents/` and Android `filesDir`. */
    const val UPLOADS_DIR = "uploads"
    const val UPLOAD_META = ".json"
    const val UPLOAD_BODY = ".b64"

    /** Files SQLite may keep beside the database; they go with it. */
    val DB_SIDECARS = listOf("-journal", "-wal", "-shm")

    const val TABLES_SQL = "SELECT name FROM sqlite_master WHERE type = 'table'"

    /** One row per column; the column name is the `name` column. */
    const val ACTION_COLUMNS_SQL = "PRAGMA table_info(action_queue)"

    /**
     * The unsent changes, oldest first. A queue created by a 1.x build before the v2 upgrade has no `base` or `status`
     * column (apps/mobile/src/sync-apply.ts QUEUE_UPGRADES); those rows read as pending with no base.
     */
    fun actionsSql(columns: Collection<String>): String {
        val base = if ("base" in columns) "base" else "NULL AS base"
        val status = if ("status" in columns) "status" else "'pending' AS status"
        return "SELECT id, aircraft_id, type, label, payload, created_at, $base, $status FROM action_queue ORDER BY created_at, id"
    }

    /** Held pages without their image, oldest first (the images are read one at a time with [CAPTURE_IMAGE_SQL]). */
    const val CAPTURES_SQL =
        "SELECT id, aircraft_id, logbook_id, page_sequence, captured_at, is_handwritten FROM capture_queue ORDER BY captured_at, id"

    /** One page's base64 JPEG and base64 thumbnail (the thumbnail may be null). */
    const val CAPTURE_IMAGE_SQL = "SELECT image, thumbnail FROM capture_queue WHERE id = ?"
}

/** One `action_queue` row. [status] is pending, conflict or failed; every one is imported (05 §29.3 step 3). */
data class LegacyAction(
    val id: String,
    val aircraftId: String,
    val type: String,
    val label: String,
    val payload: String,
    val createdAt: String,
    val base: String?,
    val status: String,
) {
    companion object {
        fun fromRow(r: Map<String, String?>): LegacyAction? {
            val id = r["id"]?.takeIf { it.isNotBlank() } ?: return null
            val aircraft = r["aircraft_id"]?.takeIf { it.isNotBlank() } ?: return null
            return LegacyAction(
                id, aircraft, r["type"].orEmpty(), r["label"].orEmpty(), r["payload"] ?: "{}", r["created_at"].orEmpty(),
                r["base"]?.takeIf { it.isNotBlank() }, r["status"]?.takeIf { it.isNotBlank() } ?: "pending",
            )
        }
    }
}

/** One `capture_queue` row without its image. Its [id] was the page id the old app would have created. */
data class LegacyCapture(
    val id: String,
    val aircraftId: String,
    val logbookId: String,
    val pageSequence: Long?,
    val capturedAt: String?,
    val handwritten: Boolean,
) {
    companion object {
        fun fromRow(r: Map<String, String?>): LegacyCapture? {
            val id = r["id"]?.takeIf { it.isNotBlank() } ?: return null
            val aircraft = r["aircraft_id"]?.takeIf { it.isNotBlank() } ?: return null
            val logbook = r["logbook_id"]?.takeIf { it.isNotBlank() } ?: return null
            return LegacyCapture(id, aircraft, logbook, r["page_sequence"]?.toLongOrNull(), r["captured_at"]?.takeIf { it.isNotBlank() },
                r["is_handwritten"]?.let { it != "0" } ?: true)
        }
    }
}

/**
 * One held document (`uploads/<id>.json`). The new apps' document upload takes the type, title, file name and MIME
 * type; [logEntryId] and [documentDate] have no place there yet, so a document the old app was attaching to an entry
 * arrives in Documents unattached.
 */
data class LegacyDocument(
    val id: String,
    val aircraftId: String,
    val type: String,
    val title: String,
    val fileName: String,
    val mimeType: String,
    val queuedAt: String,
    val logEntryId: String?,
    val documentDate: String?,
) {
    companion object {
        fun fromMetaJson(json: String): LegacyDocument? {
            val o = runCatching { Json.parseToJsonElement(json).jsonObject }.getOrNull() ?: return null
            fun s(k: String) = (o[k] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }
            val id = s("id") ?: return null
            val aircraft = s("aircraftId") ?: return null
            val fileName = s("fileName") ?: "document"
            return LegacyDocument(id, aircraft, s("type") ?: "other", s("title") ?: fileName.substringBeforeLast('.'), fileName,
                s("mimeType") ?: "application/octet-stream", s("queuedAt").orEmpty(), s("logEntryId"), s("documentDate"))
        }
    }
}

/** Held pages of one logbook, sent as one scan: a `batch.create` with [batchId], then each page's `page.register`. */
data class LegacyBatch(val batchId: String, val aircraftId: String, val logbookId: String, val handwritten: Boolean, val pages: List<LegacyCapture>)

/**
 * What the previous version left on this phone. [unreadableDocuments] counts held document bodies (`uploads/<id>.b64`)
 * whose metadata is missing or can't be read: they can't be uploaded (nothing says which aircraft they belong to), but
 * they are counted, so the notice and "Delete them" show them instead of the files going without the owner seeing it.
 */
data class LegacyFound(
    val actions: List<LegacyAction>,
    val captures: List<LegacyCapture>,
    val documents: List<LegacyDocument>,
    val unreadableDocuments: Int = 0,
) {
    val changes get() = actions.size
    val pages get() = captures.size
    val documentCount get() = documents.size + unreadableDocuments
    val isEmpty get() = actions.isEmpty() && captures.isEmpty() && documents.isEmpty() && unreadableDocuments == 0

    /** "3 changes and 2 pages from the previous version are on this phone." (05 §29.3, the notice that keeps the files) */
    fun notice(): String = "${LegacyImport.amounts(changes, pages, documentCount)} from the previous version " +
        "${if (changes + pages + documentCount == 1) "is" else "are"} on this phone."

    /** Shown once after the import (05 §29.3 step 5); only what will upload is counted. */
    fun welcome(): String = "Welcome to the new MyTailLog. ${LegacyImport.amounts(changes, pages, documents.size)} from the previous version " +
        "${if (changes + pages + documents.size == 1) "is" else "are"} still on this phone and will upload."

    /** The activity line for documents that couldn't be read, or null when there are none. */
    fun unreadableLine(): String? = unreadableDocuments.takeIf { it > 0 }?.let {
        "${if (it == 1) "1 document" else "$it documents"} from the previous version couldn't be read and won't upload. Add ${if (it == 1) "it" else "them"} again."
    }

    companion object {
        /**
         * Builds the summary from the platform's rows; rows missing their keys are left out. [documentBodyIds] are the
         * ids of the `uploads/<id>.b64` files; one without readable metadata counts as an unreadable document.
         */
        fun of(
            actionRows: List<Map<String, String?>>,
            captureRows: List<Map<String, String?>>,
            documentMetas: List<String>,
            documentBodyIds: List<String> = emptyList(),
        ): LegacyFound {
            val documents = documentMetas.mapNotNull(LegacyDocument::fromMetaJson).sortedWith(compareBy({ it.queuedAt }, { it.id }))
            val readable = documents.map { it.id }.toSet()
            return LegacyFound(
                actionRows.mapNotNull(LegacyAction::fromRow),
                captureRows.mapNotNull(LegacyCapture::fromRow),
                documents,
                documentBodyIds.distinct().count { it !in readable },
            )
        }
    }
}

/** What one old change becomes in the outbox. */
sealed interface LegacyMapped {
    val id: String

    /** Queued as [mutation], created at [createdAt] (epoch ms, null when the old time can't be read). */
    data class Queue(override val id: String, val mutation: Mutation, val label: String, val baseRow: JsonObject?, val createdAt: Long?) : LegacyMapped

    /**
     * Can't be sent: kept in the outbox as refused with [reason], so the owner sees it in M-SYS-01 and discards it.
     * Nothing from the old queue disappears without the owner seeing it.
     */
    data class Refuse(override val id: String, val aircraftId: String, val type: String, val payload: String, val label: String, val reason: String, val createdAt: Long?) : LegacyMapped
}

object LegacyImport {
    const val UNREADABLE = "This change from the previous version couldn't be read. Make it again."
    const val UNKNOWN = "This kind of change from the previous version isn't supported any more. Make it again."
    const val ONLINE_ONLY = "This needs a connection and was never sent. Do it again."
    const val NO_BASE = "The record this change was made on isn't on this phone. Make the change again."

    /** "3 changes, 2 pages and 1 document". */
    fun amounts(changes: Int, pages: Int, documents: Int): String {
        val parts = listOfNotNull(
            changes.takeIf { it > 0 }?.let { "$it ${if (it == 1) "change" else "changes"}" },
            pages.takeIf { it > 0 }?.let { "$it ${if (it == 1) "page" else "pages"}" },
            documents.takeIf { it > 0 }?.let { "$it ${if (it == 1) "document" else "documents"}" },
        )
        return when (parts.size) {
            0 -> "Nothing"
            1 -> parts[0]
            else -> parts.dropLast(1).joinToString(", ") + " and " + parts.last()
        }
    }

    @OptIn(ExperimentalTime::class)
    fun epochMillis(iso: String?): Long? = iso?.takeIf { it.isNotBlank() }?.let { runCatching { Instant.parse(it).toEpochMilliseconds() }.getOrNull() }

    /**
     * Pages grouped by aircraft, logbook and handwriting, in the order they were taken; one scan each. The batch id is
     * derived from the group and its first page, so an import that stops partway and runs again reuses the same scan
     * instead of leaving the first attempt's pages under a batch nobody creates.
     */
    fun batches(captures: List<LegacyCapture>): List<LegacyBatch> =
        captures.groupBy { Triple(it.aircraftId, it.logbookId, it.handwritten) }.map { (key, pages) ->
            LegacyBatch(batchId(key.first, key.second, key.third, pages.first().id), key.first, key.second, key.third, pages)
        }

    /** A stable UUID-shaped id (version 4 layout) for one group of old pages. */
    fun batchId(aircraftId: String, logbookId: String, handwritten: Boolean, firstPageId: String): String {
        val key = "mytaillog-legacy-batch|$aircraftId|$logbookId|$handwritten|$firstPageId".encodeToByteArray()
        fun fnv(seed: ULong): ULong {
            var h = seed
            for (b in key) { h = h xor b.toUByte().toULong(); h *= 0x100000001b3UL }
            return h
        }
        val hi = (fnv(0xcbf29ce484222325UL) and 0xffffffffffff0fffUL) or 0x0000000000004000UL
        val lo = (fnv(0x84222325cbf29ce4UL) and 0x3fffffffffffffffUL) or 0x8000000000000000UL
        val hex = hi.toString(16).padStart(16, '0') + lo.toString(16).padStart(16, '0')
        return "${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}"
    }

    /**
     * The old queue row as an outbox change. The four 1.x action types (`reading`, `oil`, `squawk`, `mx_complete`) are
     * translated exactly as the server's legacy route does (apps/web/src/lib/sync/mutations.ts translateLegacy); a row
     * already in the contract shape is queued as it is. The row's id stays the change's id: it is the server's
     * idempotency key, so a change the old app sent but never heard back about replays instead of doubling.
     *
     * [baseOf] reads a row's `updated_at` from the mirror: an old `mx_complete` carried no base (last write won), and the
     * outbox needs one for `mx.complete`, so it takes the item as this phone last pulled it.
     */
    fun mapAction(a: LegacyAction, baseOf: (table: String, id: String) -> JsonObject? = { _, _ -> null }): LegacyMapped {
        val created = epochMillis(a.createdAt)
        val label = a.label.ifBlank { a.type }
        val p = runCatching { Json.parseToJsonElement(a.payload).jsonObject }.getOrNull()
            ?: return LegacyMapped.Refuse(a.id, a.aircraftId, a.type, "{}", label, UNREADABLE, created)
        fun refuse(reason: String) = LegacyMapped.Refuse(a.id, a.aircraftId, a.type, p.toString(), label, reason, created)

        val translated: Pair<String, JsonObject>? = when (a.type) {
            "reading" -> "reading.create" to pick("id" to JsonPrimitive(a.id), "date" to p["date"], "tach" to p["tach"], "hobbs" to p["hobbs"])
            "oil" -> "oil.create" to pick("id" to JsonPrimitive(a.id), "date" to p["date"], "quarts" to p["quarts"], "tach" to p["tach"],
                "hobbs" to p["hobbs"], "notes" to p["notes"])
            "squawk" -> "squawk.create" to pick("id" to JsonPrimitive(a.id), "description" to p["description"], "severity" to p["severity"],
                "reportedAt" to p["reported_at"], "reporterName" to p["reporter_name"])
            "mx_complete" -> "mx.complete" to pick("itemId" to p["item_id"], "date" to p["date"], "hours" to p["hours"],
                "description" to p["description"], "signature" to p["signature_name"], "logbookId" to p["logbook_id"],
                "entryId" to JsonPrimitive(a.id), "workPerformed" to p["work_performed"], "tach" to p["tach"], "hobbs" to p["hobbs"])
            else -> null
        }
        val type = translated?.first ?: a.type
        val payload = translated?.second ?: p
        if (!Mutations.isKnown(type)) return refuse(UNKNOWN)
        if (Mutations.isOnlineOnly(type)) return refuse(ONLINE_ONLY)

        var base = a.base ?: (p["base"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.takeIf { it.isNotBlank() }
        var baseRow: JsonObject? = null
        if (base == null && Mutations.needsBase(type, payload) && type == "mx.complete") {
            val item = (payload["itemId"] as? JsonPrimitive)?.contentOrNull
            baseRow = item?.let { baseOf("maintenance_item", it) }
            base = (baseRow?.get("updated_at") as? JsonPrimitive)?.contentOrNull
        }
        if (Mutations.needsBase(type, payload) && base == null) return refuse(NO_BASE)
        return LegacyMapped.Queue(a.id, Mutation(a.id, type, a.aircraftId, payload, base), label, baseRow, created)
    }

    /** The payload with only the keys the old row had (TypeScript's JSON drops `undefined`). */
    private fun pick(vararg kv: Pair<String, JsonElement?>) =
        JsonObject(kv.filter { it.second != null }.associate { it.first to it.second!! })
}

/**
 * What was imported, kept by the platform beside outbox.db (`legacy-import.json`) so the old files go only after every
 * imported change and file is accepted or discarded (05 §29.3 step 6). [mutationIds] also names the changes the
 * imported pages will create (their `batch.create` and `page.register`, by batch and page id).
 */
data class LegacyManifest(val userId: String, val mutationIds: List<String>, val fileJobIds: List<String>, val importedAt: Long) {
    fun toJson(): String = buildJsonObject {
        put("userId", userId)
        put("mutationIds", buildJsonArray { mutationIds.forEach { add(JsonPrimitive(it)) } })
        put("fileJobIds", buildJsonArray { fileJobIds.forEach { add(JsonPrimitive(it)) } })
        put("importedAt", importedAt)
    }.toString()

    companion object {
        fun fromJson(json: String): LegacyManifest? = runCatching {
            val o = Json.parseToJsonElement(json).jsonObject
            fun ids(k: String) = (o[k] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }.orEmpty()
            LegacyManifest((o["userId"] as JsonPrimitive).content, ids("mutationIds"), ids("fileJobIds"), (o["importedAt"] as? JsonPrimitive)?.longOrNull ?: 0)
        }.getOrNull()
    }
}

/** The outcome of importing the old changes: queued, kept as refused (with their reason), already in the outbox. */
data class LegacyActionImport(val queued: List<String>, val refused: List<String>, val alreadyHere: List<String>) {
    val ids get() = queued + refused + alreadyHere
}

/** Moves the old app's changes into this user's outbox (05 §29.3 step 3) and says when the old files may go (step 6). */
class LegacyImporter(
    private val engine: SyncEngine,
    outbox: OutboxDatabase,
    private val mirror: MirrorStore,
    private val now: () -> Long,
) {
    private val q = outbox.outboxQueries

    /**
     * Queues every old change in one transaction, in its original order and at its original time, so a later change
     * made in the new app still follows it. Running it again queues nothing twice.
     */
    fun importActions(actions: List<LegacyAction>): LegacyActionImport {
        val queued = mutableListOf<String>()
        val refused = mutableListOf<String>()
        val here = mutableListOf<String>()
        q.transaction {
            var last = 0L
            for (a in actions) {
                if (q.byId(a.id).executeAsOneOrNull() != null) { here += a.id; continue }
                val mapped = LegacyImport.mapAction(a) { table, id -> mirror.raw(table, id) }
                fun at(t: Long?): Long = maxOf(t ?: now(), last + 1).also { last = it }
                when (mapped) {
                    is LegacyMapped.Queue -> {
                        engine.enqueue(mapped.mutation, mapped.label, baseRow = mapped.baseRow, createdAt = at(mapped.createdAt))
                        queued += a.id
                    }
                    is LegacyMapped.Refuse -> {
                        q.enqueue(mapped.id, mapped.aircraftId, mapped.type, mapped.payload, null, null, a.base, null, mapped.label, at(mapped.createdAt), null)
                        q.setStatus(SyncEngine.REFUSED, mapped.reason, null, mapped.id)
                        refused += a.id
                    }
                }
            }
        }
        return LegacyActionImport(queued, refused, here)
    }

    /** Imported changes and files still on this phone; the old files may go when it is 0. */
    fun pending(manifest: LegacyManifest): Int =
        manifest.mutationIds.distinct().count { q.byId(it).executeAsOneOrNull() != null } +
            manifest.fileJobIds.distinct().count { q.fileById(it).executeAsOneOrNull() != null }

    fun settled(manifest: LegacyManifest): Boolean = pending(manifest) == 0

    /** A line in the activity list (05 §29.3 step 5: "logs the import in the activity list"). */
    fun log(text: String) {
        q.log(now(), "import", text, null)
        q.trimActivity()
    }
}
