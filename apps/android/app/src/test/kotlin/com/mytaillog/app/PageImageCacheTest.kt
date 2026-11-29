package com.mytaillog.app

import androidx.work.NetworkType
import app.cash.sqldelight.driver.jdbc.sqlite.JdbcSqliteDriver
import com.mytaillog.core.db.CacheSettings
import com.mytaillog.core.db.MirrorPage
import com.mytaillog.core.db.MirrorStore
import com.mytaillog.core.db.mirror.MirrorDatabase
import com.mytaillog.core.domain.PullPage
import com.mytaillog.core.domain.SyncChange
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertArrayEquals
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
import java.io.IOException

/** NAT-09: page images on disk for offline (05 §7.3), with the network stubbed out as in airplane mode. */
@RunWith(RobolectricTestRunner::class)
class PageImageCacheTest {
    @get:Rule val tmp = TemporaryFolder()

    private class Settings(override val ceilingBytes: Long?, private val full: Set<String> = emptySet()) : CacheSettings {
        override fun fullOfflineCopy(aircraftId: String) = aircraftId in full
    }

    private var clock = 1_000_000L
    private fun cache(root: File, ceiling: Long? = 1_000, pinned: Set<String> = emptySet()) =
        PageImageCache(root, Settings(ceiling), pinned = { pinned }, now = { clock })

    private fun bytes(n: Int, b: Int = 7) = ByteArray(n) { b.toByte() }
    private val airplaneMode: suspend () -> ByteArray = { throw IOException("Unable to resolve host") }

    @Test
    fun aCitedPageOpensOfflineAfterARestart() = runTest {
        val root = tmp.newFolder("cache")
        var fetched = 0
        val first = cache(root, pinned = setOf("cited"))
        val online = first.image("cited", thumb = false, version = "2026-11-01T10:00:00Z") { fetched++; bytes(400, 1) }
        assertArrayEquals(bytes(400, 1), online)
        // Others are viewed after it until the cache is well over its ceiling.
        for (i in 1..5) { clock += 1_000; first.image("seen$i", false, "2026-11-01T10:00:00Z") { bytes(400, 2) } }

        // The app is killed and reopened with no signal.
        val reopened = cache(root, pinned = setOf("cited"))
        val offline = reopened.image("cited", thumb = false, version = "2026-11-01T10:00:00Z", fetch = airplaneMode)
        assertArrayEquals("the cited page is still on the phone", bytes(400, 1), offline)
        assertEquals(1, fetched)
        assertNull("an image never fetched has no copy", reopened.image("never", false, null, airplaneMode))
    }

    @Test
    fun overTheCeilingTheLeastRecentlyViewedUnpinnedPageGoes() = runTest {
        val root = tmp.newFolder("cache")
        val c = cache(root, ceiling = 1_000, pinned = setOf("pinned"))
        c.image("pinned", false, "1") { bytes(400) }; clock += 10
        c.image("a", false, "1") { bytes(400) }; clock += 10
        c.image("b", false, "1") { bytes(400) }; clock += 10
        c.image("a", false, "1", airplaneMode) // a view moves "a" ahead of "b"
        clock += 10
        c.image("c", false, "1") { bytes(400) }
        // Unpinned: a, b, c = 1200 > 1000, so the least recently viewed ("b") went; "pinned" never counts.
        assertTrue(c.has("pinned", false, "1"))
        assertTrue(c.has("a", false, "1"))
        assertFalse(c.has("b", false, "1"))
        assertTrue(c.has("c", false, "1"))
        assertFalse(File(root, "pages/b@1.jpg").exists())
        // Thumbnails never count and never go.
        repeat(10) { i -> c.image("t$i", thumb = true, version = "1") { bytes(500) } }
        assertEquals(10, File(root, "thumbs").listFiles()!!.count { it.name.endsWith(".jpg") })
        // "Clear cached pages": unpinned page images go, pinned and thumbnails stay.
        assertEquals(2, c.clearUnpinned())
        assertTrue(c.has("pinned", false, "1"))
        assertEquals(400L to 5_000L, c.usage())
    }

    @Test
    fun anOlderVersionShowsOfflineAndANewOneReplacesItOnline() = runTest {
        val root = tmp.newFolder("cache")
        val c = cache(root)
        c.image("p", false, "2026-01-01T00:00:00Z") { bytes(10, 1) }
        // Rotated on the web: a new version. Offline the old copy still shows.
        assertArrayEquals(bytes(10, 1), c.image("p", false, "2026-02-01T00:00:00Z", airplaneMode))
        // Online, the new one is fetched and the old file goes.
        assertArrayEquals(bytes(10, 2), c.image("p", false, "2026-02-01T00:00:00Z") { bytes(10, 2) })
        assertEquals(listOf("p@20260201000000.jpg"), File(root, "pages").list()!!.toList())
    }

