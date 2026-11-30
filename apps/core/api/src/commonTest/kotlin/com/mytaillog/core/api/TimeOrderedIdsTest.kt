package com.mytaillog.core.api

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class TimeOrderedIdsTest {
    private val uuid = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")

    @Test
    fun idsMadeInOneMillisecondSortInTheOrderTheyWereMade() {
        val now = 1_795_000_000_000L
        // More than one millisecond's 4096 sequence numbers: the overflow carries into the next millisecond.
        val ids = List(5000) { TimeOrderedIds.next(now) }
        assertEquals(ids, ids.sorted())
        assertEquals(ids.size, ids.toSet().size)
        assertTrue(ids.all { uuid.matches(it) }, ids.first { !uuid.matches(it) })
        // The first 48 bits are the milliseconds.
        assertTrue(ids.first().replace("-", "").take(12).toLong(16) >= now)
    }

    @Test
    fun aClockThatStepsBackStillCountsForward() {
        val a = TimeOrderedIds.next(1_795_000_100_000L)
        val b = TimeOrderedIds.next(1_795_000_000_000L)
        val c = TimeOrderedIds.next(1_795_000_200_000L)
        assertTrue(a < b && b < c, "$a $b $c")
    }

    @Test
    fun bookWritesGetTimeOrderedIds() {
        val e = EntryRow(id = "e1", logbookId = "L1", trust = "ai_read", updatedAt = "t0")
        val batch = listOf(BookWrites.confirm("a1", e), BookWrites.update("a1", e, mapOf("tach" to 1.0)), BookWrites.reviewPage("a1", "p1", "confirmed", "t0"))
        assertEquals(batch.map { it.id }, batch.map { it.id }.sorted())
        assertTrue(batch.all { uuid.matches(it.id) })
    }
}
