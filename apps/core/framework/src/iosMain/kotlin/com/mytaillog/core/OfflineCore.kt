package com.mytaillog.core

import app.cash.sqldelight.db.QueryResult
import app.cash.sqldelight.driver.native.NativeSqliteDriver
import com.mytaillog.core.api.HttpSyncApi
import com.mytaillog.core.api.createHttpClient
import com.mytaillog.core.api.createStubbedHttpClient
import io.ktor.client.HttpClient
import com.mytaillog.core.db.MIRROR_DB
import com.mytaillog.core.db.MirrorStore
import com.mytaillog.core.db.MirrorTables
import com.mytaillog.core.db.OUTBOX_DB
import com.mytaillog.core.db.mirror.MirrorDatabase
import com.mytaillog.core.db.outbox.OutboxDatabase
import com.mytaillog.core.domain.Mutation
import com.mytaillog.core.domain.due.DueItem
import com.mytaillog.core.domain.markdone.MarkDoneRequest
import com.mytaillog.core.domain.markdone.buildMarkDone
import com.mytaillog.core.db.MarkDonePreviewer
import com.mytaillog.core.db.markDonePreviewer
import com.mytaillog.core.db.offlineStatus
import com.mytaillog.core.sync.Conflicts
import com.mytaillog.core.sync.LegacyFound
import com.mytaillog.core.sync.LegacyImport
import com.mytaillog.core.sync.LegacyImporter
import com.mytaillog.core.sync.LegacyManifest
import com.mytaillog.core.sync.LegacySession
import com.mytaillog.core.sync.FieldDiff
import com.mytaillog.core.sync.PushReport
import com.mytaillog.core.sync.Resolution
import com.mytaillog.core.sync.RowRef
import com.mytaillog.core.sync.SyncEngine
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put

/**
 * The iOS app's handle on the offline store (05 §6.2): mirror.db and outbox.db for one signed-in user in [dir],
 * and the sync engine talking to [baseUrl]. Swift sets [accessToken] before each sync (05 §8.1: the platform owns auth).
 * Payloads, rows and lists cross as JSON text, so Swift decodes them with Codable and never sees kotlinx JSON trees
 * or the outbox's generated row classes.
 */
class OfflineCore private constructor(dir: String, baseUrl: String, private val http: HttpClient) {
    constructor(dir: String, baseUrl: String) : this(dir, baseUrl, createHttpClient())

    /** Tests only: sync requests go through [protocolClasses] (URLProtocol stubs), so a test can answer them. */
    constructor(dir: String, baseUrl: String, protocolClasses: List<Any>) : this(dir, baseUrl, createStubbedHttpClient(protocolClasses))

    var accessToken: String = ""

    private val mirrorDriver = NativeSqliteDriver(MirrorDatabase.Schema, MIRROR_DB, onConfiguration = { it.copy(extendedConfig = it.extendedConfig.copy(basePath = dir)) })
    private val outboxDriver = NativeSqliteDriver(OutboxDatabase.Schema, OUTBOX_DB, onConfiguration = { it.copy(extendedConfig = it.extendedConfig.copy(basePath = dir)) })

    val mirror = MirrorStore(mirrorDriver)
    private val outbox = OutboxDatabase(outboxDriver)
    private val q = outbox.outboxQueries
    // iOS's uploader starts every "held" job, so a lost aircraft's files are marked "failed" (they keep the access message).
    val engine = SyncEngine(HttpSyncApi(http, baseUrl) { accessToken }, mirror, outbox, givenUpFileStatus = "failed")

    // --- Sync -------------------------------------------------------------------------------

    @Throws(Exception::class)
    suspend fun sync(): PushReport = engine.sync()
    @Throws(Exception::class)
    suspend fun pull(): Int = engine.pull()

    /** This build's version (CFBundleShortVersionString), held against the pull's minAppVersion (05 §6.8). */
    var appVersion: String?
        get() = engine.appVersion
        set(value) { engine.appVersion = value }

