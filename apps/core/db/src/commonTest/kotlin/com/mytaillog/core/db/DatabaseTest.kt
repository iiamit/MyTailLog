package com.mytaillog.core.db

import app.cash.sqldelight.db.AfterVersion
import app.cash.sqldelight.db.QueryResult
import app.cash.sqldelight.db.SqlDriver
import app.cash.sqldelight.db.SqlSchema
import com.mytaillog.core.db.mirror.MirrorDatabase
import com.mytaillog.core.db.outbox.OutboxDatabase
import com.mytaillog.core.domain.PullPage
import com.mytaillog.core.domain.SyncChange
import com.mytaillog.core.domain.due.OfflineStatus
import com.mytaillog.core.domain.markdone.MarkDoneRequest
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

expect fun inMemoryDriver(schema: SqlSchema<QueryResult.Value<Unit>>): SqlDriver

class DatabaseTest {
    private fun row(vararg kv: Pair<String, Any?>) = JsonObject(kv.associate { (k, v) ->
        k to when (v) { null -> JsonNull; is Number -> JsonPrimitive(v); is Boolean -> JsonPrimitive(v); else -> JsonPrimitive(v.toString()) }
    })
    private fun upsert(table: String, id: String, seq: Long, r: JsonObject) = SyncChange(table, id, SyncChange.Op.Upsert, seq, r)

    @Test
    fun mirrorAppliesPagesAndKeepsTheCursor() {
        val store = MirrorStore(inMemoryDriver(MirrorDatabase.Schema))
        assertEquals(0L, store.cursor())
        store.apply(PullPage(listOf(upsert("squawk", "s1", 4, row("id" to "s1", "aircraft_id" to "a1"))), nextCursor = 4, hasMore = true))
        assertEquals(1L, store.count("squawk"))
        store.apply(PullPage(listOf(SyncChange("squawk", "s1", SyncChange.Op.Delete, 9)), nextCursor = 9, hasMore = false))
        assertEquals(9L, store.cursor())
        assertEquals(0L, store.count("squawk"))
    }

    @Test
    fun typedTablesMatchTheDeclaredColumns() {
        val driver = inMemoryDriver(MirrorDatabase.Schema)
        for ((table, cols) in MirrorTables.columns) {
            val actual = driver.executeQuery(null, "PRAGMA table_info($table)", { c ->
                val names = mutableListOf<String>()
                while (c.next().value) names += c.getString(1)!!
                QueryResult.Value(names)
            }, 0).value
            assertEquals(listOf("id", "aircraft_id", "updated_at") + cols.map { it.first } + listOf("_raw", "_seq"), actual, table)
        }
    }

    @Test
    fun typedRowsKeepTheirColumnsAndTheRawRow() {
        val store = MirrorStore(inMemoryDriver(MirrorDatabase.Schema))
        val page = row("id" to "p1", "aircraft_id" to "a1", "logbook_id" to "lb", "batch_id" to "b1", "page_sequence" to 3,
            "extraction_status" to "queued", "needs_look" to true, "updated_at" to "2026-11-18T10:00:00Z", "new_server_column" to "kept")
        store.apply(PullPage(listOf(
            upsert("page", "p1", 5, page),
            upsert("aircraft", "a1", 6, row("id" to "a1", "tail_number" to "N734DM", "year" to 1978)),
            upsert("visit_note", "v1", 7, row("id" to "v1")),
        ), nextCursor = 7, hasMore = false))
        val inBatch = store.db.mirrorQueries.pagesInBatch("b1").executeAsList().single()
        assertEquals(3L, inBatch.page_sequence)
        assertEquals(1L, inBatch.needs_look)
        assertEquals(JsonPrimitive("kept"), store.raw("page", "p1")!!["new_server_column"])
        assertEquals(1L, store.db.mirrorQueries.countUnknown().executeAsOne(), "a table this build doesn't know waits in unknown_record")
        assertEquals("v1", store.raw("visit_note", "v1")!!["id"].let { (it as JsonPrimitive).content })

        // A row the push returned keeps the seq the pull gave it.
        store.upsertRow("page", JsonObject(page + ("extraction_status" to JsonPrimitive("extracted"))))
        assertEquals("extracted", store.db.mirrorQueries.pagesInBatch("b1").executeAsOne().extraction_status)

        store.reset()
        assertEquals(0L, store.cursor())
        assertEquals(0L, store.count("page"))
        assertNull(store.raw("visit_note", "v1"))
    }

