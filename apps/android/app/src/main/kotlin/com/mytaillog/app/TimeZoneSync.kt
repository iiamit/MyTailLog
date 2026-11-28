package com.mytaillog.app

import io.ktor.client.HttpClient
import io.ktor.client.request.bearerAuth
import io.ktor.client.request.header
import io.ktor.client.request.patch
import io.ktor.client.request.setBody
import io.ktor.http.ContentType
import io.ktor.http.contentType
import io.ktor.http.isSuccess
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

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
    suspend fun saveTimeZone(userId: String, zone: String) {
        val r = http.patch("${supabaseUrl.trimEnd('/')}/rest/v1/profile?id=eq.$userId") {
            header("apikey", supabaseKey); bearerAuth(accessToken()); header("Prefer", "return=minimal")
            contentType(ContentType.Application.Json); setBody(timeZoneBody(zone).toString())
        }
        if (!r.status.isSuccess()) throw UploadHttpException(r.status.value, "The time zone wasn't saved (${r.status.value}).")
    }
}

/**
 * Sends the phone's zone once per launch and sign-in, then again only when it changes. A failure is not remembered
 * as sent, so the next foreground or zone change tries again. One send at a time.
 */
class TimeZoneSync(private val save: suspend (userId: String, zone: String) -> Unit) {
    private val lock = Mutex()
    private var sent: Pair<String, String>? = null

    /** True when [deviceZone] was sent for [userId]. */
    suspend fun sync(userId: String, deviceZone: String?): Boolean = lock.withLock {
        val zone = profileTimeZone(deviceZone) ?: return@withLock false
        if (sent == userId to zone) return@withLock false
        try {
            save(userId, zone)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return@withLock false // offline or refused: tried again on the next foreground
        }
        sent = userId to zone
        true
    }

    /** Sign-out: the next sign-in sends again, even for the same account in the same zone. */
    suspend fun forget() = lock.withLock { sent = null }
}
