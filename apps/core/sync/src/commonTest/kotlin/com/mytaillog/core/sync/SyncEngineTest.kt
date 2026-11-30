package com.mytaillog.core.sync

import app.cash.sqldelight.db.QueryResult
import app.cash.sqldelight.db.SqlDriver
import app.cash.sqldelight.db.SqlSchema
import com.mytaillog.core.api.BookWrites
import com.mytaillog.core.api.EntryRow
import com.mytaillog.core.api.SyncApi
import com.mytaillog.core.api.SyncHttpException
import com.mytaillog.core.db.MirrorStore
import com.mytaillog.core.db.mirror.MirrorDatabase
import com.mytaillog.core.db.outbox.OutboxDatabase
import com.mytaillog.core.domain.AccessSnapshot
import com.mytaillog.core.domain.AccessGrant
import com.mytaillog.core.domain.Mutation
import com.mytaillog.core.domain.PullPage
import com.mytaillog.core.domain.PushResult
import com.mytaillog.core.domain.SyncChange
import com.mytaillog.core.domain.markdone.MarkDone
import com.mytaillog.core.domain.markdone.MarkDoneRequest
import com.mytaillog.core.domain.markdone.buildMarkDone
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

expect fun inMemoryDriver(schema: SqlSchema<QueryResult.Value<Unit>>): SqlDriver

class SyncEngineTest {
    private fun obj(vararg kv: Pair<String, String>) = JsonObject(kv.associate { it.first to JsonPrimitive(it.second) })

    /** A fake transport: pull pages in order, push answers from [answer] (default ok), or fails while [down]. */
    private class FakeApi(var pages: MutableList<() -> PullPage> = mutableListOf()) : SyncApi {
        val cursors = mutableListOf<Long>()
        val batches = mutableListOf<List<Mutation>>()
        val resolved = mutableListOf<Pair<String, String>>()
        var down = false
        var resolveDown = false
        /** The aircraft GET /sync/v2/access lists; null = the transport doesn't report access. */
        var access: List<String>? = null
        /** Per aircraft, its history pages from cursor 0 (GET /sync/v2/pull?aircraftId=). */
        val history = mutableMapOf<String, MutableList<PullPage>>()
        val aircraftPulls = mutableListOf<Pair<String, Long>>()
        var answer: (Mutation) -> PushResult = { PushResult(it.id, PushResult.Status.Ok, row = null) }
        override suspend fun pull(cursor: Long, limit: Int): PullPage {
            cursors += cursor
            return pages.removeFirstOrNull()?.invoke() ?: PullPage(emptyList(), cursor, hasMore = false)
        }
        override suspend fun push(mutations: List<Mutation>): List<PushResult> {
            if (down) throw IllegalStateException("offline")
            batches += mutations
            return mutations.map(answer)
        }
        override suspend fun resolveConflict(mutationId: String, resolution: String) {
            if (resolveDown) throw IllegalStateException("offline")
            resolved += mutationId to resolution
        }
        override suspend fun access(): AccessSnapshot? {
            if (down) throw IllegalStateException("offline")
            return access?.let { ids -> AccessSnapshot(ids.map { AccessGrant(it, "owner") }) }
        }
        override suspend fun pullAircraft(aircraftId: String, cursor: Long, limit: Int): PullPage {
            aircraftPulls += aircraftId to cursor
            return history[aircraftId]?.removeFirstOrNull() ?: PullPage(emptyList(), cursor, hasMore = false)
        }
    }

    private class Rig(val api: FakeApi = FakeApi(), givenUpFileStatus: String? = null) {
        var clock = 1_000L
        val mirror = MirrorStore(inMemoryDriver(MirrorDatabase.Schema))
        val outbox = OutboxDatabase(inMemoryDriver(OutboxDatabase.Schema))
        val engine = SyncEngine(api, mirror, outbox, { clock }, givenUpFileStatus)
        fun status(id: String) = outbox.outboxQueries.byId(id).executeAsOneOrNull()?.status
        fun queue(id: String, type: String = "oil.create", aircraft: String = "a1", target: RowRef? = null, base: String? = null, dependsOn: String? = null, payload: JsonObject = JsonObject(emptyMap()), baseRow: JsonObject? = null) {
            clock += 1
            engine.enqueue(Mutation(id, type, aircraft, payload, base), label = id, target = target, baseRow = baseRow, dependsOn = dependsOn)
        }
    }

    @Test
    fun ownEditsRebaseButAnInterveningRemoteEditStillConflicts() = runTest {
        for (remoteEdit in listOf(false, true)) {
            val rig = Rig()
            val target = RowRef("squawk", "s1")
            rig.queue("first", type = "squawk.update", target = target, base = "t0")
            rig.queue("second", type = "squawk.update", target = target, base = "t0")
            var serverVersion = "t0"
            rig.api.answer = { mutation ->
                if (mutation.id == "second" && remoteEdit) serverVersion = "remote"
                if (mutation.base != serverVersion) {
                    PushResult(mutation.id, PushResult.Status.Conflict, obj("id" to "s1", "updated_at" to serverVersion))
                } else {
                    serverVersion = if (mutation.id == "first") "t1" else "t2"
                    PushResult(mutation.id, PushResult.Status.Ok, obj("id" to "s1", "aircraft_id" to "a1", "updated_at" to serverVersion))
                }
            }
            val result = rig.engine.push()
            assertEquals("t1", rig.api.batches[1].single().base)
            assertEquals(if (remoteEdit) 1 else 2, result.ok)
            assertEquals(if (remoteEdit) 1 else 0, result.conflicts)
        }
    }

