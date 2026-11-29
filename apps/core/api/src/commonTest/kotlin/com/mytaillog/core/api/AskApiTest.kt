package com.mytaillog.core.api

import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.request.HttpRequestData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.TextContent
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class AskApiTest {
    private val requests = mutableListOf<HttpRequestData>()

    private fun api(body: String, status: HttpStatusCode = HttpStatusCode.OK) = AskApi(
        createHttpClient(MockEngine { req ->
            requests += req
            respond(body, status, headersOf(HttpHeaders.ContentType, "application/json"))
        }),
        apiBaseUrl = "https://api.example/",
        accessToken = { "tok" },
    )

    @Test
    fun askPostsTheQuestionAndReadsCitationsAndTheAllowance() = runTest {
        val a = api("""{"answer":"On Sep 14, 2005, at tach 2803.0.","citations":[
            {"id":"e1","date":"2005-09-14","label":"Engine","snippet":"Engine overhauled to new limits.","pageId":"p13"}],
            "allowance":{"used":18,"cap":30,"left":12,"nextFreeAt":"2026-11-30T09:00:00.000Z"}}""").ask("a1", "  When was the engine overhauled? ")
        val req = requests.single()
        assertEquals(HttpMethod.Post, req.method)
        assertEquals("https://api.example/api/aircraft/a1/ask", req.url.toString())
        assertEquals("Bearer tok", req.headers[HttpHeaders.Authorization])
        assertEquals("""{"question":"When was the engine overhauled?"}""", (req.body as TextContent).text)
        assertEquals("p13", a.citations.single().pageId)
        assertEquals(12, a.allowance!!.left)
    }

    @Test
    fun allowanceIsReadBeforeAsking() = runTest {
        val a = api("""{"allowance":{"used":0,"cap":30,"left":30,"nextFreeAt":null}}""").allowance("a1")
        assertEquals(HttpMethod.Get, requests.single().method)
        assertEquals(AskAllowance(0, 30, 30, null), a)
    }

    @Test
    fun theCapIsARefusalCarryingTheAllowance() = runTest {
        val e = assertFailsWith<AskException> {
            api("""{"error":"30 of 30 questions asked in the last 24 hours. Search still works.","allowance":{"used":30,"cap":30,"left":0}}""",
                HttpStatusCode.TooManyRequests).ask("a1", "Last annual?")
        }
        assertEquals(429, e.status)
        assertEquals(0, e.allowance!!.left)
        assertTrue(e.message!!.startsWith("30 of 30"))
    }

    @Test
    fun anUnreadableErrorStillSaysSomething() = runTest {
        val e = assertFailsWith<AskException> { api("<html>", HttpStatusCode.BadGateway).ask("a1", "x?") }
        assertEquals("Asking didn't work. Try again.", e.message)
    }

    @Test
    fun questionsAreRecognised() {
        assertTrue(AskApi.looksLikeQuestion("When was the engine last overhauled"))
        assertTrue(AskApi.looksLikeQuestion("ELT battery?"))
        assertFalse(AskApi.looksLikeQuestion("magneto"))
        assertFalse(AskApi.looksLikeQuestion("  "))
    }
}