    /** The minAppVersion this build is below ("Update MyTailLog to keep syncing"), or null. Push waits while it is set. */
    fun updateRequired(): String? = engine.updateRequired()

    /** "Rebuild from the server": the mirror is dropped and pulled again from 0; the outbox stays. */
    @Throws(Exception::class)
    suspend fun rebuild(): Int = engine.rebuild()

    /** `choice`: keep_mine | keep_both | take_theirs | discard. */
    @Throws(Exception::class)
    suspend fun resolve(mutationId: String, choice: String) =
        engine.resolve(mutationId, Resolution.entries.first { it.wire == choice })

    // --- Outbox -----------------------------------------------------------------------------

    /** Queue one change; `payload` and `baseRow` are JSON objects as text. Refusals (unknown or online-only types, a missing base) throw to Swift. */
    @Throws(Exception::class)
    fun enqueue(id: String, type: String, aircraftId: String, payload: String, label: String,
                targetTable: String?, targetId: String?, base: String?, baseRow: String?, dependsOn: String?) {
        engine.enqueue(
            Mutation(id, type, aircraftId, Json.parseToJsonElement(payload).jsonObject, base),
            label,
            if (targetTable != null && targetId != null) RowRef(targetTable, targetId) else null,
            baseRow?.let { Json.parseToJsonElement(it).jsonObject },
            dependsOn,
        )
    }

    /** The owner's Discard on a waiting or refused change (M-SYS-01). */
    /** A discarded change never lands, so offline Status stops counting it at once (NAT-07). */
    fun discard(mutationId: String) = q.remove(mutationId).also { statusHold.forget() }

    /** Every queued change, oldest first, as a JSON array. */
    fun outboxJson(): String = buildJsonArray {
        for (m in q.all().executeAsList()) add(buildJsonObject {
            put("id", m.id); put("aircraftId", m.aircraft_id); put("type", m.type); put("label", m.label)
            put("createdAt", m.created_at); put("attempts", m.attempts); put("nextTryAt", m.next_try_at)
            put("status", m.status); put("error", m.error); put("targetTable", m.target_table); put("targetId", m.target_id)
            put("dependsOn", m.depends_on)
            put("payload", Json.parseToJsonElement(m.payload))
        })
    }.toString()

    /** The conflict's three-way diff (05 §6.6) as [{field, base, mine, theirs, clash}]. */
    fun diffJson(mutationId: String): String = diffsJson(engine.diff(mutationId)).toString()

    /** Whether "Keep both changes" may be offered for this conflict (no clash, every changed field checkable; 09 §5.5). */
    fun canKeepBoth(mutationId: String): Boolean = Conflicts.canKeepBoth(engine.diff(mutationId))

    /**
     * The conflict rules on one case, without the outbox: {diffs, canKeepBoth, keepBoth: {payload, baseFields} | null}.
     * The XCTest suite runs packages/shared/fixtures/sync-conflicts.json through this, so the framework the app ships
     * is held to the server's column aliases.
     */
    fun conflictCaseJson(type: String, payload: String, baseRow: String?, serverRow: String?): String {
        val p = Json.parseToJsonElement(payload).jsonObject
        val base = baseRow?.let { Json.parseToJsonElement(it).jsonObject }
        val server = serverRow?.let { Json.parseToJsonElement(it).jsonObject }
        val diffs = Conflicts.diff(base, p, server, type)
        val ok = Conflicts.canKeepBoth(diffs)
        return buildJsonObject {
            put("diffs", diffsJson(diffs))
            put("canKeepBoth", ok)
            if (ok) {
                val merged = Conflicts.onlyMine(p, base, type)
                put("keepBoth", buildJsonObject { put("payload", merged); put("baseFields", Conflicts.baseFields(merged, base, type)) })
            } else {
                put("keepBoth", JsonNull)
            }
        }.toString()
    }

