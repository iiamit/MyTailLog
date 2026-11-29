package com.mytaillog.app

import app.cash.sqldelight.driver.jdbc.sqlite.JdbcSqliteDriver
import com.mytaillog.core.api.SyncApi
import com.mytaillog.core.db.mirror.MirrorDatabase
import com.mytaillog.core.db.outbox.OutboxDatabase
import com.mytaillog.core.domain.Mutation
import com.mytaillog.core.domain.PullPage
import com.mytaillog.core.domain.PushResult
import com.mytaillog.core.domain.SyncChange
import com.mytaillog.core.sync.RowRef
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/** NAT-04's cache and rebuild, and NAT-06's minAppVersion gate, on the real offline store. */
class OfflineSettingsTest {
    @get:Rule val tmp = TemporaryFolder()

    private class Server : SyncApi {
        var minAppVersion: String? = null
        var page: List<SyncChange> = emptyList()
        val pushed = mutableListOf<Mutation>()
        val cursors = mutableListOf<Long>()
        override suspend fun pull(cursor: Long, limit: Int): PullPage {
            cursors += cursor
            return PullPage(page, page.maxOfOrNull { it.seq } ?: cursor, false, minAppVersion = minAppVersion)
        }
        override suspend fun push(mutations: List<Mutation>): List<PushResult> { pushed += mutations; return mutations.map { PushResult(it.id, PushResult.Status.Ok) } }
        override suspend fun resolveConflict(mutationId: String, resolution: String) {}
    }

    private class Storage : PageUploads {
        var puts = 0
        override suspend fun target(aircraftId: String, kind: String, pageId: String, logbookId: String, bytes: Long) = UploadTarget("https://s/$pageId", emptyMap(), "$aircraftId/$logbookId/$pageId.jpg")
        override suspend fun put(target: UploadTarget, bytes: ByteArray) { puts++ }
    }

    private fun memory(): JdbcSqliteDriver {
        Class.forName("org.sqlite.JDBC") // DriverManager may not have it when a Robolectric test ran first
        return JdbcSqliteDriver(JdbcSqliteDriver.IN_MEMORY)
    }

    private fun store(server: SyncApi, storage: PageUploads = Storage(), version: String? = "2.0.0") = OfflineStore(
        "u1", tmp.root,
        memory().also { MirrorDatabase.Schema.create(it) },
        memory().also { OutboxDatabase.Schema.create(it) },
        server, storage, appVersion = version,
    )

    private fun file(path: String, bytes: Int) = File(tmp.root, path).apply { parentFile!!.mkdirs(); writeBytes(ByteArray(bytes)) }

    private class Limit(override val ceilingBytes: Long?) : com.mytaillog.core.db.CacheSettings {
        override fun fullOfflineCopy(aircraftId: String) = false
    }

    private var clock = 1_000_000L

    /** The pin-aware page image cache over the store's cache/ folders, as MyTailLogApp.pageCache wires it in. */
    private fun pageImages(s: OfflineStore, ceiling: Long?, pinned: Set<String>) =
        PageImageCache(File(tmp.root, "cache"), Limit(ceiling), pinned = { pinned }, now = { clock }).also { s.pageImages = it }

    private fun PageImageCache.put(id: String, bytes: Int, thumb: Boolean = false) {
        clock += 1_000
        store(id, thumb, V, ByteArray(bytes), trimNow = false)
    }

    @Test
    fun clearingTheCacheKeepsCitedPagesHeldWorkAndOfflineReads() {
        val s = store(Server())
        val target = ScanTarget("a1", "N734DM", "b1", "Airframe", handwritten = true)
        val (_, heldPage) = s.addPage(target, s.newBatchId(), ByteArray(40_000), ByteArray(4_000), null)
        val status = file("cache/snapshots/status-a1.json", 120_000)
        val aircraft = file("cache/snapshots/aircraft.json", 6_000)
        val hangar = file("cache/snapshots/hangar-summary.json", 2_000)
        val books = file("cache/books/a1.json", 30_000)
        file("docs/d1.pdf", 70_000)
        val uploadedCapture = file("cache/thumbs/uploaded-page.jpg", 6_000)
        val images = pageImages(s, ceiling = null, pinned = setOf("cited"))
        images.put("cited", 300_000)
        images.put("p9", 500_000)
        images.put("p9", 8_000, thumb = true)
        val (before, cached) = s.storage()
        assertEquals(814_000L, cached)

        assertEquals(506_000L, s.clearCachedPages())
        val (after, left) = s.storage()
        assertEquals(506_000L, before - after)
        assertEquals(308_000L, left)
        assertFalse("the capture's thumbnail of an uploaded page is cleared too", uploadedCapture.exists())
        assertTrue("a page cited by what is due stays for offline", images.has("cited", thumb = false, version = V))
        assertFalse(images.has("p9", thumb = false, version = V))
        assertTrue("thumbnails stay", images.has("p9", thumb = true, version = V))
        assertTrue("offline Status reads its last snapshot", status.exists())
        assertTrue("offline Hangar reads the last aircraft list", aircraft.exists())
        assertTrue("offline Hangar reads the last status summary", hangar.exists())
        assertTrue("offline Logbooks reads its map", books.exists())
        assertTrue("a held page's thumbnail uploads with it", File(s.thumbsDir, "$heldPage.jpg").exists())
        assertTrue("held page files are not cache", s.pageJobs().single().file.exists())
        assertTrue("document copies are not cache", File(tmp.root, "docs/d1.pdf").exists())
    }

