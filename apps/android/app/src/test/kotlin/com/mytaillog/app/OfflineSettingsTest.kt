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

    @Test
    fun clearingTheCacheFreesDiskButKeepsHeldWork() {
        val s = store(Server())
        val target = ScanTarget("a1", "N734DM", "b1", "Airframe", handwritten = true)
        val (_, heldPage) = s.addPage(target, s.newBatchId(), ByteArray(40_000), ByteArray(4_000), null)
        val status = file("cache/snapshots/status-a1.json", 120_000)
        val aircraft = file("cache/snapshots/aircraft.json", 6_000)
        val books = file("cache/books/a1.json", 30_000)
        file("cache/thumbs/uploaded-page.jpg", 8_000)
        file("cache/pages/p9.jpg", 500_000)
        file("docs/d1.pdf", 70_000)
        val (before, cached) = s.storage()
        assertEquals(508_000L, cached)

        assertEquals(508_000L, s.cache.clear())
        val (after, left) = s.storage()
        assertEquals(0L, left)
        assertEquals(508_000L, before - after)
        assertTrue("offline Status reads its last snapshot", status.exists())
        assertTrue("offline Hangar reads the last aircraft list", aircraft.exists())
        assertTrue("offline Logbooks reads its map", books.exists())
        assertTrue("a held page's thumbnail uploads with it", File(s.thumbsDir, "$heldPage.jpg").exists())
        assertTrue("held page files are not cache", s.pageJobs().single().file.exists())
        assertTrue("document copies are not cache", File(tmp.root, "docs/d1.pdf").exists())
    }

    @Test
    fun theCacheLimitDropsTheOldestFirst() {
        val s = store(Server())
        val old = file("cache/pages/old.jpg", 400).apply { setLastModified(1_000) }
        val mid = file("cache/pages/mid.jpg", 400).apply { setLastModified(2_000) }
        val new = file("cache/pages/new.jpg", 400).apply { setLastModified(3_000) }
        val snapshot = file("cache/snapshots/status-a1.json", 400).apply { setLastModified(500) }
        assertEquals(400L, s.cache.trimTo(900))
        assertFalse(old.exists())
        assertTrue(mid.exists() && new.exists())
        assertTrue("the oldest-first trim never reaches a Status snapshot", snapshot.exists())
    }

    @Test
    fun aSyncTrimsTheCacheToTheLimit() = runTest {
        val s = store(Server())
        file("cache/pages/a.jpg", 600).setLastModified(1_000)
        file("cache/pages/b.jpg", 600).setLastModified(2_000)
        s.cacheCeiling = 700
        s.syncNow()
        assertEquals(600L, s.cache.bytes())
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
}
