package com.mytaillog.app

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.pm.ServiceInfo
import androidx.core.app.NotificationCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.ForegroundInfo
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import com.mytaillog.core.db.CacheSettings
import com.mytaillog.core.db.CachedImage
import com.mytaillog.core.db.MirrorPage
import com.mytaillog.core.db.MirrorStore
import com.mytaillog.core.db.PageCacheIndex
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

/**
 * The cache ceiling and "Keep a full offline copy" as this phone stores them (05 §7.3, 14 D14). Settings (M-SYS-02)
 * writes them through the setters; until it has, the ceiling is 1 GB and no aircraft keeps a full copy.
 */
class PrefsCacheSettings(context: Context) : CacheSettings {
    private val prefs = context.getSharedPreferences("offline_cache", Context.MODE_PRIVATE)

    override val ceilingBytes: Long?
        get() = when (val v = prefs.getLong(CEILING, PageCacheIndex.DEFAULT_CEILING)) { NO_LIMIT -> null; else -> v }

    override fun fullOfflineCopy(aircraftId: String): Boolean = prefs.getBoolean("$FULL$aircraftId", false)

    fun setCeiling(bytes: Long?) = prefs.edit().putLong(CEILING, bytes ?: NO_LIMIT).apply()

    fun setFullOfflineCopy(aircraftId: String, on: Boolean) = prefs.edit().putBoolean("$FULL$aircraftId", on).apply()

    private companion object {
        const val CEILING = "ceiling_bytes"
        const val FULL = "full_copy."
        const val NO_LIMIT = -1L
    }
}

/**
 * Page thumbnails and page images on disk for offline (05 §7.1, §7.3): `filesDir/{userId}/cache/thumbs` and
 * `cache/pages` (in filesDir, so the OS does not purge them), named and evicted by the core's [PageCacheIndex].
 * A view moves the file's modification time, so least-recently-viewed order survives a restart. [pinned] names the
 * pages never evicted: those cited by what is due, and every page of an aircraft kept as a full offline copy.
 */
