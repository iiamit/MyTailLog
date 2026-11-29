package com.mytaillog.core.db

import com.mytaillog.core.db.mirror.MirrorDatabase
import com.mytaillog.core.domain.PullPage
import com.mytaillog.core.domain.SyncChange
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** NAT-09: the offline page-image cache's rules (05 §7.3): LRU over the ceiling, pinned pages and thumbnails kept. */
class PageCacheTest {
    private val mb = 1024L * 1024
    private fun page(id: String, used: Long, bytes: Long = 300 * mb, version: String = "1") = CachedImage(id, thumb = false, version = version, bytes = bytes, lastUsed = used)
    private fun thumb(id: String, used: Long) = CachedImage(id, thumb = true, version = "1", bytes = 40_000, lastUsed = used)

    @Test
    fun overTheCeilingTheLeastRecentlyViewedUnpinnedPagesGoFirst() {
        val index = PageCacheIndex(listOf(page("old", 1), page("mid", 2), page("new", 3), page("newest", 4), thumb("old", 0)))
        // 4 × 300 MB = 1.2 GB against 1 GB: one page goes, the least recently viewed.
        val gone = index.evict(pinned = emptySet(), ceiling = PageCacheIndex.DEFAULT_CEILING)
        assertEquals(listOf("old"), gone.map { it.pageId })
        assertNull(index.lookup("old", thumb = false))
        assertTrue(index.lookup("old", thumb = true) != null, "thumbnails always stay")
        assertEquals(900 * mb, index.pageBytes())
    }

    @Test
    fun underTheCeilingNoPinnedLookupIsNeeded() {
        val index = PageCacheIndex(listOf(page("a", 1), page("b", 2), thumb("a", 0)))
        // 600 MB of pages (thumbnails never count) against 1 GB: nothing could go, whatever is pinned.
        assertFalse(index.mayExceed(PageCacheIndex.DEFAULT_CEILING))
        assertFalse(index.mayExceed(null), "No limit never evicts")
        assertTrue(index.mayExceed(500 * mb))
        index.put(page("c", 3))
        index.put(page("d", 4))
        assertTrue(index.mayExceed(PageCacheIndex.DEFAULT_CEILING))
    }

    @Test
    fun pagesTheMirrorNoLongerHoldsLeaveWithTheirThumbnails() {
        val index = PageCacheIndex(listOf(page("kept", 1), thumb("kept", 0), page("gone", 2), thumb("gone", 0), thumb("goneThumbOnly", 0)))
        // Access to the aircraft holding "gone" ended: the pull removed its pages from the mirror.
        val out = index.orphans(mirrored = setOf("kept"))
        assertEquals(setOf("gone" to false, "gone" to true, "goneThumbOnly" to true), out.map { it.pageId to it.thumb }.toSet())
        assertNull(index.lookup("gone", thumb = false))
        assertNull(index.lookup("gone", thumb = true))
        assertTrue(index.lookup("kept", thumb = false) != null && index.lookup("kept", thumb = true) != null)
        assertTrue(index.orphans(mirrored = setOf("kept")).isEmpty(), "nothing left to drop")
    }

    @Test
    fun aViewMovesAPageToTheFrontOfTheOrder() {
        val index = PageCacheIndex(listOf(page("a", 1), page("b", 2), page("c", 3), page("d", 4)))
        index.touch("a", thumb = false, at = 10)
        assertEquals(listOf("b"), index.evict(emptySet(), PageCacheIndex.DEFAULT_CEILING).map { it.pageId })
    }

    @Test
    fun pinnedPagesAreNeverEvictedEvenWhenTheyAloneExceedTheCeiling() {
        val index = PageCacheIndex(listOf(page("cited1", 1), page("cited2", 2), page("seen", 3), page("cited3", 4), page("cited4", 5),
            page("seen2", 6), page("seen3", 7), page("seen4", 8)))
        val pinned = setOf("cited1", "cited2", "cited3", "cited4")
        // Unpinned 1.2 GB over 1 GB: the oldest unpinned page goes, never an older pinned one.
        assertEquals(listOf("seen"), index.evict(pinned, PageCacheIndex.DEFAULT_CEILING).map { it.pageId })
        // Pinned pages alone over the ceiling stay (today's rule), even with a tiny ceiling.
        assertEquals(listOf("seen2", "seen3", "seen4"), index.evict(pinned, ceiling = 1).map { it.pageId })
        assertEquals(1200 * mb, index.pageBytes())
    }

    @Test
    fun noLimitKeepsEverythingAndClearKeepsPinnedAndThumbnails() {
        val index = PageCacheIndex(listOf(page("a", 1), page("b", 2), page("c", 3), page("d", 4), thumb("a", 1)))
        assertEquals(emptyList(), index.evict(emptySet(), ceiling = null))
        assertEquals(listOf("a", "c", "d"), index.clearUnpinned(setOf("b")).map { it.pageId }.sorted())
        assertEquals(listOf("a" to true, "b" to false), index.all().map { it.pageId to it.thumb }.sortedBy { it.first })
    }

