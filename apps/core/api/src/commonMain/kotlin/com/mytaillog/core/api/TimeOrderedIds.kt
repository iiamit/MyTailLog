package com.mytaillog.core.api

import kotlin.concurrent.atomics.AtomicLong
import kotlin.concurrent.atomics.ExperimentalAtomicApi
import kotlin.random.Random
import kotlin.time.Clock
import kotlin.time.ExperimentalTime
import kotlin.uuid.ExperimentalUuidApi
import kotlin.uuid.Uuid

/**
 * Time-ordered UUIDs (version 7: 48 bits of epoch milliseconds, then a 12-bit sequence, then random bits) that sort in
 * the order they were made, in this process, even within one millisecond. The outbox sends in (created_at, id) order
 * and a batch of writes is queued within one millisecond, so the ids keep the batch's order: an entry's edit before its
 * un-confirm, entries before their page.review. iOS does the same (BooksModel.inOrder).
 */
@OptIn(ExperimentalAtomicApi::class, ExperimentalUuidApi::class, ExperimentalTime::class)
object TimeOrderedIds {
    /** (milliseconds shl 12) or sequence of the last id made. */
    private val last = AtomicLong(0L)

    fun next(nowMs: Long = Clock.System.now().toEpochMilliseconds()): String {
        while (true) {
            val prev = last.load()
            // A sequence past 0xFFF carries into the next millisecond; a clock that steps back keeps counting forward.
            val stamp = maxOf(nowMs.coerceAtLeast(0) shl 12, prev + 1)
            if (last.compareAndSet(prev, stamp)) {
                val ms = stamp ushr 12
                val seq = stamp and 0xFFF
                val msb = (ms shl 16) or 0x7000L or seq
                val lsb = (Random.nextLong() and 0x3FFF_FFFF_FFFF_FFFFL) or Long.MIN_VALUE // variant 10
                return Uuid.fromLongs(msb, lsb).toString()
            }
        }
    }
}
