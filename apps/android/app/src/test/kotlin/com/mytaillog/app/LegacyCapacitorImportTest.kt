package com.mytaillog.app

import app.cash.sqldelight.driver.jdbc.sqlite.JdbcSqliteDriver
import com.mytaillog.core.api.SyncApi
import com.mytaillog.core.db.mirror.MirrorDatabase
import com.mytaillog.core.db.outbox.OutboxDatabase
import com.mytaillog.core.domain.Mutation
import com.mytaillog.core.domain.PullPage
import com.mytaillog.core.domain.PushResult
import com.mytaillog.core.domain.SyncChange
import com.mytaillog.core.sync.LegacyCapacitor
import com.mytaillog.core.sync.SyncEngine
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.File
import java.util.Properties

/**
 * First launch over the Capacitor app (05 §29.3, NAT-05) with the synthetic fixture in packages/shared/fixtures/capacitor:
 * Android's SQLite finds the old database, the notice counts it and keeps the files, the import lands in the outbox and
 * the file jobs, and the old files go only after everything imported is accepted or discarded.
 */
@RunWith(RobolectricTestRunner::class)
class LegacyCapacitorImportTest {
    @get:Rule val tmp = TemporaryFolder()

    private val received = mutableListOf<Mutation>()
    private val documents = mutableListOf<JsonObject>()
    private val stored = mutableListOf<String>()

    private val server = object : SyncApi {
        override suspend fun pull(cursor: Long, limit: Int) = PullPage(emptyList(), cursor, false)
        override suspend fun push(mutations: List<Mutation>): List<PushResult> {
            received += mutations
            return mutations.map { PushResult(it.id, PushResult.Status.Ok) }
        }
        override suspend fun resolveConflict(mutationId: String, resolution: String) {}
    }
    private val storage = object : PageUploads {
        override suspend fun target(aircraftId: String, kind: String, pageId: String, logbookId: String, bytes: Long) =
            UploadTarget("https://storage/$pageId/$kind", emptyMap(), "$aircraftId/$logbookId/$pageId.jpg")
        override suspend fun put(target: UploadTarget, bytes: ByteArray) { stored += target.url }
    }
    private val records = object : RecordUploads {
        override suspend fun squawkPhoto(aircraftId: String, squawkId: String, photoId: String, jpeg: ByteArray) {}
        override suspend fun inbox(aircraftId: String, meta: JsonObject, bytes: ByteArray) = JsonObject(emptyMap())
        override suspend fun document(aircraftId: String, meta: JsonObject, bytes: ByteArray): JsonObject {
            documents += meta
            return buildJsonObject { put("id", "doc-on-server"); put("aircraft_id", aircraftId) }
        }
    }

    /** packages/shared/fixtures/capacitor, found from the test's working directory. */
    private val fixtures: File = generateSequence(File(System.getProperty("user.dir")).absoluteFile) { it.parentFile }
        .map { File(it, "packages/shared/fixtures/capacitor") }.first { it.isDirectory }

    /** The old app's container: `databases/mytaillogSQLite.db` and `files/uploads/`, copied from the fixture. */
    private fun oldApp(): LegacyCapacitorFiles {
        val db = File(tmp.root, "databases/${LegacyCapacitor.DB_FILE}")
        File(fixtures, LegacyCapacitor.DB_FILE).copyTo(db)
        val uploads = File(tmp.root, "files/${LegacyCapacitor.UPLOADS_DIR}")
        File(fixtures, LegacyCapacitor.UPLOADS_DIR).copyRecursively(uploads)
        return LegacyCapacitorFiles(db, uploads, File(tmp.root, "files/${LegacyCapacitorFiles.MANIFEST}"))
    }

    private fun store(pulled: Boolean = true): OfflineStore {
        Class.forName("org.sqlite.JDBC")
        val dir = File(tmp.root, "files/u1").apply { mkdirs() }
        val mirror = JdbcSqliteDriver("jdbc:sqlite:${File(dir, "mirror.db").path}", Properties(), MirrorDatabase.Schema)
        val outbox = JdbcSqliteDriver("jdbc:sqlite:${File(dir, "outbox.db").path}", Properties(), OutboxDatabase.Schema)
        return OfflineStore("u1", dir, mirror, outbox, server, storage, records) { 1_900_000_000_000L }.also {
            if (pulled) it.mirror.apply(PullPage(listOf(SyncChange("maintenance_item", ITEM, SyncChange.Op.Upsert, 10,
                buildJsonObject { put("id", ITEM); put("aircraft_id", A2); put("updated_at", "2026-09-30T00:00:00Z") })), 10, false))
        }
    }

