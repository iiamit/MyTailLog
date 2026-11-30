package com.mytaillog.app

import android.Manifest
import android.app.Activity
import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequest
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import com.google.android.gms.tasks.Tasks
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import io.ktor.client.HttpClient
import io.ktor.client.request.bearerAuth
import io.ktor.client.request.delete
import io.ktor.client.request.get
import io.ktor.client.request.patch
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.contentType
import io.ktor.http.isSuccess
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.TimeUnit

// Notifications (05 §10, §12): channels, the reading-progress note, FCM registration and delivery, and the
// account routes they use. The server's endpoints are the web's (/api/push, /api/me/*). What a push carries and how it
// is drawn, with its actions: PushActions.kt.

object Channels {
    // The channel_id each push names in its data (apps/web lib/pushPayload.ts CHANNELS).
    const val DUE = "due"
    const val PAGES = "pages"
    const val READING = "reading"

    fun ensure(context: Context) {
        val nm = context.getSystemService(NotificationManager::class.java) ?: return
        nm.createNotificationChannels(
            listOf(
                NotificationChannel(DUE, context.getString(R.string.channel_due), NotificationManager.IMPORTANCE_DEFAULT),
                NotificationChannel(PAGES, context.getString(R.string.channel_pages), NotificationManager.IMPORTANCE_DEFAULT),
                NotificationChannel(READING, context.getString(R.string.channel_reading), NotificationManager.IMPORTANCE_LOW),
            ),
        )
    }
}

fun canNotify(context: Context) = Build.VERSION.SDK_INT < 33 ||
    ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

/** Device pref: the notification permission was asked at a scan, so a denial is never asked again (M-SYS-04). */
const val PREF_NOTIFY_ASKED = "notify_asked_at_scan"

/** Ask at the first scan on Android 13+ when notifications aren't allowed and this phone hasn't asked there before. */
fun askNotifyAtScan(sdk: Int, granted: Boolean, asked: Boolean) = sdk >= 33 && !granted && !asked

/** A device-local preference (not the account's): FCM token, this phone's reminders switch, reading progress. */
fun devicePrefs(context: Context) = context.getSharedPreferences("platform", Context.MODE_PRIVATE)

// ---------------------------------------------------------------------------------------------
// Reading progress (05 §12): one ongoing note per aircraft while pages are read, then "6 pages are read."

data class ReadingNote(val text: String, val read: Int, val total: Int, val done: Boolean)

private fun pages(n: Int) = if (n == 1) "1 page" else "$n pages"

/** The note's words for the batches uploaded from this phone (05 §12 table), or null when there is nothing to say. */
fun readingNote(batches: List<BatchProgress>): ReadingNote? {
    if (batches.isEmpty()) return null
    val total = batches.sumOf { maxOf(it.expected, it.uploaded) }
    val read = batches.sumOf { it.read }
    val active = batches.sumOf { it.queued + it.reading }
    val waiting = batches.sumOf { it.waitingAllowance }
    val look = batches.sumOf { it.needsLook }
    return when {
        active > 0 -> ReadingNote("Reading ${pages(total)} · $read of $total read", read, total, false)
        waiting > 0 -> ReadingNote("${pages(waiting)} ${if (waiting == 1) "waits" else "wait"} for tomorrow's reading allowance.", read, total, false)
        read > 0 -> {
            val needs = if (look > 0) " $look ${if (look == 1) "needs" else "need"} a look." else ""
            ReadingNote("${pages(read)} ${if (read == 1) "is" else "are"} read.$needs", read, total, true)
        }
        else -> null
    }
}

/**
 * One polling round's notes: each batch in its own slot, shared with the server's progress and "pages are read" pushes
 * (PushNotifier), so a batch never shows two notifications. A batch whose "pages are read" note already went up is
 * left alone. Returns whether any batch is still being read or waiting.
 */
fun showReadingRound(context: Context, aircraftId: String, tail: String?, batches: List<BatchProgress>): Boolean {
    var open = false
    for (b in batches) {
        val note = readingNote(listOf(b)) ?: continue
        if (PushNotifier.isDone(context, b.id)) continue
        val tag = PushNotifier.readingTag(b.id)
        val n = if (note.done) {
            PushNotifier.markDone(context, b.id)
            PushNotifier.doneNote(context, aircraftId, note.text, tail, appLink(aircraftId, "review"), b.needsLook, tag, PushNotifier.READING_ID)
        } else {
            open = true
            PushNotifier.progressNote(context, aircraftId, note.text, note.read, note.total, b.id)
        }
        try { NotificationManagerCompat.from(context).notify(tag, PushNotifier.READING_ID, n) } catch (_: SecurityException) {}
    }
    return open
}

