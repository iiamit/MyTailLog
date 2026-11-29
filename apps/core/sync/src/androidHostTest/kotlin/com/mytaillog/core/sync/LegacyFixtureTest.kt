package com.mytaillog.core.sync

import app.cash.sqldelight.db.QueryResult
import app.cash.sqldelight.db.SqlDriver
import app.cash.sqldelight.driver.jdbc.sqlite.JdbcSqliteDriver
import com.mytaillog.core.api.SyncApi
import com.mytaillog.core.db.MirrorStore
import com.mytaillog.core.db.mirror.MirrorDatabase
import com.mytaillog.core.db.outbox.OutboxDatabase
import com.mytaillog.core.domain.Mutation
import com.mytaillog.core.domain.PullPage
import com.mytaillog.core.domain.PushResult
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.File
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * The importer against the synthetic Capacitor database in packages/shared/fixtures/capacitor (05 §29.3, NAT-05):
 * the core's SQL reads it, the counts are right, and the old changes land in a real outbox.db.
 */
class LegacyFixtureTest {
    private val fixtures = File(SYNC_FIXTURES_DIR, "capacitor")

    /** The fixture copied out, so a test never touches the committed file. */
    private fun open(name: String): SqlDriver {
        val copy = Files.createTempFile("legacy", ".db").toFile().apply { deleteOnExit() }
        File(fixtures, name).copyTo(copy, overwrite = true)
        return JdbcSqliteDriver("jdbc:sqlite:${copy.path}")
    }

    private fun SqlDriver.rows(sql: String, columns: List<String>): List<Map<String, String?>> =
        executeQuery(null, sql, { c ->
            val out = mutableListOf<Map<String, String?>>()
            while (c.next().value) out += columns.mapIndexed { i, name -> name to c.getString(i) }.toMap()
            QueryResult.Value(out)
        }, 0).value

    private fun SqlDriver.found(): LegacyFound {
        val tables = rows(LegacyCapacitor.TABLES_SQL, listOf("name")).mapNotNull { it["name"] }.toSet()
        val columns = rows(LegacyCapacitor.ACTION_COLUMNS_SQL, listOf("cid", "name")).mapNotNull { it["name"] }
        val actions = if ("action_queue" in tables) rows(LegacyCapacitor.actionsSql(columns), listOf("id", "aircraft_id", "type", "label", "payload", "created_at", "base", "status")) else emptyList()
        val captures = if ("capture_queue" in tables) rows(LegacyCapacitor.CAPTURES_SQL, listOf("id", "aircraft_id", "logbook_id", "page_sequence", "captured_at", "is_handwritten")) else emptyList()
        val docs = File(fixtures, LegacyCapacitor.UPLOADS_DIR).listFiles { f -> f.name.endsWith(LegacyCapacitor.UPLOAD_META) }.orEmpty().map { it.readText() }
        return LegacyFound.of(actions, captures, docs)
    }

    private class OkApi : SyncApi {
        val pushed = mutableListOf<Mutation>()
        override suspend fun pull(cursor: Long, limit: Int) = PullPage(emptyList(), cursor, hasMore = false)
        override suspend fun push(mutations: List<Mutation>): List<PushResult> { pushed += mutations; return mutations.map { PushResult(it.id, PushResult.Status.Ok) } }
        override suspend fun resolveConflict(mutationId: String, resolution: String) {}
    }

    @Test
    fun detectsAndCountsWhatThePreviousVersionLeft() {
        val found = open(LegacyCapacitor.DB_FILE).found()
        assertEquals(6, found.changes)
        assertEquals(3, found.pages)
        assertEquals(1, found.documentCount)
        assertEquals("6 changes, 3 pages and 1 document from the previous version are on this phone.", found.notice())
        assertEquals(listOf("pending", "pending", "conflict", "failed", "pending", "pending"), found.actions.map { it.status })
        assertEquals(2, LegacyImport.batches(found.captures) { "b" }.size, "two logbooks: two scans")
        assertEquals("registration.pdf", found.documents.single().fileName)
    }

    @Test
    fun aQueueFromBeforeTheV2UpgradeReadsAsPendingWithNoBase() {
        val found = open("mytaillogSQLite-v1.db").found()
        assertEquals(2, found.changes)
        assertTrue(found.actions.all { it.status == "pending" && it.base == null })
    }

    @Test
    fun importsTheOldChangesIntoTheOutboxAndSendsThem() = kotlinx.coroutines.test.runTest {
        val found = open(LegacyCapacitor.DB_FILE).found()
        val api = OkApi()
        val mirror = MirrorStore(inMemoryDriver(MirrorDatabase.Schema))
        // The annual the old mark-done was made on, as this phone pulled it.
        mirror.upsertRow("maintenance_item", buildJsonObject { put("id", "00000000-0000-4000-8000-0000000000c1"); put("aircraft_id", "00000000-0000-4000-8000-0000000000a2"); put("updated_at", "2026-09-30T00:00:00Z") })
        val outbox = OutboxDatabase(inMemoryDriver(OutboxDatabase.Schema))
        val engine = SyncEngine(api, mirror, outbox, { 1_900_000_000_000L })
        val importer = LegacyImporter(engine, outbox, mirror) { 1_900_000_000_000L }

        val result = importer.importActions(found.actions)
        assertEquals(4, result.queued.size)
        assertEquals(2, result.refused.size, "an unknown type and an online-only one wait for the owner")
        val rows = outbox.outboxQueries.all().executeAsList()
        assertEquals(found.actions.map { it.id }, rows.map { it.id }, "same ids, same order")
        assertEquals(listOf("reading.create", "oil.create", "squawk.resolve", "mx.complete", "widget.frobnicate", "page.extract"), rows.map { it.type })
        assertEquals("2026-10-01T12:00:00.000Z", rows[2].base)
        assertEquals("2026-09-30T00:00:00Z", rows[3].base)
        assertEquals(engine.summary(), SyncSummary(waiting = 4, conflicts = 0, refused = 2))

        val manifest = LegacyManifest("u1", result.ids, emptyList(), 0)
        engine.sync()
        assertEquals(2, api.pushed.map { it.aircraftId }.distinct().size)
        assertEquals(4, api.pushed.size)
        assertEquals(2, importer.pending(manifest), "the old files stay until the refused two are discarded")
        result.refused.forEach(outbox.outboxQueries::remove)
        assertTrue(importer.settled(manifest))
    }
}
