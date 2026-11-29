package com.mytaillog.core.api

import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.request.HttpRequestData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.OutgoingContent
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull

class HangarApiTest {
    private val requests = mutableListOf<HttpRequestData>()

    private fun api(body: String = "", status: HttpStatusCode = HttpStatusCode.OK) = HangarApi(
        createHttpClient(MockEngine { req ->
            requests += req
            respond(body, status, headersOf(HttpHeaders.ContentType, "application/json"))
        }),
        apiBaseUrl = "https://api.example/",
        accessToken = { "tok" },
    )

    private fun sent(i: Int = 0): JsonObject =
        Json.parseToJsonElement(((requests[i].body as OutgoingContent.ByteArrayContent).bytes()).decodeToString()).jsonObject

    @Test
    fun lookupReadsTheRegistryRecord() = runTest {
        val r = api("""{"ok":true,"record":{"tailNumber":"N734DM","make":"CESSNA","model":"172N","serialNumber":"17269841","year":1978,"engineMake":"LYCOMING","engineModel":"O-320-H2AD","registrantName":"DANA MORGAN","status":"V","modeSCodeHex":"A9C1B2"}}""")
            .lookup("N734DM")!!
        assertEquals("https://api.example/api/registry?tail=N734DM", requests.single().url.toString())
        assertEquals("Bearer tok", requests.single().headers[HttpHeaders.Authorization])
        assertEquals("1978 CESSNA 172N", r.aircraftLine)
        assertEquals("LYCOMING O-320-H2AD", r.engineLine)
    }

    @Test
    fun aRegistryMissIsNullNotAnError() = runTest {
        assertNull(api("""{"error":"No FAA registration found for that tail number."}""", HttpStatusCode.NotFound).lookup("N12345"))
    }

    @Test
    fun otherFailuresThrow() = runTest {
        val e = assertFailsWith<ApiHttpException> { api("""{"error":"Not signed in."}""", HttpStatusCode.Unauthorized).lookup("N1") }
        assertEquals(401, e.status)
    }

    @Test
    fun enrollSendsTheFormFieldsAndTheClientId() = runTest {
        val record = RegistryRecord("N734DM", make = "CESSNA", model = "172N", serialNumber = "17269841", year = 1978)
        val a = api("""{"ok":true,"aircraft":{"id":"c1","tail_number":"N734DM","owner_id":"me"}}""").enroll("c1", "N734DM", record, null)
        assertEquals(EnrolledAircraft("c1", "N734DM"), a)
        assertEquals(HttpMethod.Post, requests.single().method)
        assertEquals("/api/aircraft/enroll", requests.single().url.encodedPath)
        val body = sent()
        assertEquals("\"c1\"", body["id"].toString())
        assertEquals("\"N734DM\"", body["tail_number"].toString())
        assertEquals("\"CESSNA\"", body["make"].toString())
        assertEquals("1978", body["year"].toString())
    }

    @Test
    fun enrollByHandSendsOnlyWhatWasTyped() {
        val body = enrollBody("c2", "N12345", null, ManualDetails(make = "Piper", model = " ", year = null))
        assertEquals(setOf("id", "tail_number", "make"), body.keys)
    }

    @Test
    fun setupPostsMetersAndItemDates() = runTest {
        val api = api(status = HttpStatusCode.NoContent)
        api.saveMeters("a1", 4214.8, null)
        api.saveItemDate("a1", "annual", "2026-03-31")
        assertEquals("/api/aircraft/a1/setup", requests[0].url.encodedPath)
        assertEquals("""{"meters":{"tach":4214.8,"hobbs":null}}""", sent(0).toString())
        assertEquals("""{"item":{"kind":"annual","date":"2026-03-31"}}""", sent(1).toString())
    }

    @Test
    fun remindersAndHeardAboutWriteTheProfile() = runTest {
        val api = api(status = HttpStatusCode.NoContent)
        api.setReminders(true)
        api.heardAbout("app_store")
        assertEquals(HttpMethod.Patch, requests[0].method)
        assertEquals("/api/me/preferences", requests[0].url.encodedPath)
        assertEquals("""{"notify_due":true}""", sent(0).toString())
        assertEquals("/api/growth/heard-about", requests[1].url.encodedPath)
        assertEquals("""{"answer":"app_store"}""", sent(1).toString())
    }

    @Test
    fun remindersReadTheSavedSwitch() = runTest {
        assertEquals(true, api("""{"notify_due":true,"alerts":{}}""").reminders())
        assertEquals(false, api("""{"alerts":{}}""").reminders())
        assertEquals("/api/me/preferences", requests.last().url.encodedPath)
    }

    @Test
    fun aRefusedSetupAnswerThrows() = runTest {
        val e = assertFailsWith<ApiHttpException> {
            api("""{"error":"Pick a valid date on or before today."}""", HttpStatusCode.BadRequest).saveItemDate("a1", "annual", "2999-01-01")
        }
        assertEquals(400, e.status)
    }

