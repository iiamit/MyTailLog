package com.mytaillog.core.sync

import com.mytaillog.core.api.SyncApi
import com.mytaillog.core.db.MirrorStore
import com.mytaillog.core.db.mirror.MirrorDatabase
import com.mytaillog.core.db.outbox.OutboxDatabase
import com.mytaillog.core.domain.AccessSnapshot
import com.mytaillog.core.domain.Mutation
import com.mytaillog.core.domain.PullPage
import com.mytaillog.core.domain.PushResult
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The Capacitor import's shared rules (05 §29.3, NAT-05): what each old row becomes, its order, and when the old files may go. */
class LegacyImportTest {
    private class Api : SyncApi {
        val pushed = mutableListOf<Mutation>()
        var answer: (Mutation) -> PushResult = { PushResult(it.id, PushResult.Status.Ok, row = null) }
        override suspend fun pull(cursor: Long, limit: Int) = PullPage(emptyList(), cursor, hasMore = false)
        override suspend fun push(mutations: List<Mutation>): List<PushResult> { pushed += mutations; return mutations.map(answer) }
        override suspend fun resolveConflict(mutationId: String, resolution: String) {}
        override suspend fun access(): AccessSnapshot? = null
        override suspend fun pullAircraft(aircraftId: String, cursor: Long, limit: Int) = PullPage(emptyList(), cursor, hasMore = false)
    }

    private class Rig {
        val api = Api()
        var clock = 1_900_000_000_000L
        val mirror = MirrorStore(inMemoryDriver(MirrorDatabase.Schema))
        val outbox = OutboxDatabase(inMemoryDriver(OutboxDatabase.Schema))
        val engine = SyncEngine(api, mirror, outbox, { clock })
        val importer = LegacyImporter(engine, outbox, mirror) { clock }
        val q = outbox.outboxQueries
    }

    private fun action(id: String, type: String, payload: String, createdAt: String = "2026-10-02T15:04:05.000Z", base: String? = null, status: String = "pending", label: String = "Label $id") =
        LegacyAction(id, "a1", type, label, payload, createdAt, base, status)

    @Test
    fun theFourLegacyTypesTranslateAsTheServerDoes() {
        val reading = LegacyImport.mapAction(action("r1", "reading", """{"date":"2026-10-02","tach":4141.6}"""))
        assertIs<LegacyMapped.Queue>(reading)
        assertEquals("reading.create", reading.mutation.type)
        assertEquals("""{"id":"r1","date":"2026-10-02","tach":4141.6}""", reading.mutation.payload.toString(), "absent keys stay absent")

        val oil = assertIs<LegacyMapped.Queue>(LegacyImport.mapAction(action("o1", "oil", """{"date":"2026-10-02","quarts":1,"notes":"20W-50"}""")))
        assertEquals("oil.create", oil.mutation.type)
        assertEquals("""{"id":"o1","date":"2026-10-02","quarts":1,"notes":"20W-50"}""", oil.mutation.payload.toString())

        val squawk = assertIs<LegacyMapped.Queue>(LegacyImport.mapAction(action("s1", "squawk", """{"description":"Nav light out","severity":"watch","reported_at":"2026-10-01","reporter_name":"Sam"}""")))
        assertEquals("squawk.create", squawk.mutation.type)
        assertEquals("""{"id":"s1","description":"Nav light out","severity":"watch","reportedAt":"2026-10-01","reporterName":"Sam"}""", squawk.mutation.payload.toString())

        val done = assertIs<LegacyMapped.Queue>(LegacyImport.mapAction(action("m1", "mx_complete", """{"item_id":"i1","date":"2026-10-04","signature_name":"Sam","work_performed":"Annual"}""", base = "t0")))
        assertEquals("mx.complete", done.mutation.type)
        assertEquals("""{"itemId":"i1","date":"2026-10-04","signature":"Sam","entryId":"m1","workPerformed":"Annual"}""", done.mutation.payload.toString())
        assertEquals("t0", done.mutation.base)
    }

    @Test
    fun contractRowsKeepTheirIdTypePayloadAndBase() {
        val m = assertIs<LegacyMapped.Queue>(LegacyImport.mapAction(action("u1", "squawk.resolve", """{"id":"s9","resolution":"Fixed"}""", base = "2026-10-01T12:00:00Z", status = "conflict")))
        assertEquals(Mutation("u1", "squawk.resolve", "a1", Json.parseToJsonElement("""{"id":"s9","resolution":"Fixed"}""").jsonObject, "2026-10-01T12:00:00Z"), m.mutation)
        assertEquals("Label u1", m.label)
        assertEquals(LegacyImport.epochMillis("2026-10-02T15:04:05.000Z"), m.createdAt)
    }

