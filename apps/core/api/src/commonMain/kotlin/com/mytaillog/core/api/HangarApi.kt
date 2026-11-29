package com.mytaillog.core.api

import io.ktor.client.HttpClient
import io.ktor.client.call.body
import io.ktor.client.request.bearerAuth
import io.ktor.client.request.get
import io.ktor.client.request.parameter
import io.ktor.client.request.patch
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.contentType
import io.ktor.http.isSuccess
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.Transient
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** An FAA registry match (GET /api/registry?tail=…, apps/web/src/lib/faa/registry.ts RegistryRecord). */
@Serializable
data class RegistryRecord(
    val tailNumber: String,
    val make: String? = null,
    val model: String? = null,
    val serialNumber: String? = null,
    val year: Int? = null,
    val engineMake: String? = null,
    val engineModel: String? = null,
    val registrantName: String? = null,
) {
    /** "1978 Cessna 172N", or null when the registry gave none of it. */
    val aircraftLine: String? get() = listOfNotNull(year?.toString(), make, model).joinToString(" ").ifBlank { null }
    val engineLine: String? get() = listOfNotNull(engineMake, engineModel).joinToString(" ").ifBlank { null }
}

@Serializable
private data class RegistryReply(val record: RegistryRecord? = null)

/** What the owner typed when the registry had no match ("Add N12345 anyway"). Every field optional. */
data class ManualDetails(val make: String? = null, val model: String? = null, val year: Int? = null, val serialNumber: String? = null)

@Serializable
data class EnrolledAircraft(val id: String, @SerialName("tail_number") val tailNumber: String)

@Serializable
private data class EnrollReply(val aircraft: EnrolledAircraft)

/**
 * The online-only hangar calls (05 §6.5: never queued): look a tail up, enroll it, and first setup's answers. An
 * interface so the apps' UI tests can run the whole flow against a stub.
 */
interface HangarService {
    /** The registry's record, or null when it has none for [tail] (404). */
    suspend fun lookup(tail: String): RegistryRecord?
    /** `aircraft.enroll` (POST /api/aircraft/enroll). [id] is the client's idempotency key: a retry finds the same row. */
    suspend fun enroll(id: String, tail: String, record: RegistryRecord?, manual: ManualDetails?): EnrolledAircraft
    /** Today's meters (POST /api/aircraft/{id}/setup `meters`). */
    suspend fun saveMeters(aircraftId: String, tach: Double?, hobbs: Double?)
    /** A seeded Part 91 item's last date (POST /api/aircraft/{id}/setup `item`); the server refuses future dates. */
    suspend fun saveItemDate(aircraftId: String, kind: String, date: String)
    /** Whether due-date emails are on (GET /api/me/preferences `notify_due`; enrollment turns them on for a first aircraft). */
    suspend fun reminders(): Boolean
    /** The due-date email switch (PATCH /api/me/preferences `notify_due`). */
    suspend fun setReminders(on: Boolean)
    /** "How did you hear about MyTailLog?" (POST /api/growth/heard-about), the same profile field the web writes. */
    suspend fun heardAbout(answer: String)
    /** Every visible aircraft's worst status and Verdict (GET /api/hangar/summary). Null where a stub has none. */
    suspend fun summary(): HangarSummary? = null
}

/** HTTP statuses where the server's `{"error": "..."}` text tells the owner what to change (a refused date, an
 *  unknown item, a tail already enrolled). Anything else (offline, 5xx, signed out) keeps the app's signal message. */
private val REFUSALS = setOf(400, 404, 409, 422)

/** The server's own refusal text for [e], or null when the generic "check your signal" message is the right one. */
fun refusalMessage(e: Throwable): String? {
    if (e !is ApiHttpException || e.status !in REFUSALS) return null
    val text = runCatching { Json.parseToJsonElement(e.message ?: "").jsonObject["error"]?.jsonPrimitive?.contentOrNull }.getOrNull()
    return text?.trim()?.takeIf { it.isNotEmpty() && it.length <= 200 }
}

/** The enroll body: the web form's field names (pickEnrollFields). The registry fills what the owner didn't type. */
fun enrollBody(id: String, tail: String, record: RegistryRecord?, manual: ManualDetails?): JsonObject = buildJsonObject {
    put("id", id)
    put("tail_number", tail)
    fun text(key: String, v: String?) { v?.trim()?.takeIf { it.isNotEmpty() }?.let { put(key, it) } }
    text("make", manual?.make ?: record?.make)
    text("model", manual?.model ?: record?.model)
    text("serial_number", manual?.serialNumber ?: record?.serialNumber)
    (manual?.year ?: record?.year)?.let { put("year", it) }
}

fun metersBody(tach: Double?, hobbs: Double?): JsonObject = buildJsonObject {
    put("meters", buildJsonObject {
        put("tach", tach)
        put("hobbs", hobbs)
    })
}

fun itemDateBody(kind: String, date: String): JsonObject = buildJsonObject {
    put("item", buildJsonObject { put("kind", kind); put("date", date) })
}