    @Test
    fun firstLaunchFindsTheOldDatabaseShowsTheNoticeAndKeepsTheFiles() {
        val old = oldApp()
        val store = store(pulled = false)
        val flow = LegacyImportFlow(store, old).also { store.legacy = it }
        flow.check()
        assertEquals("6 changes, 3 pages and 1 document from the previous version are on this phone.", store.sync.value.legacyNotice)
        assertTrue(old.dbFile.exists())
        assertTrue(File(old.uploadsDir, "$DOC.b64").exists())
        assertTrue(store.queued().isEmpty())
        assertFalse("waits for the first pull", flow.canImport)
    }

    @Test
    fun importLandsInTheOutboxAndTheOldFilesGoOnlyAfterEverythingIsAcceptedOrDiscarded() = runTest {
        val old = oldApp()
        val store = store()
        val flow = LegacyImportFlow(store, old).also { store.legacy = it }
        flow.check()
        assertTrue(flow.canImport)

        val welcome = flow.import()
        assertEquals("Welcome to the new MyTailLog. 6 changes, 3 pages and 1 document from the previous version are still on this phone and will upload.", welcome)
        assertNull(store.sync.value.legacyNotice)
        val queued = store.queued()
        assertEquals(4, queued.count { it.status == SyncEngine.PENDING && it.type != "batch.create" })
        assertEquals(2, queued.count { it.status == SyncEngine.REFUSED })
        assertEquals(2, queued.count { it.type == "batch.create" })
        assertEquals("pages keep the old app's ids", setOf(PAGE1, PAGE2, PAGE3), store.pageJobs().map { it.pageId }.toSet())
        assertEquals(DOC, store.recordFiles().single().id)
        assertTrue("kept until accepted", old.dbFile.exists())
        assertNull("never imported twice", flow.import())

        store.syncNow()
        assertEquals(setOf("reading.create", "oil.create", "squawk.resolve", "mx.complete", "batch.create", "page.register"), received.map { it.type }.toSet())
        assertEquals(3, received.count { it.type == "page.register" })
        assertEquals("registration.pdf", documents.single()["fileName"].toString().trim('"'))
        assertTrue("two refused changes still wait for the owner", old.dbFile.exists())

        store.queued().filter { it.status == SyncEngine.REFUSED }.forEach { store.discard(it.id) }
        store.syncNow()
        assertFalse(old.dbFile.exists())
        assertFalse(old.uploadsDir.exists())
        assertFalse(old.manifestFile.exists())
        assertTrue(store.activity().any { it.text.startsWith("Imported from the previous version: 6 changes, 3 pages and 1 document") })
    }

    @Test
    fun deleteThemRemovesTheOldFilesAndQueuesNothing() {
        val old = oldApp()
        val store = store()
        val flow = LegacyImportFlow(store, old).also { store.legacy = it }
        flow.check()
        flow.discard()
        assertFalse(old.dbFile.exists())
        assertFalse(old.uploadsDir.exists())
        assertTrue(store.queued().isEmpty())
        assertNull(store.sync.value.legacyNotice)
    }

    @Test
    fun anotherUsersImportIsLeftAloneAndNotOfferedAgain() {
        val old = oldApp()
        old.saveManifest(com.mytaillog.core.sync.LegacyManifest("someone-else", listOf("x"), emptyList(), 0))
        val store = store()
        LegacyImportFlow(store, old).also { store.legacy = it }.check()
        assertNull(store.sync.value.legacyNotice)
        assertTrue(old.dbFile.exists())
    }

    private companion object {
        const val A2 = "00000000-0000-4000-8000-0000000000a2"
        const val ITEM = "00000000-0000-4000-8000-0000000000c1"
        const val DOC = "00000000-0000-4000-8000-0000000000f1"
        const val PAGE1 = "00000000-0000-4000-8000-0000000000e1"
        const val PAGE2 = "00000000-0000-4000-8000-0000000000e2"
        const val PAGE3 = "00000000-0000-4000-8000-0000000000e3"
    }
}
