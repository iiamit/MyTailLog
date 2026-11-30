package com.mytaillog.core.api

import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.request.HttpRequestData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.OutgoingContent
import kotlinx.coroutines.test.runTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull

class InstallSourceApiTest {
    @Test
    fun readsTheCampaignTagsOfAPlayReferrer() {
        assertEquals(
            StoreCampaign("reddit", "social", "launch 2.0"),
            parsePlayReferrer("utm_source=reddit&utm_medium=social&utm_campaign=launch%202.0&gclid=ignored"),
        )
        assertEquals(StoreCampaign("aso", null, "spring fly-in"), parsePlayReferrer("utm_campaign=spring+fly-in&utm_source=aso"))
    }

    @Test
    fun readsAReferrerEncodedOnceMoreAsAWhole() {
        assertEquals(StoreCampaign("forum", "post", null), parsePlayReferrer("utm_source%3Dforum%26utm_medium%3Dpost"))
    }

    @Test
    fun organicEmptyAndUntaggedInstallsRecordNothing() {
        assertNull(parsePlayReferrer("utm_source=google-play&utm_medium=organic"))
        assertNull(parsePlayReferrer("utm_source=google-play"))
        assertNull(parsePlayReferrer(""))
        assertNull(parsePlayReferrer(null))
        assertNull(parsePlayReferrer("utm_campaign=x"))
        assertNull(parsePlayReferrer("garbage"))
    }

    @Test
    fun tagsAreCleanedLikeTheWebs() {
        assertEquals("x".repeat(64), parsePlayReferrer("utm_source=" + "x".repeat(80))!!.source)
        assertNull(parsePlayReferrer("utm_source=aso&utm_campaign=%3Cscript%3E")!!.campaign)
        assertNull(parsePlayReferrer("utm_source=%3Cb%3E"))
    }

    private val requests = mutableListOf<HttpRequestData>()
    private fun api(status: HttpStatusCode) = InstallSourceApi(
        createHttpClient(MockEngine { req -> requests += req; respond("", status) }),
        apiBaseUrl = "https://api.example/",
        accessToken = { "tok" },
    )

    @Test
    fun sendsTheTagsToTheProfileRouteWithTheBearerToken() = runTest {
        api(HttpStatusCode.NoContent).send("play", StoreCampaign("aso", null, "launch"))
        val req = requests.single()
        assertEquals(HttpMethod.Post, req.method)
        assertEquals("https://api.example/api/growth/install-source", req.url.toString())
        assertEquals("Bearer tok", req.headers[HttpHeaders.Authorization])
        assertEquals(
            """{"store":"play","utm_source":"aso","utm_campaign":"launch"}""",
            (req.body as OutgoingContent.ByteArrayContent).bytes().decodeToString(),
        )
    }

    @Test
    fun aRefusalThrowsSoTheCallerCanTellItFromSuccess() = runTest {
        val e = assertFailsWith<ApiHttpException> { api(HttpStatusCode.BadRequest).send("play", StoreCampaign("aso")) }
        assertEquals(400, e.status)
    }
}