    private fun diffsJson(diffs: List<FieldDiff>) = buildJsonArray {
        for (d in diffs) add(buildJsonObject {
            put("field", d.field); put("base", d.base ?: JsonNull); put("mine", d.mine); put("theirs", d.theirs ?: JsonNull)
            put("theirsKnown", d.theirsKnown); put("clash", d.clash); put("changedByMe", d.changedByMe); put("changedByThem", d.changedByThem)
            put("alwaysSent", d.alwaysSent)
        })
    }

    /** "Take theirs" reports waiting to close the server's conflict records. */
    fun pendingConflictReports(): Long = engine.pendingConflictReports()

    fun activityJson(limit: Long): String = buildJsonArray {
        for (a in q.recentActivity(limit).executeAsList()) add(buildJsonObject {
            put("at", a.at); put("kind", a.kind); put("text", a.text); put("ref", a.ref)
        })
    }.toString()

    // --- File jobs (05 §7.2; the transfer is Swift) -------------------------------------------

    fun addFile(id: String, kind: String, aircraftId: String, localPath: String, bytes: Long, sha256: String?, meta: String, createdAt: Long) =
        q.addFile(id, kind, aircraftId, localPath, bytes, sha256, meta, createdAt)

    fun setFileStatus(id: String, status: String, progress: Double, error: String?, attemptDelta: Long) =
        q.setFileStatus(status, progress, error, attemptDelta, id)

    fun removeFile(id: String) = q.removeFile(id)

    fun filesJson(): String = buildJsonArray {
        val rows = q.filesAll()
        for (f in rows) add(buildJsonObject {
            put("id", f.id); put("kind", f.kind); put("aircraftId", f.aircraft_id); put("localPath", f.local_path)
            put("bytes", f.bytes); put("status", f.status); put("progress", f.progress); put("attempts", f.attempts)
            put("error", f.error); put("createdAt", f.created_at); put("meta", Json.parseToJsonElement(f.meta))
        })
    }.toString()

    private fun com.mytaillog.core.db.outbox.OutboxQueries.filesAll() =
        outboxDriver.executeQuery(null, "SELECT id FROM file_job ORDER BY created_at, id", { cur ->
            val ids = mutableListOf<String>()
            while (cur.next().value) cur.getString(0)?.let(ids::add)
            QueryResult.Value(ids)
        }, 0).value.mapNotNull { fileById(it).executeAsOneOrNull() }

    // --- Mark done (NAT-03, 06 M-STATUS-06/07) ------------------------------------------------

    private val requests = Json { ignoreUnknownKeys = true; explicitNulls = false }

    /**
     * Validates and builds the `mx.complete` change for [requestJson] (a MarkDoneRequest). Returns
     * {"payload": {…} | null, "label": "…" | null, "problem": "…" | null}; Swift queues the payload under [mutationId].
     */
    fun markDoneJson(mutationId: String, requestJson: String, today: String): String = runCatching {
        val built = buildMarkDone(mutationId, requests.decodeFromString(MarkDoneRequest.serializer(), requestJson), today)
        buildJsonObject {
            put("payload", built.payload ?: JsonNull)
            put("label", built.label)
            put("problem", built.problem)
        }.toString()
    }.getOrDefault("""{"payload":null,"label":null,"problem":"That didn't work. Try again."}""")

    /** The open sheet's previewer, keyed by aircraft and mutation id: the mirror is read once per sheet, not per render. */
    private var previewer: Pair<String, MarkDonePreviewer>? = null
    private var previewJson: Pair<DueItem?, String>? = null

    /** The item as Status will show it once this change syncs (a DueItem as JSON), from the mirror; "" when unknown. */
    fun markDonePreviewJson(aircraftId: String, mutationId: String, requestJson: String, today: String): String = runCatching {
        val req = requests.decodeFromString(MarkDoneRequest.serializer(), requestJson)
        val sheet = "$aircraftId|$mutationId"
        val p = previewer?.takeIf { it.first == sheet }?.second
            ?: mirror.markDonePreviewer(aircraftId).also { previewer = sheet to it; previewJson = null }
        val item = p.preview(mutationId, req, today)
        previewJson?.takeIf { it.first === item }?.second
            ?: (item?.let { Json.encodeToString(DueItem.serializer(), it) }.orEmpty()).also { previewJson = item to it }
    }.getOrDefault("")

