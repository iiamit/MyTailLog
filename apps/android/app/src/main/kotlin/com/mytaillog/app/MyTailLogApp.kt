package com.mytaillog.app

import android.app.Application
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import app.cash.sqldelight.driver.android.AndroidSqliteDriver
import com.mytaillog.core.api.AccountApi
import com.mytaillog.core.api.AuthApi
import com.mytaillog.core.api.BooksApi
import com.mytaillog.core.api.HttpSyncApi
import com.mytaillog.core.api.StatusApi
import com.mytaillog.core.api.createHttpClient
import com.mytaillog.core.db.MIRROR_DB
import com.mytaillog.core.db.OUTBOX_DB
import com.mytaillog.core.db.mirror.MirrorDatabase
import com.mytaillog.core.db.outbox.OutboxDatabase
import androidx.core.content.pm.ShortcutManagerCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.withContext
import kotlinx.coroutines.flow.first
import java.io.File

class MyTailLogApp : Application() {
    val http by lazy { createHttpClient() }
    val account by lazy { Account(AuthApi(http, BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_KEY), SessionStore(this)) }
    private val token: suspend () -> String = { account.accessToken() ?: error("Signed out") }
    val statusApi by lazy { StatusApi(http, BuildConfig.API_URL, BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_KEY, token) }
    val hangarApi by lazy { com.mytaillog.core.api.HangarApi(http, BuildConfig.API_URL, token) }
    val booksApi by lazy { BooksApi(http, BuildConfig.API_URL, BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_KEY, token) }
    val syncApi by lazy { HttpSyncApi(http, BuildConfig.API_URL, token) }
    val captureApi by lazy { CaptureApi(http, BuildConfig.API_URL, token) }
    val recordsApi by lazy { RecordsApi(http, BuildConfig.API_URL, BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_KEY, token) }
    val notifyApi by lazy { NotifyApi(http, BuildConfig.API_URL, token) }
    /** POST /api/account/delete (05 §8.6, NAT-01). */
    val aiConsentApi by lazy { AiConsentApi(http, BuildConfig.API_URL, token) }
    val accountApi by lazy { AccountApi(http, BuildConfig.API_URL, token) }
    /**
     * This phone's Settings choices (06 M-SYS-02): appearance and the page cache limit. The limit is written through to
     * [cacheSettings], so the page image cache (05 §7.3) and Settings never disagree.
     */
    val settings by lazy {
        AppSettings(getSharedPreferences("settings", MODE_PRIVATE)) { cacheSettings.setCeiling(it) }
            .also { cacheSettings.setCeiling(it.cacheCeiling.value.bytes) }
    }
    /** Ask (06 M-ASK-01) through the web's Ask route. */
    val askApi by lazy { com.mytaillog.core.api.AskApi(http, BuildConfig.API_URL, token) }
    /** The page cache's ceiling and full-copy switches (05 §7.3); Settings writes them. */
    val cacheSettings by lazy { PrefsCacheSettings(this) }
    /** profile.time_zone follows this phone's zone (14-decisions.md K4). */
    val timeZone by lazy { TimeZoneSync(ProfileApi(http, BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_KEY, token)::saveTimeZone) }
    /** GRO-12: the Play campaign this install came from, sent once after the first sign-in (InstallSource.kt). */
    val installSource by lazy {
        val api = com.mytaillog.core.api.InstallSourceApi(http, BuildConfig.API_URL, token)
        InstallSourceSync(PrefsInstallSourceMarker(getSharedPreferences("install_source", MODE_PRIVATE)), { readPlayReferrer(this) }) { api.send("play", it) }
    }

    /** Work that outlives a screen: push registration from the FCM service, widget refreshes. */
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    /** Whether the phone has a network (06 §1.3 "offline"). */
    val online = MutableStateFlow(true)

    private var offline: OfflineStore? = null
    private val storeLock = Mutex()

