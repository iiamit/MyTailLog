package com.mytaillog.app

import java.io.File

/**
 * What M-SYS-02 calls "cached pages" on this phone (06 › On this phone: "pages 1.2 GB", Clear cached pages): page
 * images and thumbnails the app can fetch again. Never the outbox, held uploads, document copies, or the last-known
 * aircraft list, Status snapshots and Logbooks maps that offline Hangar and Status read (M1, M2). [keep] is asked once
 * per call for a predicate protecting files still needed (a thumbnail whose page hasn't uploaded), so a sync's trim
 * costs one lookup, not one per file. The page-image cache (NAT-09) adds its folder to [roots]; its own LRU may
 * replace [trimTo].
 */
class DiskCache(private val roots: List<File>, private val keep: () -> (File) -> Boolean = { { false } }) {
    private fun files(): List<File> {
        val kept = keep()
        return roots.flatMap { r -> r.walkTopDown().filter { it.isFile && !it.name.endsWith(".tmp") && !kept(it) }.toList() }
    }

    /** Bytes the cache holds now (protected files not counted). */
    fun bytes(): Long = files().sumOf { it.length() }

    /** Deletes every cached file; returns the bytes freed. */
    fun clear(): Long {
        var freed = 0L
        for (f in files()) { val n = f.length(); if (f.delete()) freed += n }
        return freed
    }

    /** Oldest-used first until the cache is at most [ceiling] bytes; returns the bytes freed. */
    fun trimTo(ceiling: Long): Long {
        val all = files().sortedBy { it.lastModified() }
        var total = all.sumOf { it.length() }
        var freed = 0L
        for (f in all) {
            if (total <= ceiling) break
            val n = f.length()
            if (f.delete()) { total -= n; freed += n }
        }
        return freed
    }
}

/** Every file under [dir], in bytes. */
fun folderBytes(dir: File): Long = dir.walkTopDown().filter { it.isFile }.sumOf { it.length() }

/** "12.4 MB", "1.3 GB", "640 KB" (decimal units, as the phone's own storage screen shows them). */
fun storageText(bytes: Long): String = when {
    bytes >= 1_000_000_000 -> String.format(java.util.Locale.US, "%.1f GB", bytes / 1e9)
    bytes >= 1_000_000 -> String.format(java.util.Locale.US, "%.1f MB", bytes / 1e6)
    bytes >= 1_000 -> "${bytes / 1_000} KB"
    else -> "$bytes bytes"
}
