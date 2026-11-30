package com.mytaillog.app

import com.mytaillog.core.api.AircraftAccess
import com.mytaillog.core.api.AircraftRole
import com.mytaillog.core.api.AircraftSummary
import com.mytaillog.core.api.ApiHttpException
import com.mytaillog.core.api.HangarSummary
import com.mytaillog.core.api.decodeHangarSummary
import com.mytaillog.core.api.encodeHangarSummary
import com.mytaillog.core.api.StatusSnapshot
import com.mytaillog.core.domain.Mutation
import com.mytaillog.core.domain.due.StatusBody
import com.mytaillog.core.sync.RowRef
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.io.File

private val json = Json { ignoreUnknownKeys = true; explicitNulls = false }

/**
 * The server's answer when there is one, else the last one this phone kept (09 §3.12: the server
 * snapshot stays the authority; offline shows the last snapshot, dated by its own "synced" time).
 * An HTTP refusal is not "offline" and is never papered over.
 */
suspend fun <T> lastKnown(file: File, fetch: suspend () -> T, encode: (T) -> String, decode: (String) -> T): T = try {
    fetch().also { v -> runCatching { file.parentFile?.mkdirs(); OfflineStore.writeAtomically(file, encode(v).toByteArray()) } }
} catch (e: CancellationException) {
    throw e
} catch (e: ApiHttpException) {
    throw e
} catch (e: Exception) {
    file.takeIf { it.exists() }?.let { runCatching { decode(it.readText()) }.getOrNull() } ?: throw e
}

/**
 * The Hangar's status summary (owner decision 8): the server's when it answers, kept on the phone; the kept copy marked
 * stale when the server can't be reached (no signal, or an outage). A refusal (signed out, or a server without the
 * endpoint) gives no summary, so the hangar falls back to its role order rather than showing an old answer as current.
 */
suspend fun keptHangarSummary(file: File, fetch: suspend () -> HangarSummary?): HangarSummary? {
    fun kept() = file.takeIf { it.exists() }?.let { runCatching { decodeHangarSummary(it.readText()).copy(stale = true) }.getOrNull() }
    return try {
        fetch()?.also { v -> runCatching { file.parentFile?.mkdirs(); OfflineStore.writeAtomically(file, encodeHangarSummary(v).toByteArray()) } }
    } catch (e: CancellationException) {
        throw e
    } catch (e: ApiHttpException) {
        if (e.status >= 500) kept() else null
    } catch (_: Exception) {
        kept()
    }
}

/** "Nov 29, 3:05 PM" in this phone's zone, from the Hangar summary's asOf; the raw text if it doesn't parse. */
internal fun asOfText(asOf: String, zone: java.time.ZoneId = java.time.ZoneId.systemDefault()): String = runCatching {
    java.time.format.DateTimeFormatter.ofPattern("MMM d, h:mm a", java.util.Locale.US).format(java.time.Instant.parse(asOf).atZone(zone))
}.getOrDefault(asOf)

fun encodeStatus(s: StatusSnapshot) = buildJsonObject {
    put("body", json.encodeToJsonElement(StatusBody.serializer(), s.body)); s.computedAt?.let { put("computedAt", it) }
}.toString()

fun decodeStatus(text: String): StatusSnapshot {
    val o = json.parseToJsonElement(text).jsonObject
    return StatusSnapshot(json.decodeFromJsonElement(StatusBody.serializer(), o["body"]!!), o["computedAt"]?.jsonPrimitive?.contentOrNull)
}

fun encodeAircraft(list: List<AircraftAccess>) = JsonArray(list.map { a ->
    buildJsonObject { put("aircraft", json.encodeToJsonElement(AircraftSummary.serializer(), a.aircraft)); put("role", a.role.name) }
}).toString()

fun decodeAircraft(text: String): List<AircraftAccess> = json.parseToJsonElement(text).jsonArray.map { e ->
    val o = e.jsonObject
    AircraftAccess(json.decodeFromJsonElement(AircraftSummary.serializer(), o["aircraft"]!!), AircraftRole.valueOf(o["role"]!!.jsonPrimitive.content))
}

/** Logbooks and review writes that couldn't reach the server go to the outbox with their row (05 §6.4). */
fun queueBookWrites(store: OfflineStore, mutations: List<Mutation>) = mutations.forEach { m ->
    fun id(k: String) = m.payload[k]?.jsonPrimitive?.contentOrNull
    val (label, target) = when {
        m.type.startsWith("entry.") -> "Logbook entry" to id("entryId")?.let { RowRef("log_entry", it) }
        m.type == "page.details" -> "Aircraft details review" to id("pageId")?.let { RowRef("page", it) }
        m.type == "page.review" -> "Page review" to id("pageId")?.let { RowRef("page", it) }
        m.type == "gap.setStatus" -> "Logbook gap" to id("gapId")?.let { RowRef("logbook_gap", it) }
        m.type == "entries.confirmClean" -> "Confirm clean pages" to null
        else -> m.type to null
    }
    store.enqueue(m, label, target)
}

fun encodeBooks(b: com.mytaillog.core.api.Books): String = json.encodeToString(com.mytaillog.core.api.Books.serializer(), b)
fun decodeBooks(s: String): com.mytaillog.core.api.Books = json.decodeFromString(com.mytaillog.core.api.Books.serializer(), s)