    // --- Offline Status (NAT-07, 09 §3.12) -----------------------------------------------------

    private val statusOut = Json { encodeDefaults = true; explicitNulls = true }

    /** Status held across a send until the next snapshot counts it (StatusHold). Swift calls in on the main actor. */
    private val statusHold = com.mytaillog.core.domain.due.StatusHold()

    /**
     * The server's status JSON ([statusJson], GET /api/aircraft/{id}/status as fetched or kept) with this phone's waiting
     * changes laid over it by the core: the same result Android's Status and widgets show. Returns the adjusted
     * snapshot in the same shape, plus `"onThisPhone": true` and `"localItems"`, or "" when nothing waiting moves Status
     * (show the server's as it is). Right after a send it keeps the changes just sent until a newer snapshot counts them.
     */
    fun offlineStatusJson(statusJson: String): String = runCatching {
        val server = com.mytaillog.core.api.parseStatus(statusJson)
        val local = mirror.offlineStatus(server.body, server.computedAt, q.all().executeAsList(), statusHold)
        if (!local.onThisPhone) return@runCatching ""
        val body = statusOut.encodeToJsonElement(com.mytaillog.core.domain.due.StatusBody.serializer(), local.body).jsonObject
        kotlinx.serialization.json.JsonObject(body + mapOf(
            "computedAt" to (server.computedAt?.let { JsonPrimitive(it) } ?: JsonNull),
            "onThisPhone" to JsonPrimitive(true),
            "localItems" to JsonArray(local.items.sorted().map { JsonPrimitive(it) }),
        )).toString()
    }.getOrDefault("")

    // --- Mirror reads -----------------------------------------------------------------------

    /** `_raw` of every row of a typed mirror table for one aircraft, as a JSON array. */
    fun rowsJson(table: String, aircraftId: String): String {
        require(MirrorTables.isTyped(table)) { "Not a typed mirror table: $table" }
        val rows = mirrorDriver.executeQuery(null, "SELECT _raw FROM $table WHERE aircraft_id = ? ORDER BY _seq", { cur ->
            val out = mutableListOf<String>()
            while (cur.next().value) cur.getString(0)?.let(out::add)
            QueryResult.Value(out)
        }, 1) { bindString(0, aircraftId) }.value
        return JsonArray(rows.map { Json.parseToJsonElement(it) }).toString()
    }

    /** Rows the mirror keeps as raw JSON (05 §6.2 unknown_record: component, document, weight_balance…) for one aircraft. */
    fun unknownRowsJson(table: String, aircraftId: String): String {
        val rows = mirrorDriver.executeQuery(null, "SELECT raw FROM unknown_record WHERE table_name = ?", { cur ->
            val out = mutableListOf<String>()
            while (cur.next().value) cur.getString(0)?.let(out::add)
            QueryResult.Value(out)
        }, 1) { bindString(0, table) }.value
        return JsonArray(rows.map { Json.parseToJsonElement(it) }.filter {
            (it as? kotlinx.serialization.json.JsonObject)?.get("aircraft_id")?.let { a -> (a as? kotlinx.serialization.json.JsonPrimitive)?.content } == aircraftId
        }).toString()
    }

    fun isTyped(table: String): Boolean = MirrorTables.isTyped(table)

    /** Whether a change of [type] carries the base `updated_at` of the row it edits (05 §6.4). */
    fun needsBase(type: String, payload: String): Boolean = com.mytaillog.core.domain.Mutations.needsBase(type, Json.parseToJsonElement(payload).jsonObject)

