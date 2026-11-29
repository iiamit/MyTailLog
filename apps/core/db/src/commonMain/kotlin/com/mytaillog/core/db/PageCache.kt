package com.mytaillog.core.db

/**
 * The cache ceiling the owner picks in Settings (05 §7.3, 14 D14): 500 MB, 1 GB (the default), 2 GB or No limit.
 * Settings owns the choice; the page cache only reads it, through this interface, so the two can ship apart.
 */
interface CacheSettings {
    /** Bytes of unpinned page images allowed on the phone; null is "No limit". */
    val ceilingBytes: Long?

    /** "Keep a full offline copy" for this aircraft: every page image, not only the ones viewed. */
    fun fullOfflineCopy(aircraftId: String): Boolean
}

/** The defaults until Settings stores a choice: 1 GB, no full offline copy. */
object DefaultCacheSettings : CacheSettings {
    override val ceilingBytes: Long? = PageCacheIndex.DEFAULT_CEILING
    override fun fullOfflineCopy(aircraftId: String) = false
}

/** One image file in the cache: a page's thumbnail (400px) or its full image (2000px) at one version. */
data class CachedImage(val pageId: String, val thumb: Boolean, val version: String, val bytes: Long, val lastUsed: Long) {
    val fileName: String get() = PageCacheIndex.fileName(pageId, thumb, version)
}

/**
 * The bookkeeping of the offline page-image cache (05 §7.1, §7.3), shared by both apps; the apps do the file IO.
 *
 * Files live in `Cache/thumbs` and `Cache/pages` (iOS) or `cache/thumbs` and `cache/pages` under `filesDir` (Android),
 * named `{pageId}@{version}.jpg`, the version being the page row's `updated_at` reduced to its digits, so a rotated or
 * re-scanned page is fetched again while the old copy still serves offline. `lastUsed` is the file's modification
 * time, which the app moves on every view, so "least recently viewed" survives a restart.
 *
 * Rules (05 §7.3): thumbnails are always kept and never count against the ceiling; pinned pages (cited by what is
 * due) are never evicted; over the ceiling the least recently viewed unpinned page images go first; if pinned pages
 * alone exceed the ceiling they stay.
 */
class PageCacheIndex(files: List<CachedImage> = emptyList()) {
    private val byKey = mutableMapOf<String, CachedImage>()

    init {
        for (f in files) found(f)
    }

    /** The newest copy held of a page (any version), or null. A different version than asked still shows offline. */
    fun lookup(pageId: String, thumb: Boolean): CachedImage? = byKey[key(pageId, thumb)]

    /** True when the copy held is the [version] the server has now. */
    fun isCurrent(pageId: String, thumb: Boolean, version: String?): Boolean =
        lookup(pageId, thumb)?.version == versionTag(version)

    /**
     * Record a file the app wrote (it was just fetched, so it is the current version). Returns the file name of the
     * copy it replaces (an older version), which the app deletes, or null.
     */
    fun put(image: CachedImage): String? {
        val k = key(image.pageId, image.thumb)
        val old = byKey.put(k, image)
        return old?.takeIf { it.version != image.version }?.fileName
    }

    /**
     * Record a file found on disk at start. Two versions of one page (the app died between writing the new one and
     * deleting the old): the one viewed or written last stays. Returns the file name to delete, or null.
     */
    fun found(image: CachedImage): String? {
        val k = key(image.pageId, image.thumb)
        val old = byKey[k]
        if (old != null && old.version != image.version && old.lastUsed >= image.lastUsed) return image.fileName
        byKey[k] = image
        return old?.takeIf { it.version != image.version }?.fileName
    }

    /** A view moves the image to the front of the LRU order. */
    fun touch(pageId: String, thumb: Boolean, at: Long) {
        val k = key(pageId, thumb)
        byKey[k]?.let { byKey[k] = it.copy(lastUsed = at) }
    }

    fun remove(pageId: String, thumb: Boolean): CachedImage? = byKey.remove(key(pageId, thumb))

    fun all(): List<CachedImage> = byKey.values.toList()

    /** Bytes of full page images (thumbnails excluded), pinned or not: the Settings readout's "pages". */
    fun pageBytes(): Long = byKey.values.filter { !it.thumb }.sumOf { it.bytes }