    @Test
    fun outboxQueuesInOrder() {
        val q = OutboxDatabase(inMemoryDriver(OutboxDatabase.Schema)).outboxQueries
        q.enqueue("m2", "a1", "oil.create", "{}", null, null, null, null, "Oil, 1 qt", 2_000, null)
        q.enqueue("m1", "a1", "squawk.create", "{}", null, null, null, null, "Squawk", 1_000, null)
        assertEquals(listOf("m1", "m2"), q.pending().executeAsList().map { it.id })
        q.markSending(listOf("m1"))
        assertEquals(listOf("m2"), q.pending().executeAsList().map { it.id })
        q.recoverSending()
        q.remove("m1")
        assertEquals(listOf("m2"), q.pending().executeAsList().map { it.id })
        repeat(205) { q.log(it.toLong(), "sent", "x", null); q.trimActivity() }
        assertEquals(200, q.recentActivity(500).executeAsList().size)
    }

    /**
     * outbox.db is never rebuilt, so every phone in the field upgrades in place. 1.sqm (v1 to v2) adds conflict_report:
     * a v1 file, with unsent work in it, must take the migration and keep that work.
     */
    @Test
    fun aV1OutboxMigratesAndKeepsItsWork() {
        val driver = inMemoryDriver(OutboxV1)
        driver.execute(null, "INSERT INTO mutation(id, aircraft_id, type, payload, label, created_at) VALUES ('m1', 'a1', 'oil.create', '{}', 'Oil', 1)", 0)
        driver.execute(null, "INSERT INTO file_job(id, kind, aircraft_id, local_path, bytes, meta, created_at) VALUES ('f1', 'page', 'a1', '/p.jpg', 10, '{}', 1)", 0)

        assertEquals(2L, OutboxDatabase.Schema.version)
        OutboxDatabase.Schema.migrate(driver, OutboxV1.version, OutboxDatabase.Schema.version)

        val q = OutboxDatabase(driver).outboxQueries
        assertEquals(listOf("m1"), q.all().executeAsList().map { it.id })
        assertEquals(listOf("f1"), q.filesToUpload().executeAsList().map { it.id })
        q.queueReport("m9", "take_theirs", 5)
        q.reportFailed("m9")
        val report = q.reports().executeAsList().single()
        assertEquals("m9" to "take_theirs", report.mutation_id to report.resolution)
        assertEquals(1L, report.attempts)
    }

    /** outbox.db as d70ffa2 shipped it (schema v1), before conflict_report. */
    private object OutboxV1 : SqlSchema<QueryResult.Value<Unit>> {
        override val version = 1L
        override fun create(driver: SqlDriver): QueryResult.Value<Unit> {
            listOf(
                """CREATE TABLE mutation (id TEXT NOT NULL PRIMARY KEY, aircraft_id TEXT NOT NULL, type TEXT NOT NULL,
                   payload TEXT NOT NULL, target_table TEXT, target_id TEXT, base TEXT, base_row TEXT, label TEXT NOT NULL,
                   created_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_try_at INTEGER,
                   status TEXT NOT NULL DEFAULT 'pending', error TEXT, server_row TEXT, depends_on TEXT, resolution TEXT)""",
                "CREATE INDEX mutation_order ON mutation(created_at, id)",
                """CREATE TABLE file_job (id TEXT NOT NULL PRIMARY KEY, kind TEXT NOT NULL, aircraft_id TEXT NOT NULL,
                   local_path TEXT NOT NULL, bytes INTEGER NOT NULL, sha256 TEXT, meta TEXT NOT NULL,
                   status TEXT NOT NULL DEFAULT 'held', progress REAL NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
                   error TEXT, created_at INTEGER NOT NULL)""",
                "CREATE TABLE activity (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, ref TEXT)",
            ).forEach { driver.execute(null, it, 0) }
            return QueryResult.Unit
        }

        override fun migrate(driver: SqlDriver, oldVersion: Long, newVersion: Long, vararg callbacks: AfterVersion) = QueryResult.Unit
    }

