package com.mytaillog.app

import java.io.File

/**
 * What M-SYS-02 calls "cached" on this phone (06 › On this phone): copies the app can fetch again (status snapshots,
 * Logbooks lists, page thumbnails and page images), never the outbox, held uploads or document copies. [keep] protects
 * files that are still needed (a thumbnail whose page hasn't uploaded). The page-image cache (NAT-09) adds its folder
 * to [roots]; its own LRU may replace [trimTo].
 */
class DiskCache(private val roots: List<File>, private val keep: (File) -> Boolean = { false }) {
    private fun files(): List<File> = roots.flatMap { r -> r.walkTopDown().filter { it.isFile && !it.name.endsWith(".tmp") && !keep(it) }.toList() }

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
