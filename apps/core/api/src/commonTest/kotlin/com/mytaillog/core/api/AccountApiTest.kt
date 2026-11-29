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

class AccountApiTest {
    private val requests = mutableListOf<HttpRequestData>()

    private fun api(status: HttpStatusCode, body: String = "{}") = AccountApi(createHttpClient(MockEngine { req ->
        requests += req
        respond(body, status, headersOf(HttpHeaders.ContentType, "application/json"))
    }), "https://mytaillog.test/", { "token-1" })

    @Test
    fun deletionPostsTheConfirmationWithTheCallersToken() = runTest {
        assertEquals(DeletionOutcome.Deleted, api(HttpStatusCode.OK, """{"ok":true,"aircraftDeleted":1}""").deleteAccount())
        val r = requests.single()
        assertEquals(HttpMethod.Post, r.method)
        assertEquals("https://mytaillog.test/api/account/delete", r.url.toString())
        assertEquals("Bearer token-1", r.headers[HttpHeaders.Authorization])
        val body = r.body as TextContent
        assertEquals("""{"confirm":"delete"}""", body.text)
        assertTrue(body.contentType.toString().startsWith("application/json"), "the server takes JSON only")
    }

    @Test
    fun failuresAreNamedNotShown() = runTest {
        assertEquals(DeletionOutcome.SignedOut, api(HttpStatusCode.Unauthorized).deleteAccount())
        assertEquals(DeletionOutcome.Refused, api(HttpStatusCode.BadRequest, """{"error":"Type \"delete\" to confirm."}""").deleteAccount())
        assertEquals(DeletionOutcome.ServerError, api(HttpStatusCode.InternalServerError).deleteAccount())
        val offline = AccountApi(createHttpClient(MockEngine { throw IllegalStateException("offline") }), "https://x", { "t" })
        assertEquals(DeletionOutcome.NoSignal, offline.deleteAccount())
    }

    @Test
    fun signedEntriesSendTheOwnerToSupport() = runTest {
        val body = """{"error":"This account has logbook entries signed in MyTailLog...","code":"signed_entries"}"""
        assertEquals(DeletionOutcome.NeedsSupport, api(HttpStatusCode.Conflict, body).deleteAccount())
    }

    @Test
    fun onlyTheWordDeleteConfirms() {
        assertTrue(AccountApi.confirms("delete"))
        assertTrue(AccountApi.confirms("  DELETE "))
        assertFalse(AccountApi.confirms("delet"))
        assertFalse(AccountApi.confirms("delete it"))
        assertFalse(AccountApi.confirms(""))
    }

    @Test
    fun signInMethodsComeFromTheUsersIdentities() = runTest {
        val http = createHttpClient(MockEngine { req ->
            requests += req
            respond("""{"id":"u1","identities":[{"provider":"google"},{"provider":"email"},{"provider":"google"}]}""", HttpStatusCode.OK,
                headersOf(HttpHeaders.ContentType, "application/json"))
        })
        assertEquals(listOf("email", "google"), AuthApi(http, "https://x.supabase.co", "key").signInMethods("a1"))
        val r = requests.single()
        assertEquals(HttpMethod.Get, r.method)
        assertEquals("https://x.supabase.co/auth/v1/user", r.url.toString())
        assertEquals("Bearer a1", r.headers[HttpHeaders.Authorization])
        assertEquals("key", r.headers["apikey"])
    }

    @Test
    fun aRejectedTokenEndsTheSessionForSignInMethods() = runTest {
        val http = createHttpClient(MockEngine { respond("{}", HttpStatusCode.Unauthorized) })
        val e = assertFailsWith<AuthException> { AuthApi(http, "https://x", "k").signInMethods("a1") }
        assertEquals(AuthFailure.SessionEnded, e.failure)
    }
}