    fun thumbBytes(): Long = byKey.values.filter { it.thumb }.sumOf { it.bytes }

    /**
     * True when page images could be over [ceiling] (null: no limit). Unpinned bytes never exceed [pageBytes], so a
     * false here means nothing would be evicted: the apps check it before working out what is pinned, which reads the
     * whole mirror, so storing a page under the ceiling costs no mirror scan.
     */
    fun mayExceed(ceiling: Long?): Boolean = ceiling != null && pageBytes() > ceiling

    /** Pages with no thumbnail on the phone yet: what the backfill after a pull fetches. */
    fun missingThumbs(pageIds: Collection<String>): List<String> = pageIds.filter { lookup(it, thumb = true) == null }

    /**
     * The full page images to delete so unpinned page images fit [ceiling] bytes (null: no limit), least recently
     * viewed first. Thumbnails and [pinned] pages are never chosen. The chosen entries leave the index; the app
     * deletes their files.
     */
    fun evict(pinned: Set<String>, ceiling: Long?): List<CachedImage> {
        val out = evictions(byKey.values, pinned, ceiling)
        for (e in out) byKey.remove(key(e.pageId, e.thumb))
        return out
    }

    /**
     * Thumbnails and page images of pages the mirror no longer holds (05 §7.3): the aircraft was removed, access
     * ended or it was transferred. Run after a pull with every page id the mirror has; the chosen entries leave the
     * index and the app deletes their files. Pinning doesn't protect them: a page you can no longer read is gone.
     */
    fun orphans(mirrored: Set<String>): List<CachedImage> {
        val out = byKey.values.filter { it.pageId !in mirrored }
        for (e in out) byKey.remove(key(e.pageId, e.thumb))
        return out
    }

    /** "Clear cached pages" (M-SYS-02): every unpinned page image goes; thumbnails and pinned pages stay. */
    fun clearUnpinned(pinned: Set<String>): List<CachedImage> = evict(pinned, 0)

    companion object {
        const val DEFAULT_CEILING: Long = 1L shl 30 // 1 GB (14 D14)
        const val THUMBS_DIR = "thumbs"
        const val PAGES_DIR = "pages"

        /** The ceiling choices Settings offers (05 §7.3), in bytes; null is No limit. */
        val CEILING_CHOICES: List<Long?> = listOf(500L * 1024 * 1024, DEFAULT_CEILING, 2L shl 30, null)

        private fun key(pageId: String, thumb: Boolean) = if (thumb) "t:$pageId" else "p:$pageId"

        /** `2026-11-18T10:00:00.123+00:00` → `20261118100000123000`; a page with no stamp is version `0`. */
        fun versionTag(version: String?): String = version?.filter { it in '0'..'9' }?.ifEmpty { null } ?: "0"

        fun fileName(pageId: String, thumb: Boolean, version: String): String = "$pageId@${versionTag(version)}.jpg"

        /** A file found in the thumbs or pages folder, back to its page and version; null for anything else (a temp file). */
        fun parse(name: String, thumb: Boolean, bytes: Long, lastUsed: Long): CachedImage? {
            if (!name.endsWith(".jpg")) return null
            val stem = name.removeSuffix(".jpg")
            val at = stem.lastIndexOf('@')
            if (at <= 0 || at == stem.length - 1) return null
            val pageId = stem.substring(0, at)
            val version = stem.substring(at + 1)
            if (!version.all { it in '0'..'9' } || pageId.any { it == '/' || it == '\\' }) return null
            return CachedImage(pageId, thumb, version, bytes, lastUsed)
        }

        /** The eviction rule on its own (see [evict]). */
        fun evictions(files: Collection<CachedImage>, pinned: Set<String>, ceiling: Long?): List<CachedImage> {
            if (ceiling == null) return emptyList()
            val candidates = files.filter { !it.thumb && it.pageId !in pinned }
            var total = candidates.sumOf { it.bytes }
            if (total <= ceiling) return emptyList()
            val out = mutableListOf<CachedImage>()
            for (f in candidates.sortedWith(compareBy<CachedImage> { it.lastUsed }.thenBy { it.pageId })) {
                if (total <= ceiling) break
                out += f
                total -= f.bytes
            }
            return out
        }
    }
}
