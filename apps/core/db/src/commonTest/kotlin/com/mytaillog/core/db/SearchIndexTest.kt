package com.mytaillog.core.db

import com.mytaillog.core.db.mirror.MirrorDatabase
import com.mytaillog.core.domain.PullPage
import com.mytaillog.core.domain.SyncChange
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** NAT-08: offline search over the mirror (06 M-ASK-01), on every index shape a phone may end up with. */
class SearchIndexTest {
    private fun row(vararg kv: Pair<String, Any?>) = JsonObject(kv.associate { (k, v) ->
        k to when (v) {
            null -> JsonNull
            is Number -> JsonPrimitive(v)
            is Boolean -> JsonPrimitive(v)
            is List<*> -> JsonArray(v.map { JsonPrimitive(it.toString()) })
            else -> JsonPrimitive(v.toString())
        }
    })

    private var seq = 0L
    private fun up(table: String, r: JsonObject) = SyncChange(table, (r["id"] as JsonPrimitive).content, SyncChange.Op.Upsert, ++seq, r)
    private fun pull(store: MirrorStore, vararg changes: SyncChange) = store.apply(PullPage(changes = changes.toList(), nextCursor = seq, hasMore = false))

    private fun entry(id: String, text: String, date: String, confirmed: Boolean = true, aircraft: String = "a1", page: String? = "p-$id") =
        row("id" to id, "aircraft_id" to aircraft, "logbook_id" to "lb-engine", "page_id" to page, "entry_date" to date,
            "description" to text, "owner_confirmed" to confirmed, "trust" to if (confirmed) "confirmed" else "ai_read",
            "ad_refs" to listOf("2011-10-09"), "signature_name" to "Signal Engines")

    private val modes = listOf(null, SearchIndex.Mode.Fts4, SearchIndex.Mode.Plain)

    private fun stores() = modes.map { it to MirrorStore(inMemoryDriver(MirrorDatabase.Schema), it) }

    @Test
    fun offlineSearchFindsAnEntryByAWord() {
        for ((mode, store) in stores()) {
            pull(store,
                up("log_entry", entry("e1", "Engine overhauled to new limits. 0 SMOH.", "2005-09-14")),
                up("log_entry", entry("e2", "Annual inspection completed. Aircraft airworthy.", "2024-03-02")),
                up("log_entry", entry("other", "Engine overhauled", "2010-01-01", aircraft = "a2")),
            )
            val hits = store.search("a1", "overhauled")
            assertEquals(listOf("e1"), hits.map { it.id }, "mode $mode")
            val hit = hits.single()
            assertEquals(SearchKind.Entry, hit.kind)
            assertEquals("Engine overhauled to new limits", hit.title)
            assertEquals("p-e1", hit.pageId, "a result opens its page")
            assertEquals("2005-09-14", hit.date)
            // Prefixes, case, words from other fields (the signer, AD refs) and every word must match.
            assertEquals(listOf("e1"), store.search("a1", "OVERH").map { it.id }, "mode $mode")
            assertEquals(listOf("e2", "e1"), store.search("a1", "signal").map { it.id }, "newest first, mode $mode")
            assertEquals(listOf("e1"), store.search("a1", "engine smoh").map { it.id }, "mode $mode")
            assertEquals(emptyList(), store.search("a1", "overhauled annual").map { it.id }, "mode $mode")
            // A question's filler words don't narrow it.
            assertEquals(listOf("e1"), store.search("a1", "When was the engine last overhauled?").map { it.id }, "mode $mode")
        }
    }

