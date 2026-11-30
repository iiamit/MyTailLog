package com.mytaillog.core.api

import io.ktor.client.HttpClient
import io.ktor.client.request.bearerAuth
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.http.ContentType
import io.ktor.http.contentType
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * GRO-12: the campaign of the store link this install came from, from Play's install referrer
 * (`utm_source=…&utm_medium=…&utm_campaign=…`). No tracking SDK and no device identifier: only the three tags the
 * store link carried. The App Store's campaign and provider tokens are reported only in App Store Connect, so iOS
 * has nothing to read.
 */
data class StoreCampaign(val source: String, val medium: String? = null, val campaign: String? = null)

private const val MAX_TAG = 64
private val TAG = Regex("""^[\w.\-:+ ]+$""")

/** A short printable tag, as the web keeps them (apps/web/src/lib/signupSource.ts clean), or null. */
internal fun cleanTag(value: String?): String? = value?.trim()?.take(MAX_TAG)?.takeIf { it.isNotEmpty() && TAG.matches(it) }

/** Percent-decoding of one query value ('+' is a space). Malformed escapes are kept as written. */
internal fun decodeQueryValue(raw: String): String {
    val bytes = ArrayList<Byte>(raw.length)
    var i = 0
    while (i < raw.length) {
        val c = raw[i]
        if (c == '%' && i + 2 < raw.length) {
            val hex = raw.substring(i + 1, i + 3).toIntOrNull(16)
            if (hex != null) { bytes += hex.toByte(); i += 3; continue }
        }
        if (c == '+') bytes += ' '.code.toByte() else c.toString().encodeToByteArray().forEach { bytes += it }
        i++
    }
    return bytes.toByteArray().decodeToString()
}

/**
 * The campaign in a Play install referrer, or null when there is none to record: empty, no utm_source, or Play's
 * own organic tag (`utm_source=google-play&utm_medium=organic`, reported for an install from no campaign link).
 * The referrer may arrive percent-encoded once more as a whole; both forms are read.
 */
fun parsePlayReferrer(referrer: String?): StoreCampaign? {
    var text = referrer?.trim().orEmpty()
    if (text.isEmpty()) return null
    if ('=' !in text && "%3D" in text.uppercase()) text = decodeQueryValue(text)
    val tags = text.split('&').mapNotNull { pair ->
        val eq = pair.indexOf('=')
        if (eq <= 0) null else pair.substring(0, eq) to decodeQueryValue(pair.substring(eq + 1))
    }.groupBy({ it.first }, { it.second }).mapValues { it.value.first() }
    val source = cleanTag(tags["utm_source"]) ?: return null
    val medium = cleanTag(tags["utm_medium"])
    if (source == "google-play" && (medium == null || medium == "organic")) return null
    return StoreCampaign(source, medium, cleanTag(tags["utm_campaign"]))
}

/** The request body POST /api/growth/install-source takes (apps/web/src/lib/signupSource.ts sourceFromStore). */
fun installSourceBody(store: String, c: StoreCampaign): JsonObject = buildJsonObject {
    put("store", store)
    put("utm_source", c.source)
    c.medium?.let { put("utm_medium", it) }
    c.campaign?.let { put("utm_campaign", it) }
}

/**
 * POST /api/growth/install-source with the caller's bearer token. The server keeps the first source on a brand-new
 * account and answers 204 either way, so the caller sends once. Throws [ApiHttpException] on a refusal, and lets a
 * transport failure through, so the caller can tell "try again later" from "done".
 */
class InstallSourceApi(
    private val http: HttpClient,
    private val apiBaseUrl: String,
    private val accessToken: suspend () -> String,
) {
    suspend fun send(store: String, campaign: StoreCampaign) {
        val res = http.post("${apiBaseUrl.trimEnd('/')}/api/growth/install-source") {
            bearerAuth(accessToken())
            contentType(ContentType.Application.Json)
            setBody(installSourceBody(store, campaign))
        }
        if (res.status.value !in 200..299) throw ApiHttpException(res.status.value, "install source refused")
    }
}
