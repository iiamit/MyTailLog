package com.mytaillog.app

import android.app.Application
import android.content.Context
import android.content.SharedPreferences
import androidx.test.core.app.ApplicationProvider
import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.request.HttpRequestData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.TextContent
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import java.util.UUID

/** POST /api/push's installation id (migration 0228, docs/mobile-and-sync.md): made once, sent every time, 409 handled once. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class PushInstallationTest {
    private lateinit var app: Application
    private val json = headersOf(HttpHeaders.ContentType, "application/json")

    @Before fun setUp() {
        app = ApplicationProvider.getApplicationContext()
        app.getSharedPreferences(InstallationId.PREFS, Context.MODE_PRIVATE).edit().clear().commit()
        devicePrefs(app).edit().clear().commit()
        Push.state.value = PushState.Unknown
    }

    private fun body(r: HttpRequestData): JsonObject = Json.parseToJsonElement((r.body as TextContent).text).jsonObject

    @Test fun theIdIsMadeOnceAndStaysTheSame() {
        val prefs = app.getSharedPreferences(InstallationId.PREFS, Context.MODE_PRIVATE)
        val first = InstallationId.get(app)
        assertEquals(first, UUID.fromString(first).toString())
        assertEquals(first, InstallationId.get(app))
        assertEquals(first, InstallationId.get(prefs))
        assertEquals(first, prefs.getString("id", null))
        // Its own file: clearing the platform prefs (push token, toggles) leaves it.
        devicePrefs(app).edit().clear().commit()
        assertEquals(first, InstallationId.get(app))
        // A value that isn't a canonical UUID is replaced once, then kept.
        prefs.edit().putString("id", "1-1-1-1-1").commit()
        val replaced = InstallationId.get(app)
        assertNotEquals("1-1-1-1-1", replaced)
        assertEquals(replaced, UUID.fromString(replaced).toString())
        assertEquals(replaced, InstallationId.get(app))
    }

    @Test fun backupsCannotCarryTheIdToAnotherPhone() {
        val manifest = File("src/main/AndroidManifest.xml").readText()
        assertTrue(manifest.contains("android:allowBackup=\"false\""))
        val rules = File("src/main/res/xml/data_extraction_rules.xml").readText()
        for (section in listOf("cloud-backup", "device-transfer")) {
            val block = rules.substringAfter("<$section>").substringBefore("</$section>")
            assertTrue("$section excludes shared preferences", block.contains("<exclude domain=\"sharedpref\" path=\".\" />"))
        }
    }

    @Test fun aFailedSaveNeverBindsTheTokenToAnIdThePhoneCannotKeep() {
        val prefs = app.getSharedPreferences(InstallationId.PREFS, Context.MODE_PRIVATE)
        val failing = object : SharedPreferences by prefs {
            override fun edit(): SharedPreferences.Editor = object : SharedPreferences.Editor by prefs.edit() {
                override fun putString(key: String?, value: String?): SharedPreferences.Editor = this
                override fun commit(): Boolean = false
            }
        }
        assertNull(InstallationId.get(failing))
        assertNull(prefs.getString("id", null))
    }

    @Test fun everyRegistrationSendsTheSameId() = runTest {
        val calls = mutableListOf<HttpRequestData>()
        val client = HttpClient(MockEngine { r -> calls += r; respond("{\"ok\":true}", headers = json) })
        val api = NotifyApi(client, "https://test.example") { "session" }
        Push.send(app, api, "fcm-1")
        Push.send(app, api, "fcm-2")
        assertEquals(PushState.Registered, Push.state.value)
        assertEquals(2, calls.size)
        val ids = calls.map { body(it)["installation_id"]!!.jsonPrimitive.content }
        assertEquals(InstallationId.get(app), ids[0])
        assertEquals(ids[0], ids[1])
        assertEquals(listOf("fcm-1", "fcm-2"), calls.map { body(it)["token"]!!.jsonPrimitive.content })
        assertEquals("fcm-2", devicePrefs(app).getString("push_token", null))
        client.close()
    }

    @Test fun theDeviceRecordLeavesTheIdOutWhenNotGiven() = runTest {
        val calls = mutableListOf<HttpRequestData>()
        val client = HttpClient(MockEngine { r -> calls += r; respond("{\"ok\":true}", headers = json) })
        NotifyApi(client, "https://test.example") { "session" }.registerDevice("fcm-token")
        assertFalse(body(calls.single()).containsKey("installation_id"))
        client.close()
    }

    @Test fun tokenInUseIsTriedOnceAndIsNotAFailure() = runTest {
        devicePrefs(app).edit().putString("push_token", "fcm-old").commit()
        val calls = mutableListOf<HttpRequestData>()
        val client = HttpClient(MockEngine { r ->
            calls += r
            respond(
                "{\"error\":\"This device is registered for notifications by another installation.\",\"code\":\"token_in_use\"}",
                HttpStatusCode.Conflict, json,
            )
        })
        val api = NotifyApi(client, "https://test.example") { "session" }
        Push.send(app, api, "fcm-1")
        assertEquals(1, calls.size)
        assertEquals(HttpMethod.Post, calls.single().method)
        assertEquals(PushState.Elsewhere, Push.state.value)
        // Not this install's token, so sign-out won't try to unregister it.
        assertNull(devicePrefs(app).getString("push_token", null))
        client.close()
    }

    @Test fun anotherConflictIsStillAFailure() = runTest {
        val client = HttpClient(MockEngine { respond("{\"error\":\"Conflict.\"}", HttpStatusCode.Conflict, json) })
        Push.send(app, NotifyApi(client, "https://test.example") { "session" }, "fcm-1")
        assertEquals(PushState.Failed("Conflict."), Push.state.value)
        client.close()
    }
}