    @Test
    fun pullLoopsFromTheStoredCursorUntilNoMore() = runTest {
        val change = SyncChange("squawk", "s1", SyncChange.Op.Delete, 3)
        val rig = Rig(FakeApi(mutableListOf({ PullPage(listOf(change), 3, hasMore = true) }, { PullPage(listOf(change), 7, hasMore = false) })))
        assertEquals(2, rig.engine.pull())
        assertEquals(listOf(0L, 3L), rig.api.cursors)
        assertEquals(7L, rig.mirror.cursor())
    }

    @Test
    fun resyncRequiredRebuildsTheMirrorFromZeroAndKeepsTheOutbox() = runTest {
        val rig = Rig()
        rig.mirror.apply(PullPage(listOf(SyncChange("squawk", "old", SyncChange.Op.Upsert, 5, obj("id" to "old", "aircraft_id" to "a1"))), 5, false))
        rig.queue("m1")
        rig.api.pages = mutableListOf(
            { throw SyncHttpException(410, """{"code":"resync_required"}""") },
            { PullPage(listOf(SyncChange("squawk", "new", SyncChange.Op.Upsert, 90, obj("id" to "new", "aircraft_id" to "a1"))), 90, false) },
        )
        rig.engine.pull()
        assertEquals(listOf(5L, 0L), rig.api.cursors)
        assertEquals(1L, rig.mirror.count("squawk"))
        assertEquals(90L, rig.mirror.cursor())
        assertEquals("pending", rig.status("m1"), "unsent work survives a rebuild")
    }

    @Test
    fun pushSendsOldestFirstOneAircraftAtATimeInHundreds() = runTest {
        val rig = Rig()
        repeat(150) { rig.queue("a$it") }
        rig.queue("b0", aircraft = "a2")
        val report = rig.engine.push()
        assertEquals(listOf(100, 50, 1), rig.api.batches.map { it.size })
        assertEquals("a0", rig.api.batches[0].first().id)
        assertEquals(151, report.ok)
        assertEquals(0L, rig.engine.summary().waiting)
    }

    @Test
    fun refusesOnlineOnlyAndMissingBaseAtEnqueue() {
        val rig = Rig()
        assertFailsWith<IllegalArgumentException> { rig.queue("x", type = "aircraft.enroll") }
        assertFailsWith<IllegalArgumentException> { rig.queue("y", type = "entry.update") }
    }

    @Test
    fun aNetworkFailureKeepsEverythingWithBackoff() = runTest {
        val rig = Rig()
        rig.queue("m1")
        rig.api.down = true
        assertTrue(rig.engine.push().offline)
        assertEquals("pending", rig.status("m1"))
        // Not due yet: nothing is sent even when the network is back.
        rig.api.down = false
        assertEquals(0, rig.engine.push().ok)
        rig.clock += SyncEngine.backoffMs(1)
        assertEquals(1, rig.engine.push().ok)
        assertEquals(listOf(5_000L, 10_000L, 20_000L, 900_000L), listOf(1L, 2L, 3L, 30L).map(SyncEngine::backoffMs))
    }

    @Test
    fun aConflictBlocksLaterChangesToTheSameRowOnly() = runTest {
        val rig = Rig()
        val row = RowRef("squawk", "s1")
        val theirs = obj("id" to "s1", "aircraft_id" to "a1", "description" to "Left brake soft", "updated_at" to "2026-11-18T09:12:00Z")
        rig.queue("m1", type = "squawk.update", target = row, base = "2026-11-18T09:00:00Z", payload = obj("squawkId" to "s1", "description" to "Brake fixed"))
        rig.queue("m2", type = "squawk.resolve", target = row, base = "2026-11-18T09:00:00Z")
        rig.queue("m3", type = "oil.create", target = RowRef("oil_addition", "o1"))
        rig.api.answer = { if (it.id == "m1") PushResult(it.id, PushResult.Status.Conflict, row = theirs) else PushResult(it.id, PushResult.Status.Ok) }
        val report = rig.engine.push()
        assertEquals(1, report.conflicts)
        assertEquals(listOf(listOf("m1", "m3")), rig.api.batches.map { b -> b.map { it.id } }, "one change per row per request")
        assertEquals("conflict", rig.status("m1"))
        assertEquals("blocked", rig.status("m2"))
        assertEquals(null, rig.status("m3"))
        assertEquals(1L, rig.engine.summary().conflicts)

        // Keep mine: re-sent with the server's updated_at as the new base; the blocked change follows.
        val diff = rig.engine.diff("m1").single()
        assertEquals("description", diff.field)
        assertTrue(diff.changedByMe)
        rig.api.answer = { PushResult(it.id, PushResult.Status.Ok) }
        rig.engine.resolve("m1", Resolution.KeepMine)
        rig.engine.push()
        assertEquals("2026-11-18T09:12:00Z", rig.api.batches[1].single().base)
        assertEquals(listOf("m2"), rig.api.batches[2].map { it.id })
        assertEquals(0L, rig.engine.summary().waiting)
    }