    @Test
    fun whatCantBeSentIsRefusedWithItsReasonNeverDropped() {
        assertEquals(LegacyImport.UNKNOWN, assertIs<LegacyMapped.Refuse>(LegacyImport.mapAction(action("x", "widget.frobnicate", "{}"))).reason)
        assertEquals(LegacyImport.ONLINE_ONLY, assertIs<LegacyMapped.Refuse>(LegacyImport.mapAction(action("x", "page.extract", """{"pageId":"p"}"""))).reason)
        assertEquals(LegacyImport.UNREADABLE, assertIs<LegacyMapped.Refuse>(LegacyImport.mapAction(action("x", "reading.create", "not json"))).reason)
        assertEquals(LegacyImport.NO_BASE, assertIs<LegacyMapped.Refuse>(LegacyImport.mapAction(action("x", "squawk.update", """{"id":"s1"}"""))).reason)
        // An old mark-done without a base and with no item on this phone can't be placed.
        assertEquals(LegacyImport.NO_BASE, assertIs<LegacyMapped.Refuse>(LegacyImport.mapAction(action("x", "mx_complete", """{"item_id":"i1"}"""))).reason)
    }

    @Test
    fun anOldMarkDoneTakesTheItemAsThisPhoneLastPulledIt() {
        val row = buildJsonObject { put("id", "i1"); put("aircraft_id", "a1"); put("updated_at", "2026-09-30T00:00:00Z") }
        val m = assertIs<LegacyMapped.Queue>(LegacyImport.mapAction(action("m1", "mx_complete", """{"item_id":"i1"}""")) { table, id -> if (table == "maintenance_item" && id == "i1") row else null })
        assertEquals("2026-09-30T00:00:00Z", m.mutation.base)
        assertEquals(row, m.baseRow)
    }

    @Test
    fun importQueuesInOriginalOrderBeforeLaterWorkAndOnlyOnce() = runTest {
        val rig = Rig()
        // Made in the new app before the owner chose to upload the old changes.
        rig.engine.enqueue(Mutation("new1", "reading.create", "a1", buildJsonObject { put("id", "new1"); put("tach", 4200) }), "Tach 4200")
        val old = listOf(
            action("b", "reading.create", """{"id":"b","tach":4142}""", createdAt = "2026-10-02T15:05:00.000Z"),
            action("a", "reading", """{"tach":4141}""", createdAt = "2026-10-02T15:04:00.000Z"),
            action("c", "oil", """{"quarts":1}""", createdAt = "2026-10-02T15:04:00.000Z"),
            action("z", "widget.frobnicate", "{}"),
        ).sortedWith(compareBy({ it.createdAt }, { it.id })) // as LegacyCapacitor.actionsSql orders them
        val first = rig.importer.importActions(old)
        assertEquals(listOf("a", "c", "b"), first.queued)
        assertEquals(listOf("z"), first.refused)
        assertEquals(listOf("a", "c", "z", "b", "new1"), rig.q.all().executeAsList().map { it.id }, "old changes first, in their order, ties kept apart")
        assertEquals(SyncEngine.REFUSED, rig.q.byId("z").executeAsOne().status)
        assertEquals(LegacyImport.UNKNOWN, rig.q.byId("z").executeAsOne().error)

        val again = rig.importer.importActions(old)
        assertEquals(emptyList(), again.queued + again.refused)
        assertEquals(4, again.alreadyHere.size)
        assertEquals(5, rig.q.all().executeAsList().size)

        rig.engine.push()
        assertEquals(listOf("a", "c", "b", "new1"), rig.api.pushed.map { it.id }, "the refused change is never sent")
    }

    @Test
    fun theOldFilesMayGoOnlyWhenEveryImportedChangeAndFileIsAcceptedOrDiscarded() = runTest {
        val rig = Rig()
        val imported = rig.importer.importActions(listOf(action("a", "reading", """{"tach":1}"""), action("z", "widget.frobnicate", "{}")))
        rig.q.addFile("job1", "page", "a1", "p1.jpg", 10, null, "{}", 0)
        val manifest = LegacyManifest("u1", imported.ids + listOf("batch1", "p1"), listOf("job1"), 0)
        assertEquals(manifest, LegacyManifest.fromJson(manifest.toJson()))
        assertEquals(3, rig.importer.pending(manifest))

        rig.engine.push()
        assertEquals(2, rig.importer.pending(manifest), "accepted: gone from the outbox")
        rig.q.removeFile("job1")
        assertEquals(1, rig.importer.pending(manifest), "the refused change waits for the owner")
        rig.q.remove("z") // Discard in M-SYS-01
        assertTrue(rig.importer.settled(manifest))
    }

    @Test
    fun aConflictAndARefusalOfAnImportedChangeKeepItOnThePhone() = runTest {
        val rig = Rig()
        rig.api.answer = { if (it.id == "c") PushResult(it.id, PushResult.Status.Conflict, buildJsonObject { put("id", "s9"); put("updated_at", "t2") }) else PushResult(it.id, PushResult.Status.Error, error = "No edit access.") }
        val imported = rig.importer.importActions(listOf(
            action("c", "squawk.resolve", """{"id":"s9"}""", base = "t1", status = "conflict"),
            action("f", "reading", """{"tach":1}""", status = "failed"),
        ))
        assertEquals(listOf("c", "f"), imported.queued, "conflict and failed rows go back in as pending")
        rig.engine.push()
        assertEquals(SyncEngine.CONFLICT, rig.q.byId("c").executeAsOne().status)
        assertEquals(SyncEngine.REFUSED, rig.q.byId("f").executeAsOne().status)
        assertEquals(2, rig.importer.pending(LegacyManifest("u1", imported.ids, emptyList(), 0)))
    }

