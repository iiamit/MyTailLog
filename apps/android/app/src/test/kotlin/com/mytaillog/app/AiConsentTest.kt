package com.mytaillog.app

import com.mytaillog.core.api.createHttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.*
import io.ktor.http.content.TextContent
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class AiConsentTest {
    @Test fun invalidAuthenticationAndPermissionNeverUseCachedApproval() {
        assertTrue(permitsAiOfflineFallback(java.io.IOException()))
        assertTrue(permitsAiOfflineFallback(AiConsentHttpException(503)))
        for (status in listOf(401, 403, 409)) assertFalse(permitsAiOfflineFallback(AiConsentHttpException(status)))
        assertFalse(permitsAiOfflineFallback(IllegalStateException("invalid response")))
    }
    @Test fun existingAccountsAreExemptWithoutFabricatedConsent() {
        val status = AiConsentStatus("fixture", "2026-12-04", emptyList(), false, true)
        assertTrue(status.allowsAccess)
        assertTrue(status.permitsAccess("fixture"))
        assertFalse(status.permitsAccess("another-account"))
        assertFalse(status.consented)
        assertFalse(status.copy(exempt = false).allowsAccess)
        assertTrue(status.copy(exempt = false, consented = true).allowsAccess)
    }
    @Test fun permissionUsesAuthenticatedVersionedProviderContract() = runBlocking {
        val providers = listOf(AiConsentProvider("anthropic", "Anthropic", "https://www.anthropic.com/legal/privacy"))
        val http = createHttpClient(MockEngine { request ->
            assertEquals("Bearer test-token", request.headers[HttpHeaders.Authorization])
            assertEquals("/api/settings/ai-consent", request.url.encodedPath)
            if (request.method == HttpMethod.Put) {
                val body = Json.parseToJsonElement((request.body as TextContent).text).jsonObject
                assertEquals("fixture", body["userId"]!!.jsonPrimitive.content)
                assertEquals("2026-12-04", body["version"]!!.jsonPrimitive.content)
                assertEquals("anthropic", body["providers"]!!.jsonArray.single().jsonPrimitive.content)
                assertFalse(body["granted"]!!.jsonPrimitive.boolean)
            }
            respond("""{"userId":"fixture","version":"2026-12-04","providers":[],"consented":false,"exempt":false}""", HttpStatusCode.OK, headersOf(HttpHeaders.ContentType, "application/json"))
        })
        val api = AiConsentApi(http, "https://example.test", { "test-token" })
        assertFalse(api.status().allowsAccess)
        assertFalse(api.set(AiConsentStatus("fixture", "2026-12-04", providers, true, false), false).allowsAccess)
        assertEquals(1, api.revision.value)
        assertFalse(api.lastMutation!!.allowsAccess)
        http.close()
    }
}