    @Test
    fun hangarOrderPutsOwnAircraftFirstAndTheDemoLast() {
        fun a(id: String, tail: String, role: AircraftRole, demo: Boolean = false) = AircraftAccess(AircraftSummary(id, tail, "x", demo), role)
        val sorted = hangarOrder(listOf(
            a("d", "N734DM", AircraftRole.Viewer, demo = true),
            a("v", "N100AA", AircraftRole.Viewer),
            a("o2", "N9OWN", AircraftRole.Owner),
            a("e", "N200BB", AircraftRole.Editor),
            a("o1", "N1OWN", AircraftRole.Owner),
        ))
        assertEquals(listOf("o1", "o2", "e", "v", "d"), sorted.map { it.aircraft.id })
    }

    @Test
    fun summaryReadsEveryAircraftsWorstStatus() = runTest {
        val s = api("""{"asOf":"2026-11-29T15:00:00.000Z","aircraft":[{"id":"a1","level":"overdue","verdict":"2 items are overdue.","oldestOverdue":"Transponder check","counts":{"overdue":2,"dueSoon":0}},{"id":"a2","level":"due_soon","verdict":"The annual is due soon."},{"id":"a3","level":"something_new"}],"limit":200,"truncated":false}""")
            .summary()
        assertEquals("https://api.example/api/hangar/summary", requests.single().url.toString())
        assertEquals(HttpMethod.Get, requests.single().method)
        assertEquals("Bearer tok", requests.single().headers[HttpHeaders.Authorization])
        assertEquals("2026-11-29T15:00:00.000Z", s.asOf)
        assertEquals(HangarLevel.Overdue, s.row("a1")!!.worst)
        assertEquals("Transponder check", s.row("a1")!!.oldestOverdue)
        assertEquals(HangarLevel.DueSoon, s.row("a2")!!.worst)
        // A level this build doesn't know is never shown as fine.
        assertEquals(HangarLevel.Unknown, s.row("a3")!!.worst)
        assertEquals(false, s.stale)
    }

    @Test
    fun aRefusedSummaryThrows() = runTest {
        val e = assertFailsWith<ApiHttpException> { api("""{"error":"Not signed in."}""", HttpStatusCode.Unauthorized).summary() }
        assertEquals(401, e.status)
    }

    @Test
    fun theKeptSummaryRoundTripsWithoutTheStaleFlag() {
        val s = HangarSummary("2026-11-29T15:00:00.000Z", listOf(HangarStatusRow("a1", "overdue", "Overdue.", "Annual inspection")), stale = true)
        val back = decodeHangarSummary(encodeHangarSummary(s))
        assertEquals(s.copy(stale = false), back)
    }

    @Test
    fun hangarStatusOrderSortsWorstFirstThenByTail() {
        fun a(id: String, tail: String, role: AircraftRole = AircraftRole.Owner, demo: Boolean = false) = AircraftAccess(AircraftSummary(id, tail, "x", demo), role)
        val list = listOf(
            a("d", "N734DM", AircraftRole.Viewer, demo = true),
            a("ok", "N100OK"),
            a("none", "N050NA"),
            a("soon2", "N300DS", AircraftRole.Viewer),
            a("od", "N900OD", AircraftRole.Editor),
            a("soon1", "N200DS"),
            a("unk", "N010UN"),
        )
        val summary = HangarSummary("t", listOf(
            HangarStatusRow("d", "overdue"),
            HangarStatusRow("ok", "ok"),
            HangarStatusRow("soon2", "due_soon"),
            HangarStatusRow("od", "overdue"),
            HangarStatusRow("soon1", "due_soon"),
            HangarStatusRow("unk", "unknown"),
        ))
        // Overdue, due soon (by tail), ok, then unknown, which includes one the summary doesn't name; the demo last.
        assertEquals(listOf("od", "soon1", "soon2", "ok", "unk", "none", "d"), hangarStatusOrder(list, summary).map { it.aircraft.id })
        // No summary at all: the role order the phone used before.
        assertEquals(hangarOrder(list), hangarStatusOrder(list, null))
    }

    @Test
    fun aRefusedDateShowsTheServersReasonNotTheSignalMessage() = runTest {
        val e = assertFailsWith<ApiHttpException> {
            api("""{"error":"Pick a valid date on or before today."}""", HttpStatusCode.BadRequest).saveItemDate("a1", "annual", "2999-01-01")
        }
        assertEquals("Pick a valid date on or before today.", refusalMessage(e))
    }

    @Test
    fun outagesAndSignOutsKeepTheGenericMessage() {
        assertNull(refusalMessage(ApiHttpException(500, """{"error":"Internal"}""")))
        assertNull(refusalMessage(ApiHttpException(401, """{"error":"Not signed in."}""")))
        assertNull(refusalMessage(ApiHttpException(400, "<html>bad gateway</html>")))
        assertNull(refusalMessage(IllegalStateException("offline")))
    }
}