    /** Every aircraft row in the mirror, as a JSON array. */
    fun aircraftJson(): String {
        val rows = mirrorDriver.executeQuery(null, "SELECT _raw FROM aircraft ORDER BY tail_number", { cur ->
            val out = mutableListOf<String>()
            while (cur.next().value) cur.getString(0)?.let(out::add)
            QueryResult.Value(out)
        }, 0).value
        return JsonArray(rows.map { Json.parseToJsonElement(it) }).toString()
    }

    /** One stored row (`_raw`), or null: the base row of an edit. */
    fun rawJson(table: String, id: String): String? = mirror.raw(table, id)?.toString()

    fun cursor(): Long = mirror.cursor()

    // --- Search and the page cache (06 M-ASK-01, 05 §7.3) ---------------------------------------

    /** The aircraft's records matching [text], as [{kind, id, aircraftId, title, date, pageId, logbookId, trust, status}]. */
    fun searchJson(aircraftId: String, text: String, limit: Int): String = buildJsonArray {
        for (h in mirror.search(aircraftId, text, limit)) add(buildJsonObject {
            put("kind", h.kind.wire); put("id", h.id); put("aircraftId", h.aircraftId); put("title", h.title)
            put("date", h.date); put("pageId", h.pageId); put("logbookId", h.logbookId); put("trust", h.trust); put("status", h.status)
        })
    }.toString()

    /** A server row applied outside a pull (a push reply, a fixture): stored and indexed like a pulled one. */
    fun upsertRowJson(table: String, row: String) = mirror.upsertRow(table, Json.parseToJsonElement(row).jsonObject)

    /** Whether the search text reads as a question, so the Ask row leads (M-ASK-01; the rule Android uses too). */
    fun looksLikeQuestion(text: String): Boolean = com.mytaillog.core.api.AskApi.looksLikeQuestion(text)

    /** Pages cited by what is due: the page cache pins them. */
    fun citedPageIds(): List<String> = mirror.citedPageIds().sorted()

    /** Every mirrored page as [{id, aircraftId, version}], for the thumbnail backfill and the offline copy. */
    fun mirrorPagesJson(aircraftId: String?): String = buildJsonArray {
        for (p in mirror.mirrorPages(aircraftId)) add(buildJsonObject { put("id", p.id); put("aircraftId", p.aircraftId); put("version", p.version) })
    }.toString()

    /**
     * Applies one page shaped like GET /api/sync/pull's body to the mirror, cursor included. The sync engine pulls on its
     * own; this is for tests that need a phone that has pulled (the Capacitor import waits for one).
     */
    fun applyPullPageJson(json: String) =
        mirror.apply(Json { ignoreUnknownKeys = true }.decodeFromString(com.mytaillog.core.domain.PullPage.serializer(), json))

    // --- The previous app's unsent work (05 §29.3; Swift reads the old files, the core decides) ---------------

    private val legacy = LegacyImporter(engine, outbox, mirror, ::nowMs)

    @OptIn(kotlin.time.ExperimentalTime::class)
    private fun nowMs(): Long = kotlin.time.Clock.System.now().toEpochMilliseconds()

    private fun legacyFound(actionsJson: String, capturesJson: String, documentsJson: String, documentBodyIdsJson: String = "[]"): LegacyFound {
        fun rows(json: String) = Json.parseToJsonElement(json).jsonArray.map { row ->
            row.jsonObject.mapValues { (_, v) -> (v as? JsonPrimitive)?.contentOrNull }
        }
        return LegacyFound.of(
            rows(actionsJson), rows(capturesJson), Json.parseToJsonElement(documentsJson).jsonArray.map { it.toString() },
            Json.parseToJsonElement(documentBodyIdsJson).jsonArray.mapNotNull { (it as? JsonPrimitive)?.contentOrNull },
        )
    }