    /** NAT-03: Mark done's preview reads the mirror's rows for the aircraft and shows the item after the change. */
    @Test
    fun markDonePreviewWorksFromTheMirroredRows() {
        val store = MirrorStore(inMemoryDriver(MirrorDatabase.Schema))
        val req = MarkDoneRequest("mx1", "Annual", "2026-11-18", 2166.0, "tach")
        assertNull(store.markDonePreview("a1", "m1", req, "2026-11-18"), "no aircraft mirrored")
        store.apply(PullPage(listOf(
            upsert("aircraft", "a1", 1, row("id" to "a1", "tail_number" to "N734DM", "year" to 1978)),
            upsert("maintenance_item", "mx1", 2, row("id" to "mx1", "aircraft_id" to "a1", "kind" to "annual", "label" to "Annual",
                "regulatory" to true, "interval_months" to 12, "last_done_date" to "2025-10-02", "updated_at" to "2025-10-02T10:00:00Z")),
            upsert("hours_reading", "hr1", 3, row("id" to "hr1", "aircraft_id" to "a1", "reading_date" to "2026-11-10", "tach" to 2165.3,
                "hobbs" to null, "source" to "manual")),
        ), nextCursor = 3, hasMore = false))
        assertEquals("overdue", store.markDoneInput("a1")?.let { com.mytaillog.core.domain.due.computeStatus(it, "2026-11-18") }
            ?.items?.single { it.key == "mx:mx1" }?.status)
        val after = store.markDonePreview("a1", "m1", req, "2026-11-18")!!
        assertEquals("current", after.status)
        assertEquals("2027-11-30", after.calendar?.dueDate)
        assertEquals(2166.0, after.lastDone?.hours)
        assertNull(store.markDonePreview("a1", "m1", req.copy(itemId = "gone"), "2026-11-18"))

        // One sheet reads the mirror once and re-runs the engine only when the preview key changes.
        val previewer = store.markDonePreviewer("a1")
        assertEquals(after, previewer.preview("m1", req, "2026-11-18"))
        val vor = req.copy(vor = com.mytaillog.core.domain.markdone.VorLog("K", "+1", "lb", "Pat"))
        previewer.preview("m1", vor, "2026-11-18")
        previewer.preview("m1", vor.copy(vor = vor.vor!!.copy(place = "KBED VOT", bearingError = "+2")), "2026-11-18")
        assertEquals(2, previewer.loads, "typing in the VOR place and error doesn't re-run the preview")
        val earlier = previewer.preview("m1", req.copy(date = "2026-11-10"), "2026-11-18")!!
        assertEquals(3, previewer.loads)
        assertEquals("2027-11-30", earlier.calendar?.dueDate)
        assertNull(store.markDonePreviewer("nope").preview("m1", req, "2026-11-18"), "no aircraft mirrored")
    }


    /**
     * NAT-07: Status on the phone is the snapshot with the outbox laid over it. A flight and a Mark done waiting in the
     * outbox move hours left and the item; refused and conflicted changes don't; once the outbox drains, the snapshot is
     * shown as the server sent it.
     */
    @Test
    fun offlineStatusLaysTheOutboxOverTheSnapshot() {
        val store = MirrorStore(inMemoryDriver(MirrorDatabase.Schema))
        store.apply(PullPage(listOf(
            upsert("aircraft", "a1", 1, row("id" to "a1", "tail_number" to "N734DM", "enrollment_date" to "2026-01-01", "enrollment_tach" to 2000.0)),
            upsert("maintenance_item", "mx1", 2, row("id" to "mx1", "aircraft_id" to "a1", "kind" to "annual", "label" to "Annual",
                "regulatory" to true, "interval_months" to 12, "last_done_date" to "2025-10-02")),
            upsert("maintenance_item", "mx2", 3, row("id" to "mx2", "aircraft_id" to "a1", "kind" to "oil_change", "label" to "Oil change",
                "regulatory" to false, "interval_hours" to 50.0, "last_done_date" to "2026-10-01", "last_done_hours" to 2040.0, "meter" to "tach")),
            upsert("hours_reading", "hr1", 4, row("id" to "hr1", "aircraft_id" to "a1", "reading_date" to "2026-11-10", "tach" to 2080.0, "source" to "manual")),
        ), nextCursor = 4, hasMore = false))
        val snapshot = com.mytaillog.core.domain.due.computeStatus(store.markDoneInput("a1")!!, "2026-11-18")
        assertEquals(10.0, snapshot.items.single { it.key == "mx:mx2" }.hours?.remaining)
        assertEquals("overdue", snapshot.items.single { it.key == "mx:mx1" }.status)

        val q = OutboxDatabase(inMemoryDriver(OutboxDatabase.Schema)).outboxQueries
        q.enqueue("f1", "a1", "reading.create", """{"id":"f1","date":"2026-11-18","tach":2084.5,"source":"manual"}""", "hours_reading", "f1", null, null, "Flight", 1_000, null)
        q.enqueue("d1", "a1", "mx.complete", """{"itemId":"mx1","entryId":"d1","completionId":"d1","date":"2026-11-17","hours":null,"meter":"tach"}""", "maintenance_item", "mx1", "base", null, "Annual marked done", 2_000, null)
        q.enqueue("x1", "a1", "reading.create", """{"id":"x1","date":"2026-11-18","tach":2300.0}""", "hours_reading", "x1", null, null, "Flight", 3_000, null)
        q.setStatus("refused", "No", null, "x1")
        q.enqueue("o1", "a2", "reading.create", """{"id":"o1","date":"2026-11-18","tach":9999.0}""", "hours_reading", "o1", null, null, "Flight", 4_000, null)

        val waiting = waitingChanges(q.all().executeAsList(), "a1")
        assertEquals(listOf("f1", "d1"), waiting.map { it.id }, "refused changes and other aircraft are left out")
        val local = store.offlineStatus(snapshot, q.all().executeAsList())
        assertEquals(true, local.onThisPhone)
        assertEquals(5.5, local.body.items.single { it.key == "mx:mx2" }.hours?.remaining)
        val annual = local.body.items.single { it.key == "mx:mx1" }
        assertEquals("current", annual.status)
        assertEquals("2027-11-30", annual.calendar?.dueDate)

        // Every change lands: nothing waits, and the server's snapshot is shown as it is.
        listOf("f1", "d1", "x1", "o1").forEach(q::remove)
        val synced = store.offlineStatus(snapshot, q.all().executeAsList())
        assertEquals(false, synced.onThisPhone)
        assertEquals(snapshot, synced.body)
    }