    override fun onCreate() {
        super.onCreate()
        // Reading progress polls only while the app is on screen (ReadingWorker, NAT-13).
        registerActivityLifecycleCallbacks(AppForeground)
        val cm = getSystemService(ConnectivityManager::class.java) ?: return
        online.value = cm.getNetworkCapabilities(cm.activeNetwork)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
        cm.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) { setOnline(true) }
            override fun onLost(network: Network) { setOnline(false) }
        })
    }

    private fun setOnline(v: Boolean) {
        online.value = v
        offline?.let { it.setOnline(v); if (v) SyncWorker.now(this) } // reconnect: blobs, then the outbox (07 B-OFFLINE)
    }

    /** The signed-in user's store: `filesDir/{userId}` with mirror.db and outbox.db (05 §6.2, §7.1). */
    suspend fun offline(userId: String): OfflineStore = storeLock.withLock {
        offline?.takeIf { it.userId == userId }?.let { return@withLock it }
        offline?.close()
        val dir = File(filesDir, userId).apply { mkdirs() }
        val mirror = AndroidSqliteDriver(MirrorDatabase.Schema, this, File(dir, MIRROR_DB).path)
        val outbox = AndroidSqliteDriver(OutboxDatabase.Schema, this, File(dir, OUTBOX_DB).path)
        OfflineStore(userId, dir, mirror, outbox, syncApi, captureApi, records = recordsApi, appVersion = BuildConfig.VERSION_NAME).also {
            it.setOnline(online.value)
            // Trims and "Clear cached pages" go through the pin-aware page cache, held to the Settings limit (cacheSettings).
            it.pageImages = pageCache(it)
            // Unsent work the previous (Capacitor) version left: the notice, or the end of an import (05 §29.3).
            it.legacy = LegacyImportFlow(it, LegacyCapacitorFiles.of(this), sessions = LegacyCapacitorSession.of(this)::read)
                .also { flow -> runCatching { withContext(Dispatchers.IO) { flow.check() } } }
            offline = it
        }
    }

    private var cache: PageImageCache? = null

    /** The signed-in user's page images on disk (05 §7.1): `filesDir/{userId}/cache`. */
    @Synchronized
    fun pageCache(store: OfflineStore): PageImageCache {
        val root = File(store.dir, "cache")
        cache?.takeIf { it.root == root }?.let { return it }
        return PageImageCache(root, cacheSettings, pinned = { mirrorPinned(store.mirror, cacheSettings) }).also { cache = it }
    }

    suspend fun currentOffline(): OfflineStore? = account.session.first()?.user?.id?.let { offline(it) }

    /** Sign-out deletes the user's directory: mirror, outbox, held pages and cached copies (05 §7.1). */
    suspend fun forget(userId: String) = withContext(NonCancellable) { storeLock.withLock {
        SyncWorker.cancel(this@MyTailLogApp)
        OfflineCopyWorker.cancel(this@MyTailLogApp)
        cache = null
        if (offline?.userId == userId) { offline?.close(); offline = null }
        wipeUserFiles(filesDir, cacheDir, userId)
        // Work imported from the previous version went with the outbox, as the old app's own sign-out discarded it.
        LegacyCapacitorFiles.of(this@MyTailLogApp).let { old -> if (old.manifest()?.userId == userId) { old.delete(); old.manifestFile.delete() } }
        // Widgets and launcher shortcuts name the aircraft; they go with the account (05 §8.6).
        WidgetData.clear(this@MyTailLogApp)
        ShortcutManagerCompat.removeAllDynamicShortcuts(this@MyTailLogApp)
        scope.launch { refreshWidgets(this@MyTailLogApp) }
    } }
}

/**
 * The files sign-out deletes (05 §7.1, §26): the user's directory (mirror, outbox, held pages, cached copies) and the
 * copies made for a share sheet under cache/share, the FileProvider root, which hold documents and packets.
 */
internal fun wipeUserFiles(filesDir: File, cacheDir: File, userId: String) {
    File(filesDir, userId).deleteRecursively()
    File(cacheDir, SHARE_CACHE_DIR).deleteRecursively()
}