    @Test
    fun theCacheLimitNeverEvictsACitedPageHoweverOld() {
        val s = store(Server())
        val snapshot = file("cache/snapshots/status-a1.json", 400).apply { setLastModified(500) }
        val images = pageImages(s, ceiling = 900, pinned = setOf("cited"))
        images.put("cited", 400) // the oldest
        images.put("old", 400)
        images.put("mid", 400)
        images.put("new", 400)
        s.trimCache()
        assertTrue("cited pages are pinned, not aged out", images.has("cited", false, V))
        // Unpinned pages held to the limit, least recently viewed first: 1,200 bytes over a 900 ceiling loses "old".
        assertFalse(images.has("old", false, V))
        assertTrue(images.has("mid", false, V) && images.has("new", false, V))
        assertTrue("the trim never reaches a Status snapshot", snapshot.exists())
    }

    @Test
    fun aTrimDropsACaptureThumbnailOnceTheServersThumbnailIsHere() {
        val s = store(Server())
        val replaced = file("cache/thumbs/p1.jpg", 4_000)
        val stillNeeded = file("cache/thumbs/p2.jpg", 4_000)
        val images = pageImages(s, ceiling = null, pinned = emptySet())
        images.put("p1", 3_000, thumb = true)
        s.trimCache()
        assertFalse("p1's server thumbnail is on this phone", replaced.exists())
        assertTrue("p2 has no other thumbnail yet, so Logbooks keeps showing this one", stillNeeded.exists())
    }

    @Test
    fun aSyncTrimsTheCacheToTheLimit() = runTest {
        val s = store(Server())
        val images = pageImages(s, ceiling = 700, pinned = emptySet())
        images.put("a", 600)
        images.put("b", 600)
        s.syncNow()
        assertEquals(600L, s.cache.bytes())
        assertTrue("the least recently viewed went", images.has("b", false, V) && !images.has("a", false, V))
    }

    @Test
    fun withoutThePageCacheNothingIsTrimmedOrCleared() = runTest {
        val s = store(Server())
        val page = file("cache/pages/p1@x.jpg", 600)
        s.syncNow()
        assertEquals(0L, s.clearCachedPages())
        assertTrue(page.exists())
    }

    @Test
    fun aPullWithAHigherMinAppVersionBlocksPushAndUploads() = runTest {
        val server = Server().apply { minAppVersion = "2.1.0" }
        val storage = Storage()
        val s = store(server, storage)
        s.syncNow() // learns the minimum on the pull
        assertEquals("2.1.0", s.sync.value.updateRequired)
        s.enqueue(Mutation("m1", "squawk.create", "a1", buildJsonObject { put("id", "s1"); put("title", "Left brake") }), "Squawk: Left brake", RowRef("squawk", "s1"))
        val target = ScanTarget("a1", "N734DM", "b1", "Airframe", handwritten = true)
        s.addPage(target, s.newBatchId(), ByteArray(10), null, null)
        s.syncNow()
        assertEquals("2.1.0", s.sync.value.updateRequired)
        assertTrue("nothing is pushed while gated", server.pushed.isEmpty())
        assertEquals("no page uploads while gated", 0, storage.puts)
        assertEquals(1L, s.sync.value.waiting)
        assertEquals(1, s.sync.value.pages)

        // The server lowers the minimum: the next sync lifts the gate and sends everything.
        server.minAppVersion = null
        s.syncNow()
        assertNull(s.sync.value.updateRequired)
        assertTrue(storage.puts > 0)
        assertTrue(server.pushed.any { it.id == "m1" })
    }

    @Test
    fun theGateHoldsAcrossALaunchAndAnUpdateLiftsIt() = runTest {
        val server = Server().apply { minAppVersion = "2.1.0" }
        val mirror = memory().also { MirrorDatabase.Schema.create(it) }
        val outbox = memory().also { OutboxDatabase.Schema.create(it) }
        OfflineStore("u1", tmp.root, mirror, outbox, server, Storage(), appVersion = "2.0.0").syncNow()
        val relaunched = OfflineStore("u1", tmp.root, mirror, outbox, server, Storage(), appVersion = "2.0.0")
        assertEquals("the gate shows at launch, before any sync", "2.1.0", relaunched.sync.value.updateRequired)
        val updated = OfflineStore("u1", tmp.root, mirror, outbox, server, Storage(), appVersion = "2.1.0")
        assertNull(updated.sync.value.updateRequired)
    }

    @Test
    fun rebuildPullsFromZeroAndKeepsChangesOnThisPhone() = runTest {
        val server = Server().apply { page = listOf(SyncChange("squawk", "s9", SyncChange.Op.Upsert, 40, buildJsonObject { put("id", "s9"); put("aircraft_id", "a1") })) }
        val s = store(server)
        s.syncNow()
        s.setOnline(false)
        s.enqueue(Mutation("m2", "squawk.create", "a1", buildJsonObject { put("id", "s2"); put("title", "Nav light") }), "Squawk: Nav light", RowRef("squawk", "s2"))
        server.cursors.clear()
        assertEquals(1, s.rebuild())
        assertEquals(listOf(0L), server.cursors)
        assertEquals(1L, s.sync.value.waiting)
    }

    private companion object {
        const val V = "2026-11-01T10:00:00Z"
    }
}
