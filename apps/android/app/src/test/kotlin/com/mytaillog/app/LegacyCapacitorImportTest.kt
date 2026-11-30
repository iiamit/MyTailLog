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
import com.mytaillog.core.sync.LegacyImport
import com.mytaillog.core.sync.LegacyOwner
import com.mytaillog.core.sync.LegacySession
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
import org.robolectric.RuntimeEnvironment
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
            it.refresh()
        }
    }

    /** The old app's stored Supabase session, as supabase-js wrote it (05 §29.3 step 2). */
    private fun session(userId: String) = """{"access_token":"x.y.z","refresh_token":"r","user":{"id":"$userId"}}"""

    /** The import flow with the old app's session belonging to [oldUser] (null: no session could be read). */
    private fun flow(store: OfflineStore, old: LegacyCapacitorFiles, oldUser: String? = "u1") =
        LegacyImportFlow(store, old, sessions = { listOfNotNull(oldUser?.let(::session)) })

    @Test
    fun anotherAccountsUnsentWorkIsNeverUploadedUnderThisOne() = runTest {
        val old = oldApp()
        val store = store()
        val flow = flow(store, old, oldUser = "dana").also { store.legacy = it }
        flow.check()
        assertEquals(LegacyOwner.Other, flow.owner)
        // Still shown (the owner decides), but never offered for upload.
        assertEquals("6 changes, 3 pages and 1 document from the previous version are on this phone.", store.sync.value.legacyNotice)
        assertFalse(flow.canImport(store.sync.value))
        assertNull(flow.import())
        assertTrue(store.queued().isEmpty())
        assertTrue(store.pageJobs().isEmpty())
        assertFalse(old.manifestFile.exists())
        store.syncNow()
        assertTrue("nothing reached the server", received.isEmpty() && stored.isEmpty() && documents.isEmpty())
        // "Keep them for now": the notice goes, the files stay.
        flow.keepForNow()
        assertNull(store.sync.value.legacyNotice)
        assertTrue(old.dbFile.exists())
        assertTrue(File(old.uploadsDir, "$DOC.b64").exists())
    }

    @Test
    fun withoutAReadableOldSessionNothingIsUploaded() {
        val old = oldApp()
        val store = store()
        val flow = flow(store, old, oldUser = null).also { store.legacy = it }
        flow.check()
        assertEquals(LegacyOwner.Unknown, flow.owner)
        assertFalse(flow.canImport(store.sync.value))
        assertNull(flow.import())
        assertTrue(store.queued().isEmpty())
        assertTrue(old.dbFile.exists())
    }

    @Test
    fun theOldSessionIsReadFromTheSecureStoragePluginsPreferences() {
        // @aparajita/capacitor-secure-storage: "base64(ciphertext) U+0010 base64(iv)", AES/GCM under the item's own key.
        val key = javax.crypto.KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        fun encrypt(text: String): String {
            val cipher = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding").apply { init(javax.crypto.Cipher.ENCRYPT_MODE, key) }
            val flags = android.util.Base64.NO_PADDING or android.util.Base64.NO_WRAP
            val data = android.util.Base64.encodeToString(cipher.doFinal(text.toByteArray()), flags)
            return data + LegacySession.ANDROID_IV_SEPARATOR + android.util.Base64.encodeToString(cipher.iv, flags)
        }
        val prefs = mapOf(
            "capacitor-storage_sb-abcdefghijklmnop-auth-token" to encrypt(session("dana")),
            "capacitor-storage_sb-abcdefghijklmnop-auth-token-code-verifier" to encrypt("verifier"),
            "capacitor-storage_sb-qrstuvwxyzabcdef-auth-token" to "not encrypted at all",
        )
        val read = LegacyCapacitorSession({ prefs }) { _, v -> LegacyCapacitorSession.decryptWith(key, v) }.read()
        assertEquals(listOf(session("dana")), read)
        assertEquals(LegacyOwner.Other, LegacySession.ownership(read, "u1"))
        assertEquals(LegacyOwner.Same, LegacySession.ownership(read, "dana"))
        // A missing preferences file or keystore entry reads as no session: unknown, never uploaded.
        assertTrue(LegacyCapacitorSession({ error("no prefs") }) { _, _ -> null }.read().isEmpty())
    }

    @Test
    fun theOldAppsFilesAreLookedForWhereTheCapacitorBuildKeptThem() {
        val context = RuntimeEnvironment.getApplication()
        val files = LegacyCapacitorFiles.of(context)
        // @capacitor-community/sqlite: context.getDatabasePath(dbName + "SQLite.db"); blob-upload.ts: Directory.Data = filesDir.
        assertEquals(context.getDatabasePath("mytaillogSQLite.db"), files.dbFile)
        assertEquals(File(context.filesDir, "uploads"), files.uploadsDir)
        assertEquals(File(context.filesDir, "legacy-import.json"), files.manifestFile)
    }

    @Test
    fun firstLaunchFindsTheOldDatabaseShowsTheNoticeAndKeepsTheFiles() {
        val old = oldApp()
        val store = store(pulled = false)
        val flow = flow(store, old).also { store.legacy = it }
        flow.check()
        assertEquals("6 changes, 3 pages and 1 document from the previous version are on this phone.", store.sync.value.legacyNotice)
        assertTrue(old.dbFile.exists())
        assertTrue(File(old.uploadsDir, "$DOC.b64").exists())
        assertTrue(store.queued().isEmpty())
        assertFalse("waits for the first pull", flow.canImport(store.sync.value))
        assertNull("the import itself refuses before the first pull", flow.import())
        assertTrue(store.queued().isEmpty())
        assertFalse(old.manifestFile.exists())
    }

    @Test
    fun importLandsInTheOutboxAndTheOldFilesGoOnlyAfterEverythingIsAcceptedOrDiscarded() = runTest {
        val old = oldApp()
        val store = store()
        val flow = flow(store, old).also { store.legacy = it }
        flow.check()
        assertTrue(flow.canImport(store.sync.value))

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
    fun aRetryAfterAnImportThatStoppedPartwayClosesTheFirstAttemptsScan() = runTest {
        val old = oldApp()
        val store = store()
        val flow = flow(store, old).also { store.legacy = it }
        flow.check()
        // The first attempt moved one page into the outbox and stopped before its batch.create and the manifest.
        val found = old.read()!!.found
        val batch = LegacyImport.batches(found.captures).first { b -> b.pages.any { it.id == PAGE1 } }
        val (jpeg, thumb) = old.image(PAGE1)!!
        val target = ScanTarget(batch.aircraftId, "", batch.logbookId, "Logbook", batch.handwritten)
        val firstJob = store.addPage(target, batch.batchId, jpeg, thumb, null, pageId = PAGE1).first

        flow.import()
        assertEquals("the page is not moved twice", 1, store.pageJobs().count { it.pageId == PAGE1 })
        assertEquals("one batch.create for the first attempt's scan", 1, store.queued().count { it.id == batch.batchId && it.type == "batch.create" })
        val manifest = old.manifest()!!
        assertTrue("the first attempt's file job is in the manifest", firstJob in manifest.fileJobIds)
        assertTrue(batch.batchId in manifest.mutationIds)

        store.syncNow()
        store.queued().filter { it.status == SyncEngine.REFUSED }.forEach { store.discard(it.id) }
        store.syncNow()
        assertTrue(received.any { it.type == "page.register" && it.payload.toString().contains(PAGE1) })
        assertFalse(old.dbFile.exists())
    }

    @Test
    fun aHeldDocumentWithUnreadableMetadataIsCountedAndKept() {
        val old = oldApp()
        File(old.uploadsDir, "$BROKEN.b64").writeText("JVBERi0=")
        File(old.uploadsDir, "$BROKEN.json").writeText("{\"id\":\"$BROKEN\",\"aircra")
        val store = store()
        flow(store, old).also { store.legacy = it }.check()
        assertEquals("6 changes, 3 pages and 2 documents from the previous version are on this phone.", store.sync.value.legacyNotice)

        // Only that document is left: it is still not "nothing to keep", so its body is not deleted unseen.
        old.dbFile.delete()
        File(old.uploadsDir, "$DOC.b64").delete()
        File(old.uploadsDir, "$DOC.json").delete()
        flow(store, old).check()
        assertEquals("1 document from the previous version is on this phone.", store.sync.value.legacyNotice)
        assertTrue(File(old.uploadsDir, "$BROKEN.b64").exists())
    }

    @Test
    fun deleteThemRemovesTheOldFilesAndQueuesNothing() {
        val old = oldApp()
        val store = store()
        val flow = flow(store, old).also { store.legacy = it }
        flow.check()
        flow.discard()
        assertFalse(old.dbFile.exists())
        assertFalse(old.uploadsDir.exists())
        assertTrue(store.queued().isEmpty())
        assertNull(store.sync.value.legacyNotice)
    }

    @Test
    fun unreadableOriginalsPreventImportAndAutomaticDeletion() = runTest {
        for (missingBody in listOf(false, true)) {
            val old = oldApp()
            if (missingBody) File(old.uploadsDir, "$DOC.b64").delete()
            else File(old.uploadsDir, "$DOC.json").writeText("{broken")
            val store = store()
            // The same account signed the old app in (LegacySession), so only the unreadable originals stop the import.
            val flow = flow(store, old).also { store.legacy = it }
            flow.check()
            assertNull(flow.import())
            flow.settle()
            assertTrue(store.queued().isEmpty())
            assertTrue(store.pageJobs().isEmpty())
            assertFalse(old.manifestFile.exists())
            assertTrue(old.dbFile.exists())
            assertTrue(old.uploadsDir.exists())
            assertTrue(store.sync.value.legacyNotice!!.contains("Nothing was imported or deleted"))
            store.close()
            old.delete()
        }
    }

    @Test
    fun anotherUsersImportIsLeftAloneAndNotOfferedAgain() {
        val old = oldApp()
        old.saveManifest(com.mytaillog.core.sync.LegacyManifest("someone-else", listOf("x"), emptyList(), 0))
        val store = store()
        flow(store, old).also { store.legacy = it }.check()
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
        const val BROKEN = "00000000-0000-4000-8000-0000000000f9"
    }
}
