package com.mytaillog.app

import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.engine.mock.respondError
import io.ktor.client.request.HttpRequestData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.TextContent
import io.ktor.http.headersOf
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** COR-09 (14-decisions.md K4): the phone's IANA zone reaches profile.time_zone at sign-in and when it changes. */
class TimeZoneSyncTest {
    private val user = "33333333-3333-4333-a333-333333333333"

    private val json = headersOf(HttpHeaders.ContentType, "application/json")

    @Test fun patchesOnlyTheTimeZoneColumnOnTheCallersOwnProfileRow() = runTest {
        val seen = mutableListOf<HttpRequestData>()
        val api = ProfileApi(HttpClient(MockEngine { seen += it; respond("""[{"id":"$user"}]""", HttpStatusCode.OK, json) }), "https://test.supabase.co/", "anon-key") { "user-token" }

        api.saveTimeZone(user, "America/Denver")

        val r = seen.single()
        assertEquals(HttpMethod.Patch, r.method)
        assertEquals("https://test.supabase.co/rest/v1/profile?id=eq.$user&select=id", r.url.toString())
        assertEquals("anon-key", r.headers["apikey"])
        assertEquals("Bearer user-token", r.headers["Authorization"])
        assertEquals("return=representation", r.headers["Prefer"]) // the updated row back, so "no row" can be told apart
        val body = r.body as TextContent
        assertEquals("application/json", body.contentType.toString().substringBefore(';'))
        assertEquals("""{"time_zone":"America/Denver"}""", body.text)
    }

    @Test fun aRefusedSaveThrowsWithTheStatus() = runTest {
        val api = ProfileApi(HttpClient(MockEngine { respondError(HttpStatusCode.Forbidden) }), "https://test.supabase.co", "k") { "t" }
        val e = runCatching { api.saveTimeZone(user, "Europe/London") }.exceptionOrNull()
        assertEquals(403, (e as UploadHttpException).status)
    }

    @Test fun anUpdateThatMatchedNoRowIsNotASave() = runTest {
        // PostgREST says 200 with [] (or 204) when no profile row or another user's token meant nothing was written.
        for (reply in listOf("[]", "")) {
            val api = ProfileApi(HttpClient(MockEngine { respond(reply, if (reply.isEmpty()) HttpStatusCode.NoContent else HttpStatusCode.OK, json) }), "https://test.supabase.co", "k") { "t" }
            assertTrue(reply, runCatching { api.saveTimeZone(user, "Europe/London") }.exceptionOrNull() is UploadHttpException)
        }
        var sent = 0
        val api = ProfileApi(HttpClient(MockEngine { sent++; respond("[]", HttpStatusCode.OK, json) }), "https://test.supabase.co", "k") { "t" }
        val sync = TimeZoneSync(api::saveTimeZone)
        assertFalse(sync.sync(user, "Europe/London"))
        assertFalse(sync.sync(user, "Europe/London"))
        assertEquals(2, sent) // not remembered as sent, so it is tried again
    }

    @Test fun signOutDoesNotWaitForASendInFlightAndThatSendIsNotRemembered() = runTest {
        val reply = CompletableDeferred<Unit>()
        val sent = mutableListOf<String>()
        val sync = TimeZoneSync { _, z -> sent += z; reply.await() }

        val first = async { sync.sync(user, "Asia/Tokyo") }
        runCurrent() // the PATCH is in flight
        sync.forget() // returns at once: wiping the signed-out user's store isn't held up by the network
        reply.complete(Unit)
        assertTrue(first.await())
        assertTrue(sync.sync(user, "Asia/Tokyo")) // the next sign-in sends again
        assertEquals(listOf("Asia/Tokyo", "Asia/Tokyo"), sent)
    }

    @Test fun onlyIanaNamesAreSent() {
        assertEquals("America/Argentina/Buenos_Aires", profileTimeZone("America/Argentina/Buenos_Aires"))
        assertEquals("Etc/GMT+5", profileTimeZone("Etc/GMT+5"))
        assertEquals("UTC", profileTimeZone(" UTC "))
        assertNull(profileTimeZone("GMT+05:30")) // a custom offset, not a zone name
        assertNull(profileTimeZone(""))
        assertNull(profileTimeZone(null))
        assertNull(profileTimeZone("A/" + "b".repeat(63))) // over the column's 64 characters
    }

    @Test fun sendsAtSignInThenOnlyWhenTheZoneChanges() = runTest {
        val sent = mutableListOf<Pair<String, String>>()
        val sync = TimeZoneSync { u, z -> sent += u to z }

        assertTrue(sync.sync(user, "America/New_York")) // sign-in / launch
        assertFalse(sync.sync(user, "America/New_York")) // back to the foreground, same zone
        assertTrue(sync.sync(user, "America/Los_Angeles")) // the phone moved
        assertFalse(sync.sync(user, "GMT+05:30")) // not a name: nothing sent, the last one stands
        assertEquals(listOf(user to "America/New_York", user to "America/Los_Angeles"), sent)
    }

    @Test fun aFailedSendIsTriedAgainAndSignOutSendsAgainAtTheNextSignIn() = runTest {
        var fail = true
        val sent = mutableListOf<String>()
        val sync = TimeZoneSync { _, z -> if (fail) error("offline"); sent += z }

        assertFalse(sync.sync(user, "Asia/Tokyo"))
        fail = false
        assertTrue(sync.sync(user, "Asia/Tokyo"))
        sync.forget()
        assertTrue(sync.sync(user, "Asia/Tokyo"))
        assertTrue(sync.sync("44444444-4444-4444-a444-444444444444", "Asia/Tokyo")) // another account on this phone
        assertEquals(listOf("Asia/Tokyo", "Asia/Tokyo", "Asia/Tokyo"), sent)
    }
}