    @Test
    fun theIndexFollowsEditsDeletesReplacementsAndLostAccess() {
        for ((mode, store) in stores()) {
            pull(store, up("log_entry", entry("e1", "Magneto timing checked", "2020-05-01")))
            assertEquals(1, store.search("a1", "magneto").size, "mode $mode")
            pull(store, up("log_entry", entry("e1", "Spark plugs rotated", "2020-05-01")))
            assertEquals(0, store.search("a1", "magneto").size, "an edit replaces the old words, mode $mode")
            assertEquals(1, store.search("a1", "plugs").size, "mode $mode")
            // A replaced entry leaves the index; its replacement is the entry now.
            pull(store, up("log_entry", JsonObject(entry("e1", "Spark plugs rotated", "2020-05-01") + ("replaced_by_entry_id" to JsonPrimitive("e9")))))
            assertEquals(0, store.search("a1", "plugs").size, "mode $mode")
            pull(store, up("log_entry", entry("e3", "ELT battery replaced", "2023-01-01")))
            store.apply(PullPage(changes = listOf(SyncChange("log_entry", "e3", SyncChange.Op.Delete, ++seq)), nextCursor = seq, hasMore = false))
            assertEquals(0, store.search("a1", "battery").size, "mode $mode")
            pull(store, up("squawk", row("id" to "s1", "aircraft_id" to "a1", "description" to "Left brake soft", "status" to "open", "reported_at" to "2026-11-01T10:00:00Z")))
            store.purgeAircraft("a1")
            assertEquals(0, store.search("a1", "brake").size, "mode $mode")
            assertEquals(0L, store.search.count(), "mode $mode")
        }
    }

    @Test
    fun everyRecordTypeIsSearchableAndGroupedInOrder() {
        val store = MirrorStore(inMemoryDriver(MirrorDatabase.Schema))
        pull(store,
            up("component", row("id" to "c1", "aircraft_id" to "a1", "name" to "Garmin GTN 650", "part_number" to "011-02256", "is_installed" to true)),
            up("document", row("id" to "d1", "aircraft_id" to "a1", "type" to "stc", "title" to "GTN 650 STC", "file_name" to "stc.pdf")),
            up("squawk", row("id" to "s1", "aircraft_id" to "a1", "description" to "GTN 650 screen flickers", "status" to "open", "reported_at" to "2026-11-01T10:00:00Z")),
            up("ad_compliance", row("id" to "ad1", "aircraft_id" to "a1", "reference" to "2020-01-05", "title" to "GTN 650 software", "status" to "complied")),
            up("maintenance_item", row("id" to "i1", "aircraft_id" to "a1", "label" to "GTN 650 database", "next_due_date" to "2026-12-01")),
            up("log_entry", entry("e1", "Installed GTN 650 per STC", "2019-04-02", confirmed = false)),
        )
        val hits = store.search("a1", "gtn 650")
        assertEquals(listOf(SearchKind.Entry, SearchKind.Item, SearchKind.Ad, SearchKind.Document, SearchKind.Squawk, SearchKind.Equipment), hits.map { it.kind })
        assertEquals("ai_read", hits.first().trust, "an unconfirmed entry carries its TrustMark")
        assertEquals("open", hits.first { it.kind == SearchKind.Squawk }.status)
        assertEquals("2020-01-05 · GTN 650 software", hits.first { it.kind == SearchKind.Ad }.title)
    }

    @Test
    fun aMirrorFromBeforeTheIndexFillsItOnOpen() {
        val driver = inMemoryDriver(MirrorDatabase.Schema)
        val first = MirrorStore(driver)
        pull(first, up("log_entry", entry("e1", "Vacuum pump replaced", "2018-08-08")))
        // Simulate the mirror an older build wrote: rows present, no index.
        driver.execute(null, "DROP TABLE search_fts", 0)
        driver.execute(null, "DROP TABLE search_doc", 0)
        driver.execute(null, "DROP TABLE search_meta", 0)
        val reopened = MirrorStore(driver)
        assertEquals(listOf("e1"), reopened.search("a1", "vacuum").map { it.id })
        reopened.reset()
        assertEquals(0, reopened.search("a1", "vacuum").size)
    }

    @Test
    fun queryTermsCannotInjectFtsSyntax() {
        assertEquals("engine* near*", SearchQuery.match(SearchQuery.terms("\"engine\" OR NEAR(*)")))
        val store = MirrorStore(inMemoryDriver(MirrorDatabase.Schema))
        pull(store, up("log_entry", entry("e1", "Engine run-up OK", "2021-01-01")))
        // Quotes, operators and column filters are just punctuation to the index.
        assertEquals(listOf("e1"), store.search("a1", "\"engine\" -run-up*").map { it.id })
        assertTrue(store.search("a1", "* ( ) :").isEmpty())
    }
}
