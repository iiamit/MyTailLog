package com.mytaillog.app

import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.request.HttpRequestData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.TextContent
import io.ktor.http.headersOf
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

class DocumentAnalysisTest {
    @Test fun rereadExcludesDeletedContinuationAndAlwaysRetainsPrimary() {
        assertEquals(listOf("front", "alive"), documentAnalysisSources("front", listOf("deleted", "alive", "front", "alive"), setOf("alive")))
    }

    @Test fun groupedFormEvidenceResolvesToOriginalFileAndLocalPageWithoutChangingHistoricalKind() {
        val finding = Json.parseToJsonElement("""{"id":"f1","kind":"installation","name":"Vacuum pump","date":"2008-11-28","evidence":[{"page":3,"quote":"Installed pump"}]}""").jsonObject
        val result = Json.parseToJsonElement("""{"source_pages":[{"document_id":"front","page":1},{"document_id":"front","page":2},{"document_id":"continuation","page":1}]}""").jsonObject
        val event = documentFindingEvent(finding, result, "front")
        assertEquals("equipment_install", event.s("kind"))
        assertEquals("Vacuum pump", event.s("title"))
        assertEquals("2008-11-28", event.s("event_date"))
        assertEquals("continuation", event.rows("citations").single().s("document_id"))
        assertEquals(1.0, event.rows("citations").single().d("page")!!, 0.0)
        assertEquals("Installed pump", event.rows("citations").single().s("quote"))
        assertFalse(event.containsKey("component_id"))
        assertFalse(event.containsKey("is_installed"))
    }

    @Test fun canonicalEventPreservesServerDuplicateMatchingAndUnknownDates() {
        val canonical = json("id" to "f1", "kind" to "reference", "title" to "STC reference", "event_date" to null, "citations" to JsonArray(emptyList()))
        val result = json("findings" to JsonArray(listOf(canonical)))
        assertEquals(canonical, documentFindingEvent(json("id" to "f1", "kind" to "major_alteration"), result, "front"))
        assertNull(documentFindingEvent(json("id" to "f2", "kind" to "reference", "name" to "STC"), json(), "front").s("event_date"))
    }

    @Test fun analysisAndReviewUseBearerAuthOrderedSourcesAndExpectedRevision() = runTest {
        val calls = mutableListOf<HttpRequestData>()
        val client = HttpClient(MockEngine { request -> calls += request; respond("{}", headers = headersOf(HttpHeaders.ContentType, "application/json")) })
        val api = RecordsApi(client, "https://test.example/", "https://test.supabase.co", "public") { "token" }
        api.documentAnalysis("front")
        api.readDocument("front", "start", null, listOf("front", "continuation"))
        val review = json("finding_id" to "f1", "decision" to "accept", "event" to json("kind" to "repair", "event_date" to null, "title" to "Repair", "description" to "Historical repair", "citations" to JsonArray(emptyList())))
        api.reviewDocument("front", 7, review)
        api.readDocument("front", "cancel", 7, listOf("front", "continuation"))
        assertEquals(listOf("/api/document/front/analysis", "/api/document/front/analysis", "/api/document/front/analysis/review", "/api/document/front/analysis"), calls.map { it.url.encodedPath })
        calls.forEach { assertEquals("Bearer token", it.headers[HttpHeaders.Authorization]) }
        val start = Json.parseToJsonElement((calls[1].body as TextContent).text).jsonObject
        assertEquals("start", start.s("action"))
        assertEquals("[\"front\",\"continuation\"]", start["documents"].toString())
        assertFalse(start.containsKey("revision"))
        val submitted = Json.parseToJsonElement((calls[2].body as TextContent).text).jsonObject
        assertEquals(7.0, submitted.d("revision")!!, 0.0)
        assertEquals(listOf(review), submitted.rows("reviews"))
        val cancel = Json.parseToJsonElement((calls[3].body as TextContent).text).jsonObject
        assertEquals("cancel", cancel.s("action"))
        assertFalse(cancel.containsKey("documents"))
        assertEquals(7.0, cancel.d("revision")!!, 0.0)
        client.close()
    }

    @Test fun equipmentEffectsRequireExplicitKindAndPreserveOptimisticVersionAndSourceFallback() {
        val details = json("name" to "Vacuum pump", "part_number" to "00123", "category" to "engine")
        assertEquals("Vacuum pump · P/N 00123 · S/N 0007", documentComponentLabel(JsonObject(details + ("serial_number" to kotlinx.serialization.json.JsonPrimitive("0007")))))
        assertNull(documentComponentEffect("new", "install", details, emptyList()))
        assertNull(documentComponentEffect("new", "remove", json("name" to "Pump", "component_kind" to "accessory", "category" to "engine"), emptyList()))
        val accessory = JsonObject(details + ("component_kind" to kotlinx.serialization.json.JsonPrimitive("accessory")))
        assertEquals("accessory", documentComponentEffect("new", "install", accessory, emptyList())!!.s("component_kind"))
        assertEquals("00123", documentComponentEffect("new", "install", accessory, emptyList())!!.s("part_number"))
        val component = json("id" to "pump", "updated_at" to "2026-12-01T12:00:00Z")
        assertEquals("2026-12-01T12:00:00Z", documentComponentEffect("pump", "remove", json(), listOf(component))!!.s("expected_updated_at"))
        assertNull(documentComponentEffect("pump", "remove", json(), listOf(json("id" to "pump"))))
        assertEquals("surviving", documentEventSource(json("source_document_id" to null, "citations" to JsonArray(listOf(json("document_id" to "surviving", "page" to 2))))))
        assertNull(documentEventSource(json("source_document_id" to null, "citations" to JsonArray(emptyList()))))
    }

    @Test fun staleReviewIsRefusedAndCancellationIsNeverTurnedIntoSuccess() = runTest {
        val client = HttpClient(MockEngine { respond("{\"error\":\"Review changed; reload it\"}", HttpStatusCode.Conflict, headersOf(HttpHeaders.ContentType, "application/json")) })
        try {
            RecordsApi(client, "https://test.example", "https://test.supabase.co", "public") { "token" }.reviewDocument("front", 3, json("finding_id" to "f1", "decision" to "dismiss"))
            fail("Expected stale review refusal")
        } catch (e: Exception) { assertTrue(e.message.orEmpty().contains("Review changed")) }
        client.close()
        val cancelled = HttpClient(MockEngine { throw CancellationException("screen closed") })
        try {
            RecordsApi(cancelled, "https://test.example", "https://test.supabase.co", "public") { "token" }.readDocument("front", "retry", 4, listOf("front"))
            fail("Expected cancellation")
        } catch (_: CancellationException) { }
        cancelled.close()
    }
}