/**
 * Follows the batches this phone uploaded while the app is on screen (05 §12), polling
 * GET /api/aircraft/{id}/reading-queue every 15 s. In the background the server's FCM progress and "pages are read"
 * pushes take over (PushNotifier), so this never starts a foreground service and stops once the app leaves the screen
 * (NAT-13). WorkManager stops a job at 10 minutes; nine is the most this polls.
 */
class ReadingWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val app = applicationContext as? MyTailLogApp ?: return Result.success()
        val aircraftId = inputData.getString(AIRCRAFT) ?: return Result.success()
        val batches = inputData.getStringArray(BATCHES)?.toSet().orEmpty()
        val tail = inputData.getString(TAIL)
        // A denied permission is respected: no note, and no reason to poll.
        if (!devicePrefs(app).getBoolean(PREF_READING, true) || !canNotify(app)) return Result.success()
        Channels.ensure(app)
        val until = System.currentTimeMillis() + TimeUnit.MINUTES.toMillis(9)
        while (AppForeground.visible && System.currentTimeMillis() < until) {
            val queue = try { app.captureApi.readingQueue(aircraftId) } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
            if (queue != null) {
                val mine = queue.batches.filter { it.id in batches }
                if (mine.isEmpty() || !showReadingRound(app, aircraftId, tail, mine)) break
            }
            delay(15_000)
        }
        return Result.success()
    }

    companion object {
        private const val AIRCRAFT = "aircraft"
        private const val BATCHES = "batches"
        private const val TAIL = "tail"
        const val PREF_READING = "reading_progress"

        /** After pages reach storage (SyncWorker): one job per aircraft, replaced by the newest upload. Not expedited: no foreground service. */
        fun start(context: Context, aircraftId: String, batches: List<String>, tail: String?) {
            if (!AppForeground.visible) return // in the background the server's pushes carry the progress
            WorkManager.getInstance(context).enqueueUniqueWork(uniqueName(aircraftId), ExistingWorkPolicy.REPLACE, request(aircraftId, batches, tail))
        }

        fun uniqueName(aircraftId: String) = "reading-$aircraftId"

        /** Plain work: never expedited, so WorkManager never needs a foreground service for it. */
        fun request(aircraftId: String, batches: List<String>, tail: String?): OneTimeWorkRequest =
            OneTimeWorkRequestBuilder<ReadingWorker>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setInputData(workDataOf(AIRCRAFT to aircraftId, BATCHES to batches.toTypedArray(), TAIL to tail))
                .build()
    }
}

/** Whether an activity of this app is on screen, counted from the activity lifecycle (MyTailLogApp registers it). */
object AppForeground : Application.ActivityLifecycleCallbacks {
    @Volatile private var started = 0
    val visible: Boolean get() = started > 0

    override fun onActivityStarted(activity: Activity) { started++ }
    override fun onActivityStopped(activity: Activity) { started = (started - 1).coerceAtLeast(0) }
    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}
    override fun onActivityResumed(activity: Activity) {}
    override fun onActivityPaused(activity: Activity) {}
    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
    override fun onActivityDestroyed(activity: Activity) {}
}

// ---------------------------------------------------------------------------------------------
// FCM (05 §10). Firebase is initialised by hand from BuildConfig so only messaging ships; no values, no FCM.

sealed interface PushState {
    data object Unknown : PushState
    data object Registered : PushState
    data object Off : PushState
    data object NotConfigured : PushState
    /**
     * POST /api/push answered 409 token_in_use: this phone's token is registered by another installation
     * (docs/mobile-and-sync.md). Not a failure: the account stays signed in and nothing retries until the next launch.
     */
    data object Elsewhere : PushState
    data class Failed(val reason: String) : PushState
}

/** POST /api/push's 409 token_in_use. Carries no token. */
class PushTokenInUse : Exception("This device is registered for notifications by another installation.")

object Push {
    const val PREF_ON = "push_on"
    private const val PREF_TOKEN = "push_token"
    val state = MutableStateFlow<PushState>(PushState.Unknown)

