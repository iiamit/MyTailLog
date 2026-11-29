package com.mytaillog.app

import com.mytaillog.core.api.AuthApi
import com.mytaillog.core.api.createHttpClient
import io.ktor.client.request.bearerAuth
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.request.patch
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.contentType
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File
import java.time.ZoneId

/**
 * COR-09 against the TEST server: after a native password sign-in (AuthApi, as the sign-in screen uses), the app's
 * TimeZoneSync and ProfileApi store the device zone in profile.time_zone. This proves the server path (column grant,
 * own-row RLS, the returned row); FollowTimeZoneTest covers when AppRoot calls it. Skipped unless MTL_QA_USER names the
 * QA account's JSON (mobile-live-test.yml); puts the QA profile's previous value back.
 */
class LiveTimeZoneTest {
    @Test
    fun signInStoresTheDeviceZone() = runBlocking {
        val path = System.getenv("MTL_QA_USER")?.takeIf { it.isNotBlank() }
        if (System.getenv("MTL_QA_REQUIRED") == "1") require(path != null && File(path).exists()) { "MTL_QA_USER must name the test account JSON" }
        assumeTrue("set MTL_QA_USER to run against the test server", path != null && File(path).exists())
        val creds = Json.parseToJsonElement(File(path!!).readText()).jsonObject
        val http = createHttpClient()
        val session = AuthApi(http, BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_KEY)
            .signInWithPassword(creds["email"]!!.jsonPrimitive.content, creds["password"]!!.jsonPrimitive.content)
        val row = "${BuildConfig.SUPABASE_URL.trimEnd('/')}/rest/v1/profile?id=eq.${session.user.id}"
        suspend fun stored(): String? = Json.parseToJsonElement(http.get("$row&select=time_zone") {
            header("apikey", BuildConfig.SUPABASE_KEY); bearerAuth(session.accessToken)
        }.bodyAsText()).jsonArray.single().jsonObject["time_zone"]?.jsonPrimitive?.contentOrNull
        val before = stored()
        // A zone other than the stored one, so the assertion can't pass on what was already there.
        val device = profileTimeZone(ZoneId.systemDefault().id)?.takeIf { it != before } ?: if (before == "Pacific/Auckland") "Europe/Oslo" else "Pacific/Auckland"
        try {
            val sync = TimeZoneSync(ProfileApi(http, BuildConfig.SUPABASE_URL, BuildConfig.SUPABASE_KEY) { session.accessToken }::saveTimeZone)
            assertTrue("the PATCH should update the QA profile row", sync.sync(session.user.id, device))
            assertEquals(device, stored())
        } finally {
            http.patch(row) {
                header("apikey", BuildConfig.SUPABASE_KEY); bearerAuth(session.accessToken); header("Prefer", "return=minimal")
                contentType(ContentType.Application.Json)
                setBody(buildJsonObject { put("time_zone", before?.let(::JsonPrimitive) ?: JsonNull) }.toString())
            }
        }
    }
}