    @Test
    fun pagesBecomeOneScanPerLogbookAndTheNoticeCountsEverything() {
        val caps = listOf(
            LegacyCapture("p1", "a1", "b1", 12, "t1", true), LegacyCapture("p2", "a1", "b2", null, "t2", false), LegacyCapture("p3", "a1", "b1", 13, "t3", true),
        )
        val batches = LegacyImport.batches(caps)
        assertEquals(listOf(listOf("p1", "p3"), listOf("p2")), batches.map { it.pages.map(LegacyCapture::id) })
        assertEquals(false, batches[1].handwritten)
        // A retry after an import that stopped partway gets the same scans, so pages already moved keep a batch that is created.
        assertEquals(batches.map { it.batchId }, LegacyImport.batches(caps).map { it.batchId })
        assertNotEquals(batches[0].batchId, batches[1].batchId)
        val uuid = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
        batches.forEach { assertTrue(uuid.matches(it.batchId), it.batchId) }
        assertNotEquals(batches[0].batchId, LegacyImport.batches(caps.drop(1)).first { it.logbookId == "b1" }.batchId, "a different first page is a different scan")

        val found = LegacyFound(listOf(action("a", "reading", "{}"), action("b", "oil", "{}"), action("c", "oil", "{}")), caps.take(2), emptyList())
        assertEquals("3 changes and 2 pages from the previous version are on this phone.", found.notice())
        assertEquals("Welcome to the new MyTailLog. 3 changes and 2 pages from the previous version are still on this phone and will upload.", found.welcome())
        assertEquals("1 document from the previous version is on this phone.", LegacyFound(emptyList(), emptyList(), listOf(doc())).notice())
        assertEquals("1 change, 1 page and 1 document", LegacyImport.amounts(1, 1, 1))
    }

    @Test
    fun rowsAndDocumentMetadataParseFromThePlatformsColumnMaps() {
        val a = LegacyAction.fromRow(mapOf("id" to "a", "aircraft_id" to "a1", "type" to "oil", "label" to "Oil", "payload" to "{}", "created_at" to "t", "base" to null, "status" to null))
        assertEquals("pending", a?.status)
        assertNull(LegacyAction.fromRow(mapOf("id" to "a")), "a row without its aircraft is left out")
        val c = LegacyCapture.fromRow(mapOf("id" to "p", "aircraft_id" to "a1", "logbook_id" to "b1", "page_sequence" to "7", "captured_at" to null, "is_handwritten" to "0"))
        assertEquals(LegacyCapture("p", "a1", "b1", 7, null, false), c)
        val d = LegacyDocument.fromMetaJson("""{"id":"d1","aircraftId":"a1","type":"registration","title":"Reg","fileName":"reg.pdf","mimeType":"application/pdf","bytes":4,"logEntryId":null,"documentDate":null,"queuedAt":"2026-10-06T09:00:00.000Z"}""")
        assertEquals(doc(), d)
        assertNull(LegacyDocument.fromMetaJson("{half"))
    }

    @Test
    fun aHeldDocumentWhoseMetadataCantBeReadIsStillCounted() {
        val meta = """{"id":"d1","aircraftId":"a1","type":"registration","title":"Reg","fileName":"reg.pdf","mimeType":"application/pdf","queuedAt":"2026-10-06T09:00:00.000Z"}"""
        val found = LegacyFound.of(emptyList(), emptyList(), listOf(meta, "{half"), listOf("d1", "d2"))
        assertFalse(found.isEmpty, "a body with unreadable metadata is not 'nothing to keep'")
        assertEquals(2, found.documentCount)
        assertEquals("2 documents from the previous version are on this phone.", found.notice())
        assertEquals("Welcome to the new MyTailLog. 1 document from the previous version is still on this phone and will upload.", found.welcome())
        assertEquals("1 document from the previous version couldn't be read and won't upload. Add it again.", found.unreadableLine())

        val onlyBroken = LegacyFound.of(emptyList(), emptyList(), listOf("{half"), listOf("d9"))
        assertFalse(onlyBroken.isEmpty)
        assertEquals("1 document from the previous version is on this phone.", onlyBroken.notice())
        assertTrue(LegacyFound.of(emptyList(), emptyList(), emptyList(), emptyList()).isEmpty)
        assertNull(LegacyFound.of(emptyList(), emptyList(), listOf(meta), listOf("d1")).unreadableLine())
    }

    private fun doc() = LegacyDocument("d1", "a1", "registration", "Reg", "reg.pdf", "application/pdf", "2026-10-06T09:00:00.000Z", null, null)
}