    @Test
    fun takeTheirsAppliesTheServerRowAndClosesTheServerRecord() = runTest {
        val rig = Rig()
        val theirs = obj("id" to "s1", "aircraft_id" to "a1", "description" to "Theirs", "updated_at" to "2026-11-18T09:12:00Z")
        rig.queue("m1", type = "squawk.update", target = RowRef("squawk", "s1"), base = "t0", payload = obj("description" to "Mine"))
        rig.api.answer = { PushResult(it.id, PushResult.Status.Conflict, row = theirs) }
        rig.engine.push()
        rig.engine.resolve("m1", Resolution.TakeTheirs)
        assertEquals(null, rig.status("m1"))
        assertEquals(JsonPrimitive("Theirs"), rig.mirror.raw("squawk", "s1")!!["description"])
        assertEquals(listOf("m1" to "take_theirs"), rig.api.resolved)
    }

    @Test
    fun keepBothSendsOnlyMyChangedFields() = runTest {
        val payload = obj("squawkId" to "s1", "description" to "Mine", "severity" to "minor")
        val base = obj("id" to "s1", "description" to "Old", "severity" to "minor", "updated_at" to "t0")
        val theirs = obj("id" to "s1", "description" to "Old", "severity" to "grounding", "updated_at" to "t1")
        assertTrue(Conflicts.canKeepBoth(Conflicts.diff(base, payload, theirs)))
        assertEquals(setOf("squawkId", "description"), Conflicts.onlyMine(payload, base).keys)
        assertFalse(Conflicts.canKeepBoth(Conflicts.diff(base, payload, obj("description" to "Theirs"))))
    }

    @Test
    fun aRefusalIsFinalAndRefusesItsDependents() = runTest {
        val rig = Rig()
        rig.queue("sq", type = "squawk.create")
        rig.queue("photo", type = "squawk.create", dependsOn = "sq")
        rig.api.answer = { PushResult(it.id, PushResult.Status.Error, error = "You don't have edit access to this aircraft.", code = "viewer_read_only") }
        val report = rig.engine.push()
        assertEquals(1, report.refused)
        assertEquals(listOf(listOf("sq")), rig.api.batches.map { b -> b.map { it.id } }, "a dependent waits for its dependency")
        assertEquals("refused", rig.status("sq"))
        assertEquals("refused", rig.status("photo"))
        assertEquals(2L, rig.engine.summary().refused)
    }

    @Test
    fun aChangeWaitsForTheFileItRegisters() = runTest {
        val rig = Rig()
        rig.outbox.outboxQueries.addFile("f1", "page", "a1", "/outbox/pages/f1.jpg", 1_000, null, "{}", 1)
        rig.queue("reg", type = "page.register", dependsOn = "f1")
        rig.engine.push()
        assertTrue(rig.api.batches.isEmpty())
        rig.outbox.outboxQueries.setFileStatus("uploaded", 1.0, null, 0, "f1")
        rig.engine.push()
        assertEquals(listOf("reg"), rig.api.batches.single().map { it.id })
    }

    @Test
    fun anAcceptedRowLandsInTheMirrorAndAKilledPushIsResent() = runTest {
        val rig = Rig()
        rig.queue("p1", type = "page.register", target = RowRef("page", "p1"))
        // The process died mid-push: the mutation was marked sending and never acknowledged.
        rig.outbox.outboxQueries.markSending(listOf("p1"))
        val restarted = SyncEngine(rig.api, rig.mirror, rig.outbox, { rig.clock })
        assertEquals("pending", rig.status("p1"))
        rig.api.answer = { PushResult(it.id, PushResult.Status.Ok, row = obj("id" to "p1", "aircraft_id" to "a1", "extraction_status" to "queued")) }
        restarted.push()
        assertEquals(JsonPrimitive("queued"), rig.mirror.raw("page", "p1")!!["extraction_status"])
    }

    // ---------------------------------------------------------------------------------------
    // COR-03: "Keep both changes" on the aliased types, and the offline "Take theirs" report
    // ---------------------------------------------------------------------------------------

    private fun reading(date: String, tach: Double, updatedAt: String) = buildJsonObject {
        put("id", "r1"); put("aircraft_id", "a1"); put("reading_date", date); put("tach", tach); put("updated_at", updatedAt)
    }

    private fun readingEdit(date: String, tach: Double) = buildJsonObject { put("readingId", "r1"); put("date", date); put("tach", tach) }

    @Test
    fun keepBothSeesAClashOnAnAliasedColumnAndIsNotOffered() = runTest {
        val rig = Rig()
        rig.queue("m1", type = "reading.update", target = RowRef("hours_reading", "r1"), base = "t0",
            payload = readingEdit("2026-11-12", 4212.4), baseRow = reading("2026-11-10", 4212.4, "t0"))
        rig.api.answer = { PushResult(it.id, PushResult.Status.Conflict, row = reading("2026-11-11", 4212.4, "t1")) }
        rig.engine.push()
        val date = rig.engine.diff("m1").single { it.field == "reading_date" }
        assertTrue(date.clash, "both moved the date: the payload's `date` is the row's reading_date")
        assertFalse(Conflicts.canKeepBoth(rig.engine.diff("m1")))
        assertFailsWith<IllegalArgumentException> { rig.engine.resolve("m1", Resolution.KeepBoth) }
        assertEquals("conflict", rig.status("m1"))
    }