class PageImageCache(
    val root: File,
    private val settings: CacheSettings,
    private val pinned: () -> Set<String>,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val thumbs = File(root, PageCacheIndex.THUMBS_DIR).apply { mkdirs() }
    private val pages = File(root, PageCacheIndex.PAGES_DIR).apply { mkdirs() }
    private val index = PageCacheIndex()
    private val lock = Any()

    init {
        scan(thumbs, thumb = true)
        scan(pages, thumb = false)
    }

    private fun scan(dir: File, thumb: Boolean) {
        for (f in dir.listFiles().orEmpty()) {
            val image = PageCacheIndex.parse(f.name, thumb, f.length(), f.lastModified())
            // A write the app died during; other names (the capture's own `{pageId}.jpg` thumbnails) are not this cache's.
            if (image == null) { if (f.name.endsWith(PART) && '@' in f.name) f.delete(); continue }
            index.found(image)?.let { File(dir, it).delete() }
        }
    }

    private fun dir(thumb: Boolean) = if (thumb) thumbs else pages
    private fun file(image: CachedImage) = File(dir(image.thumb), image.fileName)

    /**
     * The page image: the copy on this phone when it is the current [version] (or no version is known), else fetched
     * and kept. Offline (the fetch fails) an older copy still shows. Null when there is neither.
     */
    suspend fun image(pageId: String, thumb: Boolean, version: String?, fetch: suspend () -> ByteArray): ByteArray? = withContext(Dispatchers.IO) {
        val held = synchronized(lock) { index.lookup(pageId, thumb) }
        if (held != null && (version == null || held.version == PageCacheIndex.versionTag(version))) {
            read(held)?.let { return@withContext it }
        }
        try {
            fetch().also { store(pageId, thumb, version, it) }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            held?.let(::read)
        }
    }

    /** Whether the current [version] of a page is on this phone (the offline copy skips it). */
    fun has(pageId: String, thumb: Boolean, version: String?): Boolean = synchronized(lock) {
        val held = index.lookup(pageId, thumb) ?: return false
        version == null || held.version == PageCacheIndex.versionTag(version)
    }

    private fun read(image: CachedImage): ByteArray? {
        val f = file(image)
        if (!f.isFile) { synchronized(lock) { index.remove(image.pageId, image.thumb) }; return null }
        val at = now()
        f.setLastModified(at)
        synchronized(lock) { index.touch(image.pageId, image.thumb, at) }
        return runCatching { f.readBytes() }.getOrNull()
    }

    /**
     * Keep fetched bytes (written whole, then renamed, so a kill never leaves half an image), then trim. Each write has
     * its own temp file, so the screen and the worker fetching the same page at once never write into each other. A
     * batch passes [trimNow] false and trims once at the end.
     */
    fun store(pageId: String, thumb: Boolean, version: String?, bytes: ByteArray, trimNow: Boolean = true) {
        val image = CachedImage(pageId, thumb, PageCacheIndex.versionTag(version), bytes.size.toLong(), now())
        val target = file(image)
        val tmp = File(target.path + "." + java.util.UUID.randomUUID() + PART)
        tmp.writeBytes(bytes)
        if (!tmp.renameTo(target)) { target.delete(); if (!tmp.renameTo(target)) tmp.delete() }
        target.setLastModified(image.lastUsed)
        val replaced = synchronized(lock) { index.put(image) }
        replaced?.let { File(dir(thumb), it).delete() }
        if (!thumb && trimNow) trim()
    }

    /** Over the ceiling: least recently viewed unpinned page images go. Returns the page ids removed. */
    fun trim(): List<String> {
        val ceiling = settings.ceilingBytes
        if (!synchronized(lock) { index.mayExceed(ceiling) }) return emptyList() // under the ceiling: no mirror scan
        val keep = pinned()
        val gone = synchronized(lock) { index.evict(keep, ceiling) }
        gone.forEach { file(it).delete() }
        return gone.map { it.pageId }
    }

    /**
     * Thumbnails and page images of pages the mirror no longer holds go (the aircraft was removed, access ended or it
     * was transferred), so they don't stay on the phone until sign-out. [mirrored] is every page id in the mirror after
     * a pull. Returns how many files went.
     */
    fun dropUnmirrored(mirrored: Set<String>): Int {
        val gone = synchronized(lock) { index.orphans(mirrored) }
        gone.forEach { file(it).delete() }
        return gone.size
    }

    /** "Clear cached pages" (M-SYS-02): unpinned page images go; thumbnails and pinned pages stay. */
    fun clearUnpinned(): Int {
        val keep = pinned()
        val gone = synchronized(lock) { index.clearUnpinned(keep) }
        gone.forEach { file(it).delete() }
        return gone.size
    }

    /** The Settings readout's numbers: (page images, thumbnails) in bytes. */
    fun usage(): Pair<Long, Long> = synchronized(lock) { index.pageBytes() to index.thumbBytes() }

    private companion object {
        const val PART = ".part"
    }
}

/** What the offline copy fetches, thumbnails first (05 §7.3): one (page, thumb) per image. */
fun offlineCopyPlan(
    pages: List<MirrorPage>,
    cache: PageImageCache,
    cited: Set<String>,
    settings: CacheSettings,
    full: Boolean,
): List<Pair<MirrorPage, Boolean>> {
    val thumbs = pages.filter { !cache.has(it.id, thumb = true, it.version) }.map { it to true }
    val images = pages.filter { p ->
        (p.id in cited || (full && settings.fullOfflineCopy(p.aircraftId))) && !cache.has(p.id, thumb = false, p.version)
    }.map { it to false }
    return thumbs + images
}

/** Pages never evicted: cited by what is due, or of an aircraft kept as a full offline copy. */
fun pinnedPages(pages: List<MirrorPage>, cited: Set<String>, settings: CacheSettings): Set<String> =
    cited + pages.filter { settings.fullOfflineCopy(it.aircraftId) }.map { it.id }

/** The page cache's pinned set read from the mirror (what MyTailLogApp.pageCache wires in); empty if it can't be read. */
fun mirrorPinned(mirror: MirrorStore, settings: CacheSettings): Set<String> =
    runCatching { pinnedPages(mirror.mirrorPages(), mirror.citedPageIds(), settings) }.getOrDefault(emptySet())

/**
 * Fetches [plan] into [cache], one image at a time; a failed image is skipped (the next run tries again).
 * Returns how many were saved. [progress] gets (done, total) after each. It does not trim: the caller trims once.
 */