    @Test
    fun fileNamesCarryTheVersionAndANewVersionReplacesTheOld() {
        val name = PageCacheIndex.fileName("p1", thumb = false, version = "2026-11-18T10:00:00.5+00:00")
        assertEquals("p1@2026111810000050000.jpg", name)
        val parsed = PageCacheIndex.parse(name, thumb = false, bytes = 10, lastUsed = 7)!!
        assertEquals("p1", parsed.pageId)
        assertNull(PageCacheIndex.parse("p1.jpg.tmp", false, 1, 1))
        assertNull(PageCacheIndex.parse("../x@1.jpg", false, 1, 1))

        val index = PageCacheIndex()
        assertNull(index.put(parsed))
        assertTrue(index.isCurrent("p1", false, "2026-11-18T10:00:00.5+00:00"))
        assertEquals(name, index.put(CachedImage("p1", false, PageCacheIndex.versionTag("2026-11-20T08:00:00Z"), 12, 9)), "the old file is deleted")
        assertTrue(!index.isCurrent("p1", false, "2026-11-18T10:00:00.5+00:00"))
        // Found on disk at start with both versions: the one written last stays.
        val boot = PageCacheIndex()
        assertNull(boot.found(CachedImage("p2", false, "5", 1, lastUsed = 50)))
        assertEquals("p2@4.jpg", boot.found(CachedImage("p2", false, "4", 1, lastUsed = 40)))
        assertEquals("5", boot.lookup("p2", false)!!.version)
        boot.put(thumb("p2", 60))
        assertEquals(listOf("p3"), boot.missingThumbs(listOf("p2", "p3")), "the backfill fetches only missing thumbnails")
    }

    // --- Pages cited by what is due (05 §7.3) ------------------------------------------------------

    private fun row(vararg kv: Pair<String, Any?>) = JsonObject(kv.associate { (k, v) ->
        k to when (v) { null -> JsonNull; is Number -> JsonPrimitive(v); is Boolean -> JsonPrimitive(v); else -> JsonPrimitive(v.toString()) }
    })
    private var seq = 0L
    private fun up(table: String, r: JsonObject) = SyncChange(table, (r["id"] as JsonPrimitive).content, SyncChange.Op.Upsert, ++seq, r)

    @Test
    fun citedPagesAreEachItemsLastCompletionAndEveryAdsEvidence() {
        val store = MirrorStore(inMemoryDriver(MirrorDatabase.Schema))
        store.apply(PullPage(changes = listOf(
            up("page", row("id" to "p-old", "aircraft_id" to "a1", "logbook_id" to "lb", "page_sequence" to 1, "updated_at" to "2026-01-01T00:00:00Z")),
            up("page", row("id" to "p-new", "aircraft_id" to "a1", "logbook_id" to "lb", "page_sequence" to 2, "updated_at" to "2026-01-02T00:00:00Z")),
            up("page", row("id" to "p-ad", "aircraft_id" to "a1", "logbook_id" to "lb", "page_sequence" to 3)),
            up("page", row("id" to "p-report", "aircraft_id" to "a1", "logbook_id" to "lb", "page_sequence" to 4)),
            up("page", row("id" to "p-none", "aircraft_id" to "a1", "logbook_id" to "lb", "page_sequence" to 5)),
            up("log_entry", row("id" to "e-old", "aircraft_id" to "a1", "logbook_id" to "lb", "page_id" to "p-old", "entry_date" to "2024-01-01")),
            up("log_entry", row("id" to "e-new", "aircraft_id" to "a1", "logbook_id" to "lb", "page_id" to "p-new", "entry_date" to "2025-01-01")),
            up("log_entry", row("id" to "e-ad", "aircraft_id" to "a1", "logbook_id" to "lb", "page_id" to "p-ad", "entry_date" to "2025-02-01")),
            up("item_completion", row("id" to "c1", "aircraft_id" to "a1", "maintenance_item_id" to "annual", "log_entry_id" to "e-new", "done_date" to "2025-01-01")),
            up("item_completion", row("id" to "c0", "aircraft_id" to "a1", "maintenance_item_id" to "annual", "log_entry_id" to "e-old", "done_date" to "2024-01-01")),
            up("ad_compliance", row("id" to "ad1", "aircraft_id" to "a1", "reference" to "2011-10-09", "reference_entry_id" to "e-ad", "verified_report_page_id" to "p-report")),
            // An open squawk links no entry yet; a resolved one's entry is history, not something due.
            up("squawk", row("id" to "sq-open", "aircraft_id" to "a1", "description" to "Nav light out", "status" to "open")),
            up("squawk", row("id" to "sq-done", "aircraft_id" to "a1", "description" to "Tire worn", "status" to "resolved", "resolved_log_entry_id" to "e-old")),
        ), nextCursor = seq, hasMore = false))
        assertEquals(setOf("p-new", "p-ad", "p-report"), store.citedPageIds(), "the annual's older completion and squawks are not pinned")
        assertEquals(listOf("p-old", "p-new", "p-ad", "p-report", "p-none"), store.mirrorPages("a1").map { it.id })
        assertEquals("2026-01-02T00:00:00Z", store.mirrorPages().first { it.id == "p-new" }.version)
        assertEquals(emptyList(), store.mirrorPages("a2"))
    }
}
