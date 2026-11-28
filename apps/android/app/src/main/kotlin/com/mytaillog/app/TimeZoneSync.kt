package com.mytaillog.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import io.ktor.client.HttpClient
import io.ktor.client.request.bearerAuth
import io.ktor.client.request.header
import io.ktor.client.request.patch
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.contentType
import io.ktor.http.isSuccess
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.time.ZoneId

// The account's time zone (14-decisions.md K4): profile.time_zone is the phone's IANA zone, captured automatically and
// used on the server for "today", quiet hours, "Remind me Friday" and the digest. UTC there when it is unknown.

private val ZONE_NAME = Regex("^[A-Za-z][A-Za-z0-9_+\\-]*(/[A-Za-z0-9_+\\-]+)*$")

/**
 * The device zone as profile.time_zone stores it, or null when it is not an IANA name the server can use: a custom
 * offset such as "GMT+05:30" is left out, so the server keeps its last value (or UTC) rather than failing on it.
 * The column allows 1-64 characters (migration 0079).
 */
fun profileTimeZone(id: String?): String? = id?.trim()?.takeIf { it.length in 1..64 && ZONE_NAME.matches(it) }

/** The PATCH body: only the time zone column, which the authenticated role may update on its own row. */
fun timeZoneBody(zone: String): JsonObject = buildJsonObject { put("time_zone", zone) }

/** profile through PostgREST, as the web writes its profile columns: the column grant and own-row RLS are the guard. */
class ProfileApi(
    private val http: HttpClient,
    private val supabaseUrl: String,
    private val supabaseKey: String,
    private val accessToken: suspend () -> String,
) {
    /**
     * Asks for the updated row back: PostgREST answers 2xx even when the filter or RLS matched nothing (no profile
     * row, or a token for another user), and that must not count as saved.
     */
    suspend fun saveTimeZone(userId: String, zone: String) {
        val r = http.patch("${supabaseUrl.trimEnd('/')}/rest/v1/profile?id=eq.$userId&select=id") {
            header("apikey", supabaseKey); bearerAuth(accessToken()); header("Prefer", "return=representation")
            contentType(ContentType.Application.Json); setBody(timeZoneBody(zone).toString())
        }
        if (!r.status.isSuccess()) throw UploadHttpException(r.status.value, "The time zone wasn't saved (${r.status.value}).")
        val rows = runCatching { Json.parseToJsonElement(r.bodyAsText()) as? JsonArray }.getOrNull()
        if (rows.isNullOrEmpty()) throw UploadHttpException(r.status.value, "The time zone wasn't saved (no profile row).")
    }
}

/**
 * Sends the phone's zone once per launch and sign-in, then again only when it changes. A failure is not remembered
 * as sent, so the next foreground or zone change tries again. One send at a time.
 */
class TimeZoneSync(private val save: suspend (userId: String, zone: String) -> Unit) {
    private val sending = Mutex() // held across the network call; forget() never waits on it
    private val state = Any() // guards sent and generation, never held across a suspension
    private var sent: Pair<String, String>? = null
    private var generation = 0L

    /** True when [deviceZone] was sent for [userId]. */
    suspend fun sync(userId: String, deviceZone: String?): Boolean = sending.withLock {
        val zone = profileTimeZone(deviceZone) ?: return@withLock false
        val asked = synchronized(state) { if (sent == userId to zone) return@withLock false; generation }
        try {
            save(userId, zone)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return@withLock false // offline or refused: tried again on the next foreground
        }
        // A sign-out while this was in flight wins: the next sign-in sends again.
        synchronized(state) { if (generation == asked) sent = userId to zone }
        true
    }

    /** Sign-out: the next sign-in sends again, even for the same account in the same zone. Doesn't wait for a send. */
    fun forget() {
        synchronized(state) { generation++; sent = null }
    }
}

/**
 * profile.time_zone follows this phone while [userId] is signed in (K4): on every return to the foreground (the first
 * is sign-in or launch; [TimeZoneSync] skips a zone already sent) and at once when the system zone changes.
 */
@Composable
fun FollowTimeZone(
    userId: String,
    sync: suspend (userId: String, zone: String?) -> Unit,
    deviceZone: () -> String = { ZoneId.systemDefault().id },
) {
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val send by rememberUpdatedState(sync)
    val zone by rememberUpdatedState(deviceZone)
    LaunchedEffect(userId, lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { send(userId, zone()) }
    }
    DisposableEffect(userId, context) {
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(c: Context, intent: Intent) {
                // Intent.EXTRA_TIMEZONE ("time-zone") is public from API 30; the system sends it on 29 too.
                val changed = intent.getStringExtra("time-zone") ?: zone()
                scope.launch { send(userId, changed) }
            }
        }
        ContextCompat.registerReceiver(context, receiver, IntentFilter(Intent.ACTION_TIMEZONE_CHANGED), ContextCompat.RECEIVER_NOT_EXPORTED)
        onDispose { context.unregisterReceiver(receiver) }
    }
}