    private fun messaging(context: Context): FirebaseMessaging? {
        if (BuildConfig.FIREBASE_APP_ID.isBlank()) return null
        if (FirebaseApp.getApps(context).isEmpty()) {
            val options = FirebaseOptions.Builder()
                .setApplicationId(BuildConfig.FIREBASE_APP_ID)
                .setApiKey(BuildConfig.FIREBASE_API_KEY)
                .setProjectId(BuildConfig.FIREBASE_PROJECT_ID)
                .setGcmSenderId(BuildConfig.FIREBASE_SENDER_ID)
                .build()
            FirebaseApp.initializeApp(context, options)
        }
        return FirebaseMessaging.getInstance()
    }

    /** On sign-in and on every launch (a stale token is a reminder that silently stops arriving), unless turned off here. */
    suspend fun register(context: Context, api: NotifyApi, token: String? = null) {
        if (!devicePrefs(context).getBoolean(PREF_ON, true)) { state.value = PushState.Off; return }
        val t = try {
            val m = messaging(context) ?: return run { state.value = PushState.NotConfigured }
            token ?: withContext(Dispatchers.IO) { Tasks.await(m.token, 10, TimeUnit.SECONDS) }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            return run { state.value = PushState.Failed(e.message ?: e.javaClass.simpleName) }
        }
        send(context, api, t)
    }

    /**
     * One POST /api/push with this install's id (InstallationId). A 409 token_in_use is tried once per registration
     * (launch, sign-in, a new token), never in a loop; the token isn't kept, since it isn't this install's to unregister
     * at sign-out. There is no logcat in this app (MobileSecurityStaticTest): the state is the record.
     */
    internal suspend fun send(context: Context, api: NotifyApi, token: String) {
        state.value = try {
            val id = withContext(Dispatchers.IO) { InstallationId.get(context) }
            api.registerDevice(token, BuildConfig.VERSION_NAME, Locale.getDefault().toLanguageTag(), TimeZone.getDefault().id, id)
            devicePrefs(context).edit().putString(PREF_TOKEN, token).apply()
            PushState.Registered
        } catch (e: CancellationException) {
            throw e
        } catch (e: PushTokenInUse) {
            devicePrefs(context).edit().remove(PREF_TOKEN).apply()
            PushState.Elsewhere
        } catch (e: Exception) {
            PushState.Failed(e.message ?: e.javaClass.simpleName)
        }
    }

    /** Sign-out and "Reminders on this phone" off: this device only (06 M-SYS-05), with the owner's own session. */
    suspend fun unregister(context: Context, api: NotifyApi) {
        val prefs = devicePrefs(context)
        prefs.getString(PREF_TOKEN, null)?.let { t -> runCatching { api.unregisterDevice(t) } }
        prefs.edit().remove(PREF_TOKEN).apply()
        runCatching { messaging(context)?.let { m -> withContext(Dispatchers.IO) { Tasks.await(m.deleteToken(), 10, TimeUnit.SECONDS) } } }
        state.value = PushState.Off
    }
}

/**
 * Every push is a data message (apps/web lib/pushPayload.ts), delivered here in the foreground and the background
 * alike, so the app draws it with its channel and actions (PushActions.kt). A notification message from an older
 * server is drawn the same way from its title and body.
 */
class PushService : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        val app = application as MyTailLogApp
        app.scope.launch { if (app.account.accessToken() != null) Push.register(app, app.notifyApi, token) }
    }

    override fun onMessageReceived(message: RemoteMessage) {
        val data = message.data.toMutableMap()
        message.notification?.title?.let { data.putIfAbsent("title", it) }
        message.notification?.body?.let { data.putIfAbsent("body", it) }
        val app = application as? MyTailLogApp
        // The change behind a push (or a silent sync) is pulled now (05 §6.7).
        PushNotifier.show(this, data) { if (app != null) SyncWorker.now(app) }
    }
}

// ---------------------------------------------------------------------------------------------
// Account routes (09 §4.9): inbox, preferences, the test, and the device token.

data class InboxAction(val id: String, val label: String)

data class InboxItem(
    val id: String,
    val aircraftId: String?,
    val title: String,
    val body: String,
    val deepLink: String?,
    val actions: List<InboxAction>,
    val createdAt: String,
    val read: Boolean,
)