    @Test
    fun keepBothSendsOnlyMyFieldsWithTheirBaseValues() = runTest {
        val rig = Rig()
        val base = reading("2026-11-10", 4212.4, "t0")
        rig.queue("m1", type = "reading.update", target = RowRef("hours_reading", "r1"), base = "t0",
            payload = readingEdit("2026-11-10", 4214.8), baseRow = base)
        rig.api.answer = { PushResult(it.id, PushResult.Status.Conflict, row = reading("2026-11-11", 4212.4, "t1")) }
        rig.engine.push()
        rig.engine.resolve("m1", Resolution.KeepBoth)
        // The server refuses the merge if the other person moved a re-sent field meanwhile: it comes back a conflict
        // and the yours/theirs diff still measures against what the owner saw.
        rig.api.answer = { PushResult(it.id, PushResult.Status.Conflict, row = reading("2026-11-11", 4213.0, "t1")) }
        rig.engine.push()
        val sent = rig.api.batches[1].single()
        assertEquals("t1", sent.base, "the merge is made on the conflict's row")
        assertEquals("keep_both", sent.resolution)
        assertEquals(setOf("readingId", "tach"), sent.payload.keys, "their date is not re-sent")
        assertEquals(buildJsonObject { put("tach", 4212.4) }, sent.baseFields)
        val tach = rig.engine.diff("m1").single { it.field == "tach" }
        assertEquals(JsonPrimitive(4212.4), tach.base)
        assertTrue(tach.clash)
    }

    /**
     * mx.complete at the same hours as last time (the aircraft hasn't flown), then a co-owner renames the item. The
     * server treats a missing `hours` as null, so Keep both must still send hours (SyncColumns.ALWAYS_SEND); before
     * the fix onlyMine dropped it and the push cleared last_done_hours while the phone said both changes were kept.
     */
    @Test
    fun keepBothOnMxCompleteStillSendsHoursThatEqualTheBase() = runTest {
        val rig = Rig()
        fun item(label: String, hours: Double, updatedAt: String) = buildJsonObject {
            put("id", "mx1"); put("aircraft_id", "a1"); put("label", label)
            put("last_done_date", "2025-11-14"); put("last_done_hours", hours); put("updated_at", updatedAt)
        }
        val payload = buildJsonObject { put("itemId", "mx1"); put("date", "2026-11-15"); put("hours", 4100.2) }
        rig.queue("m1", type = "mx.complete", target = RowRef("maintenance_item", "mx1"), base = "t0",
            payload = payload, baseRow = item("Annual", 4100.2, "t0"))
        rig.api.answer = { PushResult(it.id, PushResult.Status.Conflict, row = item("Annual inspection", 4100.2, "t1")) }
        rig.engine.push()
        assertTrue(Conflicts.canKeepBoth(rig.engine.diff("m1")))
        rig.engine.resolve("m1", Resolution.KeepBoth)
        rig.api.answer = { PushResult(it.id, PushResult.Status.Ok, row = item("Annual inspection", 4100.2, "t2")) }
        rig.engine.push()
        val sent = rig.api.batches[1].single()
        assertEquals(setOf("itemId", "date", "hours"), sent.payload.keys)
        assertEquals(buildJsonObject { put("date", "2025-11-14"); put("hours", 4100.2) }, sent.baseFields)

        // Had they recorded other hours, Keep both is not offered: my unchanged hours would still overwrite theirs.
        val other = Rig()
        other.queue("m1", type = "mx.complete", target = RowRef("maintenance_item", "mx1"), base = "t0",
            payload = payload, baseRow = item("Annual", 4100.2, "t0"))
        other.api.answer = { PushResult(it.id, PushResult.Status.Conflict, row = item("Annual", 4213.5, "t1")) }
        other.engine.push()
        assertFalse(Conflicts.canKeepBoth(other.engine.diff("m1")))
    }

    @Test
    fun takeTheirsWhileOfflineReportsOnTheNextSync() = runTest {
        val rig = Rig()
        val theirs = obj("id" to "s1", "aircraft_id" to "a1", "description" to "Theirs", "updated_at" to "t1")
        rig.queue("m1", type = "squawk.update", target = RowRef("squawk", "s1"), base = "t0", payload = obj("description" to "Mine"))
        rig.api.answer = { PushResult(it.id, PushResult.Status.Conflict, row = theirs) }
        rig.engine.push()
        rig.api.resolveDown = true
        rig.engine.resolve("m1", Resolution.TakeTheirs)
        assertEquals(null, rig.status("m1"), "the change is gone from the phone")
        assertEquals(1L, rig.engine.pendingConflictReports(), "the server's conflict record isn't forgotten")
        rig.engine.sync()
        assertEquals(1L, rig.engine.pendingConflictReports())
        rig.api.resolveDown = false
        rig.engine.sync()
        assertEquals(listOf("m1" to "take_theirs"), rig.api.resolved)
        assertEquals(0L, rig.engine.pendingConflictReports())
    }

    // ---------------------------------------------------------------------------------------
    // COR-04: access changes reach the mirror (share, revoke, transfer, delete)
    // ---------------------------------------------------------------------------------------

    private fun aircraft(id: String, tail: String) = obj("id" to id, "tail_number" to tail, "updated_at" to "t")
    private fun row(id: String, aircraft: String) = obj("id" to id, "aircraft_id" to aircraft, "updated_at" to "t")
    private fun up(table: String, row: JsonObject, seq: Long) = SyncChange(table, (row["id"] as JsonPrimitive).content, SyncChange.Op.Upsert, seq, row)
    private fun refusal(rig: Rig, id: String) = rig.outbox.outboxQueries.byId(id).executeAsOne().error