    @Test
    fun aWriteTheAppDiedDuringIsCleanedAndCaptureThumbnailsAreLeftAlone() {
        val root = tmp.newFolder("cache")
        File(root, "pages").mkdirs(); File(root, "thumbs").mkdirs()
        File(root, "pages/x@1.jpg.part").writeBytes(bytes(3))
        File(root, "thumbs/captured.jpg").writeBytes(bytes(3)) // OfflineStore's own thumbnail of a held page
        cache(root)
        assertFalse(File(root, "pages/x@1.jpg.part").exists())
        assertTrue(File(root, "thumbs/captured.jpg").exists())
    }

    @Test
    fun theOfflineCopyFetchesThumbnailsCitedPagesAndFullCopiesOnUnmeteredCharging() = runTest {
        val root = tmp.newFolder("cache")
        val settings = Settings(1_000_000, full = setOf("a2"))
        val c = PageImageCache(root, settings, pinned = { emptySet() }, now = { clock })
        val pages = listOf(MirrorPage("p1", "a1", "1"), MirrorPage("p2", "a1", "1"), MirrorPage("q1", "a2", "1"))
        c.image("p1", true, "1") { bytes(5) } // already has its thumbnail

        val backfill = offlineCopyPlan(pages, c, cited = setOf("p2"), settings = settings, full = false)
        assertEquals(listOf("p2" to true, "q1" to true, "p2" to false), backfill.map { it.first.id to it.second })
        val full = offlineCopyPlan(pages, c, cited = setOf("p2"), settings = settings, full = true)
        assertEquals(listOf("p2" to true, "q1" to true, "p2" to false, "q1" to false), full.map { it.first.id to it.second })

        // One image fails (signal dropped): the rest are saved and the next run tries it again.
        val progress = mutableListOf<Pair<Int, Int>>()
        val saved = runOfflineCopy(full, c, { id, thumb -> if (id == "q1" && !thumb) throw IOException("dropped") else bytes(5) }) { d, t -> progress += d to t }
        assertEquals(3, saved)
        assertEquals(4 to 4, progress.last())
        assertEquals(listOf("q1" to false), offlineCopyPlan(pages, c, setOf("p2"), settings, full = true).map { it.first.id to it.second })
        assertEquals(setOf("p2", "q1"), pinnedPages(pages, setOf("p2"), settings))

        val copy = OfflineCopyWorker.constraints(full = true)
        assertEquals(NetworkType.UNMETERED, copy.requiredNetworkType)
        assertTrue(copy.requiresCharging())
        val thumbs = OfflineCopyWorker.constraints(full = false)
        assertEquals(NetworkType.CONNECTED, thumbs.requiredNetworkType)
        assertFalse(thumbs.requiresCharging())
    }

    private fun row(vararg kv: Pair<String, Any>) = JsonObject(kv.associate { (k, v) -> k to if (v is Number) JsonPrimitive(v) else JsonPrimitive(v.toString()) })

    @Test
    fun aPageCitedInTheMirrorOpensOfflineAfterARestart() = runTest {
        // The app's own wiring: the mirror on disk says which page is cited (the annual's last completion), and
        // mirrorPinned feeds that to the cache, as MyTailLogApp.pageCache does. No hand-supplied pinned set.
        val dbFile = File(tmp.newFolder("mirror"), "mirror.db")
        val url = "jdbc:sqlite:${dbFile.path}"
        val settings = Settings(1_000)
        val mirror = MirrorStore(JdbcSqliteDriver(url).also { MirrorDatabase.Schema.create(it) })
        var seq = 0L
        fun up(table: String, r: JsonObject) = SyncChange(table, (r["id"] as JsonPrimitive).content, SyncChange.Op.Upsert, ++seq, r)
        mirror.apply(PullPage(changes = listOf(
            up("page", row("id" to "p-annual", "aircraft_id" to "a1", "logbook_id" to "lb", "page_sequence" to 1, "updated_at" to "2026-11-01T10:00:00Z")),
            up("log_entry", row("id" to "e1", "aircraft_id" to "a1", "logbook_id" to "lb", "page_id" to "p-annual", "entry_date" to "2025-06-01")),
            up("item_completion", row("id" to "c1", "aircraft_id" to "a1", "maintenance_item_id" to "annual", "log_entry_id" to "e1", "done_date" to "2025-06-01")),
        ) + (1..5).map { up("page", row("id" to "seen$it", "aircraft_id" to "a1", "logbook_id" to "lb", "page_sequence" to 1 + it)) }, nextCursor = seq, hasMore = false))
        val root = tmp.newFolder("cache")
        val first = PageImageCache(root, settings, pinned = { mirrorPinned(mirror, settings) }, now = { clock })
        first.image("p-annual", false, "2026-11-01T10:00:00Z") { bytes(400, 1) }
        for (i in 1..5) { clock += 1_000; first.image("seen$i", false, null) { bytes(400, 2) } }
        assertFalse("unpinned pages over the ceiling went", first.has("seen1", false, null))

        // Killed and reopened with no signal: a new mirror connection on the same file and a new cache.
        val reopenedMirror = MirrorStore(JdbcSqliteDriver(url))
        assertEquals(setOf("p-annual"), reopenedMirror.citedPageIds())
        val reopened = PageImageCache(root, settings, pinned = { mirrorPinned(reopenedMirror, settings) }, now = { clock })
        clock += 1_000
        reopened.image("seen9", false, null) { bytes(900, 3) } // more viewing after the restart, still no eviction of the cited page
        assertArrayEquals(bytes(400, 1), reopened.image("p-annual", false, "2026-11-01T10:00:00Z", airplaneMode))
    }