suspend fun runOfflineCopy(
    plan: List<Pair<MirrorPage, Boolean>>,
    cache: PageImageCache,
    fetch: suspend (pageId: String, thumb: Boolean) -> ByteArray,
    progress: suspend (Int, Int) -> Unit = { _, _ -> },
): Int {
    var saved = 0
    plan.forEachIndexed { i, (page, thumb) ->
        try {
            cache.store(page.id, thumb, page.version, fetch(page.id, thumb), trimNow = false)
            saved++
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Signal dropped or the page went away: the next run picks it up.
        }
        progress(i + 1, plan.size)
    }
    return saved
}

/**
 * Whether the full copy's progress notice is worth updating: every 10 images or once a second, and at the end, not
 * after every image.
 */
fun progressDue(done: Int, total: Int, shownDone: Int, shownAtMs: Long, nowMs: Long): Boolean =
    shownAtMs == 0L || done >= total || done - shownDone >= 10 || nowMs - shownAtMs >= 1_000

/**
 * Thumbnail backfill after each pull, cited pages, and "Keep a full offline copy" (05 §7.3, §9): one job. The
 * backfill needs only a network; the full copy waits for an unmetered network and a charger and shows progress
 * ("Saving pages for offline: 212 of 412").
 */
class OfflineCopyWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val app = applicationContext as? MyTailLogApp ?: return Result.success()
        val store = app.currentOffline() ?: return Result.success()
        if (store.isClosing) return Result.success()
        val full = inputData.getBoolean(FULL, false)
        val cache = app.pageCache(store)
        val pages = withContext(Dispatchers.IO) { store.mirror.mirrorPages() }
        // Scheduled after a completed pull, so the mirror is current: pages it no longer holds lose their images.
        withContext(Dispatchers.IO) { cache.dropUnmirrored(pages.mapTo(HashSet()) { it.id }) }
        val cited = withContext(Dispatchers.IO) { store.mirror.citedPageIds() }
        val plan = offlineCopyPlan(pages, cache, cited, app.cacheSettings, full)
        if (plan.isEmpty()) return Result.success()
        var shownDone = 0
        var shownAt = 0L
        runOfflineCopy(plan, cache, app.booksApi::pageImage) { done, total ->
            val at = System.currentTimeMillis()
            if (full && progressDue(done, total, shownDone, shownAt, at)) {
                shownDone = done; shownAt = at
                runCatching { setForeground(info(done, total)) }
            }
        }
        cache.trim()
        return Result.success()
    }

    private fun info(done: Int, total: Int): ForegroundInfo {
        val nm = applicationContext.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, applicationContext.getString(R.string.offline_copy_channel), NotificationManager.IMPORTANCE_LOW))
        val note = NotificationCompat.Builder(applicationContext, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setContentTitle(applicationContext.getString(R.string.offline_copy_progress, done, total))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setProgress(total, done, false)
            .build()
        return ForegroundInfo(NOTE_ID, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
    }

    companion object {
        private const val FULL = "full"
        private const val BACKFILL = "offline-backfill"
        private const val COPY = "offline-copy"
        private const val CHANNEL = "offline_copy"
        private const val NOTE_ID = 7343

        /** After each pull: thumbnails and cited pages (any network); the full copy too when an aircraft keeps one. */
        fun schedule(context: Context, fullCopy: Boolean) {
            val wm = WorkManager.getInstance(context)
            wm.enqueueUniqueWork(BACKFILL, ExistingWorkPolicy.KEEP, request(full = false))
            if (fullCopy) wm.enqueueUniqueWork(COPY, ExistingWorkPolicy.KEEP, request(full = true))
        }

        internal fun request(full: Boolean) = OneTimeWorkRequestBuilder<OfflineCopyWorker>()
            .setConstraints(constraints(full))
            .setInputData(workDataOf(FULL to full))
            .build()

        /** The full copy: unmetered and charging (05 §7.3); the backfill: any network. */
        internal fun constraints(full: Boolean): Constraints = Constraints.Builder()
            .setRequiredNetworkType(if (full) NetworkType.UNMETERED else NetworkType.CONNECTED)
            .setRequiresCharging(full)
            .build()

        fun cancel(context: Context) {
            WorkManager.getInstance(context).cancelUniqueWork(BACKFILL)
            WorkManager.getInstance(context).cancelUniqueWork(COPY)
        }
    }
}