    /** A phone that has synced N734DM (a1) and N4321J (a2) to cursor 50, with a component kept as an unknown row. */
    private fun syncedWithTwo(givenUpFileStatus: String? = null): Rig {
        val rig = Rig(givenUpFileStatus = givenUpFileStatus)
        rig.api.access = listOf("a1", "a2")
        rig.api.pages = mutableListOf({
            PullPage(listOf(
                up("aircraft", aircraft("a1", "N734DM"), 1), up("aircraft", aircraft("a2", "N4321J"), 2),
                up("squawk", row("s1", "a1"), 3), up("squawk", row("s2", "a2"), 4), up("log_entry", row("e2", "a2"), 5),
                up("component", row("c1", "a1"), 6), up("component", row("c2", "a2"), 7),
            ), 50, hasMore = false)
        })
        return rig
    }

    @Test
    fun aShareAfterTheFirstSyncBringsTheAircraftsWholeHistory() = runTest {
        val rig = Rig()
        rig.api.access = listOf("a1")
        rig.api.pages = mutableListOf({ PullPage(listOf(up("aircraft", aircraft("a1", "N734DM"), 1)), 500, hasMore = false) })
        rig.engine.sync()
        assertEquals(setOf("a1"), rig.mirror.knownAircraft())
        assertTrue(rig.api.aircraftPulls.isEmpty(), "the first sync's own pull from cursor 0 brought everything")

        // N4321J is shared with this account; its history (seq 10–30) is older than the phone's cursor (500).
        rig.api.access = listOf("a1", "a2")
        rig.api.history["a2"] = mutableListOf(
            PullPage(listOf(up("aircraft", aircraft("a2", "N4321J"), 10), up("logbook", row("lb2", "a2"), 20)), 20, hasMore = true),
            PullPage(listOf(up("log_entry", row("e2", "a2"), 30)), 30, hasMore = false),
        )
        val report = rig.engine.sync()
        assertEquals(1, report.gainedAccess)
        assertEquals(listOf("a2" to 0L, "a2" to 20L), rig.api.aircraftPulls, "pulled from cursor 0, paged")
        assertEquals(2L, rig.mirror.count("aircraft"))
        assertEquals(1L, rig.mirror.count("logbook"))
        assertEquals(1L, rig.mirror.count("log_entry"))
        assertEquals(500L, rig.mirror.cursor(), "the account's cursor is untouched by one aircraft's history")
        assertEquals(setOf("a1", "a2"), rig.mirror.knownAircraft())

        rig.engine.sync()
        assertEquals(2, rig.api.aircraftPulls.size, "history is pulled once")
    }

    @Test
    fun aRevokedShareLeavesTheMirrorAndItsUnsentWorkIsRefused() = runTest {
        val rig = syncedWithTwo()
        rig.engine.sync()
        rig.queue("mine", aircraft = "a1")
        rig.queue("theirs", type = "squawk.create", aircraft = "a2")
        rig.outbox.outboxQueries.addFile("f2", "page", "a2", "/outbox/pages/f2.jpg", 10, null, "{}", 1)

        rig.api.access = listOf("a1") // the owner of N4321J removed this account
        val report = rig.engine.sync()

        assertEquals(listOf("N4321J"), report.lostAccess)
        assertEquals(1L, rig.mirror.count("aircraft"))
        assertEquals(1L, rig.mirror.count("squawk"))
        assertEquals(0L, rig.mirror.count("log_entry"))
        assertEquals(null, rig.mirror.raw("component", "c2"), "unknown rows of the aircraft go too")
        assertTrue(rig.mirror.raw("component", "c1") != null)
        assertEquals("refused", rig.status("theirs"))
        assertEquals("You no longer have access to N4321J. These changes can't be uploaded.", refusal(rig, "theirs"))
        assertEquals(listOf("mine"), rig.api.batches.flatten().map { it.id }, "nothing is sent for the lost aircraft")
        val file = rig.outbox.outboxQueries.fileById("f2").executeAsOne()
        assertEquals("You no longer have access to N4321J. These changes can't be uploaded.", file.error)
        assertTrue(file.attempts >= SyncEngine.ACCESS_ENDED_ATTEMPTS)
        assertEquals(setOf("a1"), rig.mirror.knownAircraft())
        assertTrue(rig.outbox.outboxQueries.recentActivity(10).executeAsList().any { it.text == "You no longer have access to N4321J." })
    }

    /**
     * iOS's uploader starts every "held" job and ignores attempts, so on iOS (givenUpFileStatus = "failed") a lost
     * aircraft's files must leave "held": otherwise each was uploaded once more, refused, and ended with the server's
     * error instead of the access message. Android keeps the status and goes by attempts.
     */
    @Test
    fun onIosALostAircraftsFilesAreFailedWithTheAccessMessage() = runTest {
        val rig = syncedWithTwo(givenUpFileStatus = "failed")
        rig.engine.sync()
        rig.outbox.outboxQueries.addFile("f2", "page", "a2", "/outbox/pages/f2.jpg", 10, null, "{}", 1)
        rig.outbox.outboxQueries.addFile("f3", "page", "a2", "/outbox/pages/f3.jpg", 10, null, "{}", 2)
        rig.outbox.outboxQueries.setFileStatus("registered", 1.0, null, 0, "f3")
        rig.outbox.outboxQueries.addFile("f1", "page", "a1", "/outbox/pages/f1.jpg", 10, null, "{}", 3)

        rig.api.access = listOf("a1")
        rig.engine.sync()

        val f2 = rig.outbox.outboxQueries.fileById("f2").executeAsOne()
        assertEquals("failed", f2.status, "not \"held\": the iOS uploader won't start it")
        assertEquals("You no longer have access to N4321J. These changes can't be uploaded.", f2.error)
        assertEquals("registered", rig.outbox.outboxQueries.fileById("f3").executeAsOne().status)
        assertEquals("held", rig.outbox.outboxQueries.fileById("f1").executeAsOne().status, "the other aircraft's file is untouched")
        assertEquals(listOf("f1"), rig.outbox.outboxQueries.filesToUpload().executeAsList().map { it.id })
    }