    /**
     * What the old app left, from its rows (`actionsJson` and `capturesJson`: arrays of column maps read with
     * [LegacyCapacitor]'s SQL; `documentsJson`: the readable `uploads/<id>.json` objects; `documentBodyIdsJson`: the ids of
     * every `uploads/<id>.b64`) as {changes, pages, documents, notice, welcome, unreadableLine, batches: [{batchId, aircraftId,
     * logbookId, handwritten, pages: [{id, capturedAt}]}], documentList: [{id, aircraftId, type, title, fileName, mimeType}]}.
     * Batch ids are the same on every call for the same pages.
     */
    fun legacySummaryJson(actionsJson: String, capturesJson: String, documentsJson: String, documentBodyIdsJson: String): String {
        val found = legacyFound(actionsJson, capturesJson, documentsJson, documentBodyIdsJson)
        return buildJsonObject {
            put("changes", found.changes); put("pages", found.pages); put("documents", found.documentCount)
            put("notice", found.notice()); put("welcome", found.welcome()); put("unreadableLine", found.unreadableLine())
            put("batches", buildJsonArray {
                for (b in LegacyImport.batches(found.captures)) add(buildJsonObject {
                    put("batchId", b.batchId); put("aircraftId", b.aircraftId); put("logbookId", b.logbookId); put("handwritten", b.handwritten)
                    put("pages", buildJsonArray { for (p in b.pages) add(buildJsonObject { put("id", p.id); put("capturedAt", p.capturedAt) }) })
                })
            })
            put("documentList", buildJsonArray {
                for (d in found.documents) add(buildJsonObject {
                    put("id", d.id); put("aircraftId", d.aircraftId); put("type", d.type); put("title", d.title); put("fileName", d.fileName); put("mimeType", d.mimeType)
                })
            })
        }.toString()
    }

    /** Queues the old changes (in order, once) and returns {queued, refused, alreadyHere} as id arrays. */
    fun legacyImportActionsJson(actionsJson: String): String {
        val r = legacy.importActions(legacyFound(actionsJson, "[]", "[]").actions)
        fun ids(l: List<String>) = buildJsonArray { l.forEach { add(JsonPrimitive(it)) } }
        return buildJsonObject { put("queued", ids(r.queued)); put("refused", ids(r.refused)); put("alreadyHere", ids(r.alreadyHere)) }.toString()
    }

    /** The manifest Swift keeps for the import; `mutationIdsJson` and `fileJobIdsJson` are arrays of ids. */
    fun legacyManifestJson(userId: String, mutationIdsJson: String, fileJobIdsJson: String): String {
        fun ids(json: String) = Json.parseToJsonElement(json).jsonArray.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }
        return LegacyManifest(userId, ids(mutationIdsJson), ids(fileJobIdsJson), nowMs()).toJson()
    }

    /** Imported work still on this phone (the old files may go at 0), or -1 when the manifest can't be read. */
    fun legacyPending(manifestJson: String): Int = LegacyManifest.fromJson(manifestJson)?.let(legacy::pending) ?: -1

    /** The manifest's user, or null when it can't be read. */
    fun legacyManifestUser(manifestJson: String): String? = LegacyManifest.fromJson(manifestJson)?.userId

    fun legacyLog(text: String) = legacy.log(text)

    /**
     * Whose work the previous version left (05 §29.3 step 2): "same", "other" or "unknown". `sessionsJson` is an array of
     * the stored session texts Swift read from the old app's Keychain items (LegacySession.isSessionKey accounts).
     */
    fun legacyOwnership(sessionsJson: String, signedInUserId: String): String {
        val sessions = runCatching { Json.parseToJsonElement(sessionsJson).jsonArray.mapNotNull { (it as? JsonPrimitive)?.contentOrNull } }.getOrDefault(emptyList())
        return LegacySession.ownership(sessions, signedInUserId).name.lowercase()
    }

    /** The old app's Keychain account names that hold its Supabase session (LegacySession.isSessionKey). */
    fun legacyIsSessionKey(key: String): Boolean = LegacySession.isSessionKey(key)

    fun close() {
        http.close()
        mirrorDriver.close()
        outboxDriver.close()
    }
}