    /**
     * NAT-07: a push drains the outbox before the next snapshot arrives. The adjusted Status is held over the same
     * server snapshot until a newer one comes; a refusal or a discarded change ends the hold.
     */
    @Test
    fun offlineStatusIsHeldAcrossASendUntilANewerSnapshot() {
        val store = MirrorStore(inMemoryDriver(MirrorDatabase.Schema))
        store.apply(PullPage(listOf(
            upsert("aircraft", "a1", 1, row("id" to "a1", "tail_number" to "N734DM", "enrollment_date" to "2026-01-01", "enrollment_tach" to 2000.0)),
            upsert("maintenance_item", "mx2", 2, row("id" to "mx2", "aircraft_id" to "a1", "kind" to "oil_change", "label" to "Oil change",
                "regulatory" to false, "interval_hours" to 50.0, "last_done_date" to "2026-10-01", "last_done_hours" to 2040.0, "meter" to "tach")),
            upsert("hours_reading", "hr1", 3, row("id" to "hr1", "aircraft_id" to "a1", "reading_date" to "2026-11-10", "tach" to 2080.0, "source" to "manual")),
        ), nextCursor = 3, hasMore = false))
        val snapshot = com.mytaillog.core.domain.due.computeStatus(store.markDoneInput("a1")!!, "2026-11-18")
        val at = "2026-11-18T08:00:00Z"
        val hold = com.mytaillog.core.domain.due.StatusHold()
        val q = OutboxDatabase(inMemoryDriver(OutboxDatabase.Schema)).outboxQueries
        fun oil(s: OfflineStatus) = s.body.items.single { it.key == "mx:mx2" }.hours?.remaining

        q.enqueue("f1", "a1", "reading.create", """{"id":"f1","date":"2026-11-18","tach":2084.5,"source":"manual"}""", "hours_reading", "f1", null, null, "Flight", 1_000, null)
        assertEquals(5.5, oil(store.offlineStatus(snapshot, at, q.all().executeAsList(), hold)))

        // The push lands: the outbox is empty, but the snapshot is still the one from before it. The flight still counts.
        q.remove("f1")
        val sent = store.offlineStatus(snapshot, at, q.all().executeAsList(), hold)
        assertEquals(true, sent.onThisPhone)
        assertEquals(5.5, oil(sent))
        // Without a hold (the old path) it would jump back.
        assertEquals(10.0, oil(store.offlineStatus(snapshot, q.all().executeAsList())))

        // The server's next snapshot counts it: shown as it is, and the hold is gone.
        val newer = com.mytaillog.core.domain.due.computeStatus(store.markDoneInput("a1")!!, "2026-11-18")
        val next = store.offlineStatus(newer, "2026-11-18T09:00:00Z", q.all().executeAsList(), hold)
        assertEquals(false, next.onThisPhone)
        assertEquals(newer, next.body)
        assertEquals(false, store.offlineStatus(snapshot, at, q.all().executeAsList(), hold).onThisPhone, "an old snapshot never brings it back")

        // A refused change never lands: no hold.
        q.enqueue("f2", "a1", "reading.create", """{"id":"f2","date":"2026-11-18","tach":2084.5,"source":"manual"}""", "hours_reading", "f2", null, null, "Flight", 2_000, null)
        assertEquals(true, store.offlineStatus(snapshot, at, q.all().executeAsList(), hold).onThisPhone)
        q.setStatus("refused", "No", null, "f2")
        val refused = store.offlineStatus(snapshot, at, q.all().executeAsList(), hold)
        assertEquals(false, refused.onThisPhone)
        assertEquals(10.0, oil(refused))

        // A change discarded here never lands either.
        q.remove("f2")
        q.enqueue("f3", "a1", "reading.create", """{"id":"f3","date":"2026-11-18","tach":2084.5,"source":"manual"}""", "hours_reading", "f3", null, null, "Flight", 3_000, null)
        assertEquals(true, store.offlineStatus(snapshot, at, q.all().executeAsList(), hold).onThisPhone)
        q.remove("f3"); hold.forget()
        assertEquals(10.0, oil(store.offlineStatus(snapshot, at, q.all().executeAsList(), hold)))
    }
}