fun parseInbox(o: JsonObject): List<InboxItem> = o["items"]?.jsonArray.orEmpty().map { e ->
    val n = e.jsonObject
    fun s(k: String) = n[k]?.jsonPrimitive?.contentOrNull
    InboxItem(
        s("id")!!, s("aircraftId"), s("title") ?: "", s("body") ?: "", s("deepLink"),
        (n["actions"] as? JsonArray).orEmpty().mapNotNull { a ->
            val x = a as? JsonObject ?: return@mapNotNull null
            val id = x["id"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
            InboxAction(id, x["label"]?.jsonPrimitive?.contentOrNull ?: id)
        },
        s("createdAt") ?: "", s("readAt") != null,
    )
}

/** POST /api/me/reminders/test's answer: devices that took the push, and whether the email went. */
data class TestResult(val devices: Int, val email: Boolean)

class NotifyApi(private val http: HttpClient, private val baseUrl: String, private val accessToken: suspend () -> String) {
    private val root get() = baseUrl.trimEnd('/')

    suspend fun inbox(): List<InboxItem> = parseInbox(http.get("$root/api/me/notifications") { bearerAuth(accessToken()) }.json())

    suspend fun markRead(id: String) { post("$root/api/me/notifications/$id", buildJsonObject { put("read", true) }) }

    /** Runs a row action on the server; returns where to go next, if anywhere. */
    suspend fun act(id: String, actionId: String): String? =
        post("$root/api/me/notifications/$id/action", buildJsonObject { put("actionId", actionId) })["deepLink"]?.jsonPrimitive?.contentOrNull

    /** profile.preferences with `alerts` resolved over the defaults. */
    suspend fun preferences(): JsonObject = http.get("$root/api/me/preferences") { bearerAuth(accessToken()) }.json()

    /** Merged by the server per alerts key, so a phone change keeps the web's lead times. */
    suspend fun savePreferences(patch: JsonObject): JsonObject = http.patch("$root/api/me/preferences") {
        bearerAuth(accessToken()); contentType(ContentType.Application.Json); setBody(patch.toString())
    }.json()

    suspend fun test(): TestResult {
        val o = post("$root/api/me/reminders/test", JsonObject(emptyMap()))
        return TestResult(o["devices"]?.jsonPrimitive?.intOrNull ?: 0, o["email"]?.jsonPrimitive?.contentOrNull == "true")
    }

    /**
     * The full device record (05 §10.1): the server keeps the version, locale and IANA zone with the token, bound to
     * this install's id when sent. Throws PushTokenInUse on 409 token_in_use.
     */
    suspend fun registerDevice(
        token: String, appVersion: String? = null, locale: String? = null, timeZone: String? = null, installationId: String? = null,
    ) {
        val response = http.post("$root/api/push") {
            bearerAuth(accessToken()); contentType(ContentType.Application.Json)
            setBody(deviceRecord(token, appVersion, locale, timeZone, installationId).toString())
        }
        val text = response.bodyAsText()
        val o = runCatching { Json.parseToJsonElement(text).jsonObject }.getOrNull()
        if (response.status.value == 409 && o?.get("code")?.jsonPrimitive?.contentOrNull == "token_in_use") throw PushTokenInUse()
        if (!response.status.isSuccess()) {
            throw UploadHttpException(response.status.value, o?.get("error")?.jsonPrimitive?.contentOrNull ?: "The server refused it (${response.status.value}).")
        }
    }

    suspend fun unregisterDevice(token: String) {
        http.delete("$root/api/push") { bearerAuth(accessToken()); contentType(ContentType.Application.Json); setBody(device(token).toString()) }.json()
    }

    private fun device(token: String) = buildJsonObject { put("token", token); put("platform", "android") }

    private fun deviceRecord(token: String, appVersion: String?, locale: String?, timeZone: String?, installationId: String?) = buildJsonObject {
        put("token", token)
        put("platform", "android")
        installationId?.let { put("installation_id", it) }
        appVersion?.let { put("appVersion", it) }
        locale?.let { put("locale", it) }
        timeZone?.let { put("timeZone", it) }
    }

    private suspend fun post(url: String, body: JsonObject): JsonObject = http.post(url) {
        bearerAuth(accessToken()); contentType(ContentType.Application.Json); setBody(body.toString())
    }.json()

    private suspend fun HttpResponse.json(): JsonObject {
        val o = runCatching { Json.parseToJsonElement(bodyAsText()).jsonObject }.getOrNull()
        if (!status.isSuccess()) throw UploadHttpException(status.value, o?.get("error")?.jsonPrimitive?.contentOrNull ?: "The server refused it (${status.value}).")
        return o ?: JsonObject(emptyMap())
    }
}