    @Test
    fun aLostAircraftWithoutARowIsNamedAsAnAircraftNotByItsId() = runTest {
        val rig = syncedWithTwo()
        rig.engine.sync()
        rig.mirror.purgeAircraft("a2")
        rig.queue("theirs", type = "squawk.create", aircraft = "a2") // still mirrored through its outbox row's aircraft
        rig.mirror.setKnownAircraft(setOf("a1", "a2"))
        rig.api.access = listOf("a1")
        val report = rig.engine.sync()
        assertEquals(listOf("an aircraft"), report.lostAccess)
        assertEquals("You no longer have access to this aircraft. These changes can't be uploaded.", refusal(rig, "theirs"))
    }

    @Test
    fun aTransferMovesTheAircraftBetweenPhones() = runTest {
        // The seller's phone: N4321J transferred away (not kept as a viewer).
        val seller = syncedWithTwo()
        seller.engine.sync()
        seller.queue("edit", type = "squawk.update", aircraft = "a2", target = RowRef("squawk", "s2"), base = "t")
        seller.api.access = listOf("a1")
        assertEquals(listOf("N4321J"), seller.engine.sync().lostAccess)
        assertEquals(0L, seller.mirror.count("log_entry"))
        assertEquals("refused", seller.status("edit"))

        // The buyer's phone: synced its own aircraft first, then receives N4321J with everything before the transfer.
        val buyer = Rig()
        buyer.api.access = listOf("b1")
        buyer.api.pages = mutableListOf({ PullPage(listOf(up("aircraft", aircraft("b1", "N55BY"), 900)), 900, hasMore = false) })
        buyer.engine.sync()
        buyer.api.access = listOf("b1", "a2")
        buyer.api.history["a2"] = mutableListOf(
            PullPage(listOf(up("aircraft", aircraft("a2", "N4321J"), 2), up("squawk", row("s2", "a2"), 4), up("log_entry", row("e2", "a2"), 5)), 5, hasMore = false),
        )
        assertEquals(1, buyer.engine.sync().gainedAccess)
        assertEquals(1L, buyer.mirror.count("log_entry"))
        assertEquals(1L, buyer.mirror.count("squawk"))
        assertEquals(900L, buyer.mirror.cursor())
    }

    @Test
    fun aDeletedAircraftLeavesEveryPhoneThatHadIt() = runTest {
        val rig = syncedWithTwo()
        rig.engine.sync()
        // Deleting N734DM writes D rows the phone can no longer see; only the access list tells it.
        rig.api.access = listOf("a2")
        rig.api.pages = mutableListOf({ PullPage(emptyList(), 60, hasMore = false) })
        assertEquals(listOf("N734DM"), rig.engine.sync().lostAccess)
        assertEquals(1L, rig.mirror.count("aircraft"))
        assertEquals(null, rig.mirror.raw("squawk", "s1"))
        assertEquals(null, rig.mirror.raw("component", "c1"))
        assertTrue(rig.mirror.raw("squawk", "s2") != null)
    }

    @Test
    fun anOfflineAccessCheckChangesNothing() = runTest {
        val rig = syncedWithTwo()
        rig.engine.sync()
        rig.queue("m", aircraft = "a2")
        rig.api.down = true
        rig.api.access = listOf("a1")
        assertTrue(rig.engine.sync().offline)
        assertEquals(2L, rig.mirror.count("aircraft"))
        assertEquals("pending", rig.status("m"))
    }

    @Test
    fun aCopyFromBeforeAccessTrackingPullsEachAircraftOnce() = runTest {
        val rig = Rig()
        // Synced by an older build: rows and a cursor, but no record of which aircraft it holds complete history for.
        rig.mirror.apply(PullPage(listOf(up("aircraft", aircraft("a1", "N734DM"), 400)), 400, hasMore = false))
        rig.api.access = listOf("a1", "a2")
        rig.engine.sync()
        assertEquals(listOf("a1" to 0L, "a2" to 0L), rig.api.aircraftPulls)
        assertEquals(setOf("a1", "a2"), rig.mirror.knownAircraft())
    }

    @Test
    fun aTransportWithoutAccessLeavesTheMirrorAlone() = runTest {
        val rig = syncedWithTwo()
        rig.api.access = null
        rig.engine.sync()
        assertEquals(2L, rig.mirror.count("aircraft"))
        assertEquals(null, rig.mirror.knownAircraft())
    }