class HangarApi(
    private val http: HttpClient,
    private val apiBaseUrl: String,
    private val accessToken: suspend () -> String,
) : HangarService {
    private fun url(path: String) = "${apiBaseUrl.trimEnd('/')}$path"

    override suspend fun lookup(tail: String): RegistryRecord? {
        val res = http.get(url("/api/registry")) {
            bearerAuth(accessToken())
            parameter("tail", tail)
        }
        if (res.status.value == 404) return null
        return res.orThrow().body<RegistryReply>().record
    }

    override suspend fun enroll(id: String, tail: String, record: RegistryRecord?, manual: ManualDetails?): EnrolledAircraft =
        post("/api/aircraft/enroll", enrollBody(id, tail, record, manual)).body<EnrollReply>().aircraft

    override suspend fun saveMeters(aircraftId: String, tach: Double?, hobbs: Double?) {
        post("/api/aircraft/$aircraftId/setup", metersBody(tach, hobbs))
    }

    override suspend fun saveItemDate(aircraftId: String, kind: String, date: String) {
        post("/api/aircraft/$aircraftId/setup", itemDateBody(kind, date))
    }

    override suspend fun reminders(): Boolean {
        val prefs = http.get(url("/api/me/preferences")) { bearerAuth(accessToken()) }.orThrow().body<JsonObject>()
        return prefs["notify_due"]?.jsonPrimitive?.booleanOrNull == true
    }

    override suspend fun setReminders(on: Boolean) {
        http.patch(url("/api/me/preferences")) {
            bearerAuth(accessToken())
            contentType(ContentType.Application.Json)
            setBody(buildJsonObject { put("notify_due", on) })
        }.orThrow()
    }

    override suspend fun heardAbout(answer: String) {
        post("/api/growth/heard-about", buildJsonObject { put("answer", answer) })
    }

    override suspend fun summary(): HangarSummary =
        http.get(url("/api/hangar/summary")) { bearerAuth(accessToken()) }.orThrow().body<HangarSummary>()

    private suspend fun post(path: String, body: JsonObject): HttpResponse = http.post(url(path)) {
        bearerAuth(accessToken())
        contentType(ContentType.Application.Json)
        setBody(body)
    }.orThrow()

    private suspend fun HttpResponse.orThrow(): HttpResponse =
        if (status.isSuccess()) this else throw ApiHttpException(status.value, bodyAsText())
}

/** The worst status on an aircraft, in Hangar order (06 M-HANGAR-01, owner decision 8). */
enum class HangarLevel(val wire: String) {
    Overdue("overdue"), DueSoon("due_soon"), Ok("ok"), Unknown("unknown");

    companion object {
        /** A level the server adds later reads as Unknown: never claimed as fine. */
        fun of(wire: String?): HangarLevel = entries.firstOrNull { it.wire == wire } ?: Unknown
    }
}

/** One aircraft's line in GET /api/hangar/summary: the Verdict sentence, the worst status, the oldest lapse. */
@Serializable
data class HangarStatusRow(
    val id: String,
    val level: String = "unknown",
    val verdict: String? = null,
    val oldestOverdue: String? = null,
) {
    val worst: HangarLevel get() = HangarLevel.of(level)
}

/**
 * GET /api/hangar/summary (apps/web/src/app/api/hangar/summary/route.ts). [asOf] is when the server computed it;
 * [stale] is set on the phone when this is the last copy kept, shown because the server couldn't be reached.
 */
@Serializable
data class HangarSummary(
    val asOf: String,
    val aircraft: List<HangarStatusRow> = emptyList(),
    val truncated: Boolean = false,
    @Transient val stale: Boolean = false,
) {
    fun row(aircraftId: String): HangarStatusRow? = aircraft.firstOrNull { it.id == aircraftId }
}

fun encodeHangarSummary(s: HangarSummary): String = wireJson.encodeToString(HangarSummary.serializer(), s)
fun decodeHangarSummary(text: String): HangarSummary = wireJson.decodeFromString(HangarSummary.serializer(), text)

/**
 * The Hangar's order once the server's summary is in (06 M-HANGAR-01, owner decision 8): worst status first (overdue,
 * due soon, ok, then unknown, which includes an aircraft the summary doesn't name), ties by tail number. The demo stays
 * last: it is never the owner's to act on. With no summary at all (never fetched, nothing kept) it is [hangarOrder].
 */
fun hangarStatusOrder(list: List<AircraftAccess>, summary: HangarSummary?): List<AircraftAccess> {
    if (summary == null) return hangarOrder(list)
    return list.sortedWith(
        compareBy<AircraftAccess>(
            { if (it.aircraft.isDemo) 1 else 0 },
            { (summary.row(it.aircraft.id)?.worst ?: HangarLevel.Unknown).ordinal },
            { it.aircraft.tailNumber },
        ),
    )
}

/**
 * Hangar order (06 M-HANGAR-01) from what the phone knows without a snapshot per aircraft: the owner's own aircraft,
 * then shared ones (editor before viewer), the demo last; ties by tail number.
 */
fun hangarOrder(list: List<AircraftAccess>): List<AircraftAccess> = list.sortedWith(
    compareBy<AircraftAccess>({ if (it.aircraft.isDemo) 3 else it.role.ordinal }, { it.aircraft.tailNumber }),
)