    @Test
    fun whenAccessToAnAircraftEndsItsCachedImagesGo() = runTest {
        val dbFile = File(tmp.newFolder("mirror-access"), "mirror.db")
        val mirror = MirrorStore(JdbcSqliteDriver("jdbc:sqlite:${dbFile.path}").also { MirrorDatabase.Schema.create(it) })
        var seq = 0L
        fun up(r: JsonObject) = SyncChange("page", (r["id"] as JsonPrimitive).content, SyncChange.Op.Upsert, ++seq, r)
        mirror.apply(PullPage(changes = listOf(
            up(row("id" to "mine", "aircraft_id" to "a1", "logbook_id" to "lb1", "page_sequence" to 1)),
            up(row("id" to "shared", "aircraft_id" to "a2", "logbook_id" to "lb2", "page_sequence" to 1)),
        ), nextCursor = seq, hasMore = false))
        val root = tmp.newFolder("cache")
        val settings = Settings(null)
        // The shared aircraft's page is cited, so it is pinned while access lasts.
        val c = PageImageCache(root, settings, pinned = { setOf("shared") }, now = { clock })
        for (id in listOf("mine", "shared")) {
            c.image(id, thumb = true, version = null) { bytes(10) }
            c.image(id, thumb = false, version = null) { bytes(40) }
        }
        assertEquals(0, c.dropUnmirrored(mirror.mirrorPages().mapTo(HashSet()) { it.id }))

        // The owner removed this user's share: the pull purges aircraft a2 from the mirror.
        mirror.purgeAircraft("a2")
        assertEquals(2, c.dropUnmirrored(mirror.mirrorPages().mapTo(HashSet()) { it.id }))
        assertFalse(c.has("shared", thumb = true, version = null))
        assertFalse(c.has("shared", thumb = false, version = null))
        assertTrue(c.has("mine", thumb = true, version = null) && c.has("mine", thumb = false, version = null))
        assertEquals(listOf("mine@0.jpg"), File(root, "pages").list()!!.toList())
        assertEquals(listOf("mine@0.jpg"), File(root, "thumbs").list()!!.toList())
        // And they stay gone after a restart, with no signal.
        val reopened = PageImageCache(root, settings, pinned = { emptySet() }, now = { clock })
        assertNull(reopened.image("shared", false, null, airplaneMode))
    }

    @Test
    fun theFullCopyNoticeIsUpdatedEveryTenImagesOrOnceASecond() {
        assertTrue("the first one shows", progressDue(1, 400, 0, 0L, 5_000))
        assertFalse(progressDue(2, 400, 1, 5_000, 5_100))
        assertTrue(progressDue(11, 400, 1, 5_000, 5_200))
        assertTrue(progressDue(3, 400, 1, 5_000, 6_000))
        assertTrue("the last one shows", progressDue(400, 400, 399, 5_000, 5_001))
    }

    @Test
    fun twoWritesOfTheSamePageAtOnceUseTheirOwnTempFiles() {
        val root = tmp.newFolder("cache")
        val c = cache(root)
        val threads = (1..4).map { n -> Thread { c.store("same", false, "1", bytes(50, n)) } }
        threads.forEach(Thread::start); threads.forEach(Thread::join)
        assertTrue(c.has("same", false, "1"))
        assertEquals(listOf("same@1.jpg"), File(root, "pages").list()!!.toList())
        assertEquals(50L, File(root, "pages/same@1.jpg").length())
    }
}