    /**
     * NAT-03: Mark done made offline waits in the outbox, survives a failed sync, then goes up as one `mx.complete` with
     * the item's base when the phone is back online; the accepted row lands in the mirror, so Status moves after sync.
     */
    @Test
    fun anOfflineMarkDoneWaitsThenSyncsAndTheItemMoves() = runTest {
        val rig = Rig()
        val item = buildJsonObject {
            put("id", "mx1"); put("aircraft_id", "a1"); put("kind", "annual"); put("label", "Annual")
            put("last_done_date", "2025-11-20"); put("updated_at", "t0")
        }
        rig.mirror.apply(PullPage(listOf(SyncChange("maintenance_item", "mx1", SyncChange.Op.Upsert, 1, item)), 1, false))
        val built = buildMarkDone("m1", MarkDoneRequest("mx1", "Annual", "2026-11-18", 2166.0, "tach"), "2026-11-18")
        rig.clock += 1
        rig.engine.enqueue(Mutation("m1", MarkDone.TYPE, "a1", built.payload!!, base = "t0"), built.label!!, RowRef(MarkDone.TABLE, "mx1"), item)

        rig.api.down = true
        assertTrue(rig.engine.sync().offline)
        assertEquals("pending", rig.status("m1"), "an offline completion stays on the phone")
        assertEquals(1L, rig.engine.summary().waiting)
        assertTrue(rig.api.batches.isEmpty())

        rig.api.down = false
        rig.clock += 16 * 60_000L // past the longest backoff
        val accepted = buildJsonObject {
            put("id", "mx1"); put("aircraft_id", "a1"); put("kind", "annual"); put("label", "Annual")
            put("last_done_date", "2026-11-18"); put("last_done_hours", 2166.0); put("updated_at", "t1")
        }
        rig.api.answer = { m -> PushResult(m.id, PushResult.Status.Ok, accepted) }
        assertEquals(1, rig.engine.sync().ok)
        val sent = rig.api.batches.single().single()
        assertEquals("mx.complete", sent.type)
        assertEquals("t0", sent.base)
        assertEquals("m1", sent.payload["entryId"]!!.jsonPrimitive.content)
        assertEquals("m1", sent.payload["completionId"]!!.jsonPrimitive.content)
        assertEquals("true", sent.payload["recordCompletion"]!!.jsonPrimitive.content)
        assertNull(rig.status("m1"), "accepted: gone from the outbox")
        assertEquals(0L, rig.engine.summary().waiting)
        assertEquals("2026-11-18", rig.mirror.raw("maintenance_item", "mx1")!!["last_done_date"]!!.jsonPrimitive.content)
    }

    // ---------------------------------------------------------------------------------------
    // minAppVersion (05 §6.8, NAT-06)
    // ---------------------------------------------------------------------------------------

    private fun squawk(id: String, seq: Long) = SyncChange("squawk", id, SyncChange.Op.Upsert, seq, obj("id" to id, "aircraft_id" to "a1"))

    @Test
    fun aPullWithAHigherMinAppVersionBlocksPush() = runTest {
        val rig = Rig()
        rig.engine.appVersion = "2.0.0"
        rig.api.pages = mutableListOf({ PullPage(listOf(squawk("s1", 4)), 4, hasMore = false, minAppVersion = "2.1.0") })
        assertEquals(0, rig.engine.pull())
        assertEquals("2.1.0", rig.engine.updateRequired())
        assertEquals(0L, rig.mirror.cursor(), "the page this build is too old for is not applied")
        assertEquals(0L, rig.mirror.count("squawk"))

        rig.queue("m1")
        val report = rig.engine.push()
        assertEquals("2.1.0", report.updateRequired)
        assertTrue(rig.api.batches.isEmpty(), "nothing reaches the server")
        assertEquals("pending", rig.status("m1"), "writes stay queued until the update")
    }

    @Test
    fun aGatedSyncPullsOnceAndNeverPushes() = runTest {
        val rig = Rig()
        rig.engine.appVersion = "2.0.0"
        rig.api.access = listOf("a1")
        rig.api.pages = mutableListOf({ PullPage(emptyList(), 0, hasMore = false, minAppVersion = "3.0") })
        rig.engine.pull()
        rig.queue("m1")
        rig.api.pages = mutableListOf({ PullPage(emptyList(), 0, hasMore = false, minAppVersion = "3.0") })
        val report = rig.engine.sync()
        assertEquals("3.0", report.updateRequired)
        assertTrue(rig.api.batches.isEmpty())
        assertEquals("pending", rig.status("m1"))
    }

    @Test
    fun theGateLiftsWhenTheServerLowersItOrTheAppIsUpdated() = runTest {
        val rig = Rig()
        rig.engine.appVersion = "2.0.0"
        rig.api.pages = mutableListOf({ PullPage(emptyList(), 0, hasMore = false, minAppVersion = "2.0.1") })
        rig.engine.pull()
        rig.queue("m1")
        // The update arrives: the stored minimum no longer applies, and the next push goes.
        rig.engine.appVersion = "2.0.1"
        assertEquals(null, rig.engine.updateRequired())
        assertEquals(1, rig.engine.push().ok)

        rig.engine.appVersion = "2.0.0"
        assertEquals("2.0.1", rig.engine.updateRequired())
        // The server drops the minimum: the gated sync's probe pull clears it, then push and pull run as usual.
        rig.queue("m2")
        rig.api.pages = mutableListOf(
            { PullPage(listOf(squawk("s1", 3)), 3, hasMore = false, minAppVersion = null) },
            { PullPage(emptyList(), 3, hasMore = false) },
        )
        val report = rig.engine.sync()
        assertEquals(null, report.updateRequired)
        assertEquals(1, report.ok)
        assertEquals(1L, rig.mirror.count("squawk"))
    }

    @Test
    fun anEqualOrMissingMinimumNeverGates() = runTest {
        val rig = Rig()
        rig.engine.appVersion = "2.0.0"
        rig.api.pages = mutableListOf({ PullPage(listOf(squawk("s1", 2)), 2, hasMore = false, minAppVersion = "2.0.0") })
        assertEquals(1, rig.engine.pull())
        rig.queue("m1")
        assertEquals(1, rig.engine.push().ok)
        val unversioned = Rig()
        unversioned.api.pages = mutableListOf({ PullPage(emptyList(), 0, hasMore = false, minAppVersion = "9.0.0") })
        unversioned.engine.pull()
        assertEquals(null, unversioned.engine.updateRequired(), "a build that doesn't say its version is never fenced")
    }

    @Test
    fun rebuildPullsFromZeroAndKeepsTheOutbox() = runTest {
        val rig = Rig()
        rig.mirror.apply(PullPage(listOf(squawk("old", 5)), 5, false))
        rig.queue("m1")
        rig.api.pages = mutableListOf({ PullPage(listOf(squawk("new", 90)), 90, false) })
        assertEquals(1, rig.engine.rebuild())
        assertEquals(listOf(0L), rig.api.cursors)
        assertEquals(1L, rig.mirror.count("squawk"))
        assertEquals(90L, rig.mirror.cursor())
        assertEquals("pending", rig.status("m1"), "changes on this phone are kept")
    }

    @Test
    fun aGatedRebuildLeavesTheMirrorIntact() = runTest {
        val rig = Rig()
        rig.engine.appVersion = "2.0.0"
        rig.mirror.apply(PullPage(listOf(squawk("old", 5)), 5, false))
        rig.mirror.setMinAppVersion("2.1.0")
        rig.api.pages = mutableListOf({ PullPage(listOf(squawk("new", 90)), 90, false) })
        assertEquals(0, rig.engine.rebuild())
        assertTrue(rig.api.cursors.isEmpty(), "a gated build doesn't ask the server for a rebuild")
        assertEquals(1L, rig.mirror.count("squawk"), "Keep working offline keeps every record")
        assertEquals(5L, rig.mirror.cursor())
        assertEquals("2.1.0", rig.engine.updateRequired(), "the gate holds")
    }

    @Test
    fun aRebuildTheFirstPageGatesKeepsTheMirror() = runTest {
        val rig = Rig()
        rig.engine.appVersion = "2.0.0"
        rig.mirror.apply(PullPage(listOf(squawk("old", 5)), 5, false))
        rig.api.pages = mutableListOf({ PullPage(listOf(squawk("new", 90)), 90, false, minAppVersion = "2.1.0") })
        assertEquals(0, rig.engine.rebuild())
        assertEquals(1L, rig.mirror.count("squawk"))
        assertEquals(5L, rig.mirror.cursor())
        assertEquals("2.1.0", rig.engine.updateRequired())
    }

    @Test
    fun aRebuildWithoutSignalLeavesTheMirror() = runTest {
        val rig = Rig()
        rig.mirror.apply(PullPage(listOf(squawk("old", 5)), 5, false))
        rig.api.pages = mutableListOf<() -> PullPage>({ throw IllegalStateException("offline") })
        assertFailsWith<IllegalStateException> { rig.engine.rebuild() }
        assertEquals(1L, rig.mirror.count("squawk"))
        assertEquals(5L, rig.mirror.cursor())
    }

    @Test
    fun anExpiredCursorKeepsOfflineRecordsWhenTheReplacementPullCannotBeUsed() = runTest {
        for (gated in listOf(true, false)) {
            val rig = Rig()
            rig.engine.appVersion = "2.0.0"
            rig.mirror.apply(PullPage(listOf(squawk("old", 5)), 5, false))
            rig.queue("m1")
            rig.api.pages = mutableListOf(
                { throw SyncHttpException(410, """{"code":"resync_required"}""") },
                { if (gated) PullPage(listOf(squawk("new", 90)), 90, false, minAppVersion = "3.0") else throw IllegalStateException("offline") },
            )
            if (gated) assertEquals(0, rig.engine.pull())
            else assertFailsWith<IllegalStateException> { rig.engine.pull() }
            assertEquals(1L, rig.mirror.count("squawk"), "Keep working offline preserves the previous copy")
            assertEquals(5L, rig.mirror.cursor())
            assertEquals("pending", rig.status("m1"))
            if (gated) assertEquals("3.0", rig.engine.updateRequired())
        }
    }

    @Test
    fun aReviewBatchQueuedInOneMillisecondIsSentInTheOrderItWasBuilt() = runTest {
        // Android's queueBookWrites queues a page's entries and then its page.review back to back, so they share
        // created_at; the outbox breaks the tie on id. Random ids sent page.review first about three times in four.
        repeat(40) {
            val rig = Rig()
            val entries = (1..3).map { EntryRow(id = "e$it", logbookId = "L1", trust = "ai_read", updatedAt = "t0") }
            val batch = entries.map { BookWrites.confirm("a1", it) } + BookWrites.reviewPage("a1", "p1", "confirmed", "t0")
            val undo = entries.map { BookWrites.confirm("a1", it, confirmed = false, base = "t1") } +
                BookWrites.reviewPage("a1", "p1", "unreviewed", "t1")
            for (m in batch + undo) {
                val target = if (m.type == "page.review") RowRef("page", "p1") else RowRef("log_entry", m.payload["entryId"]!!.jsonPrimitive.content)
                rig.engine.enqueue(m, m.type, target)
            }
            rig.engine.push()
            assertEquals((batch + undo).map { it.id }, rig.api.batches.flatten().map { it.id })
        }
    }
}
