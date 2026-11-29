package com.mytaillog.core.api

import io.ktor.client.HttpClient
import io.ktor.client.call.body
import io.ktor.client.request.bearerAuth
import io.ktor.client.request.get
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.contentType
import io.ktor.http.isSuccess
import kotlinx.serialization.Serializable

/** Ask's allowance (14 D8): questions asked in the last 24 hours against the published cap of 30. */
@Serializable
data class AskAllowance(val used: Int, val cap: Int, val left: Int, val nextFreeAt: String? = null)

/** A confirmed entry the answer relied on; [pageId] opens its page (M-ASK-01 citations). */
@Serializable
data class AskCitation(val id: String, val date: String? = null, val label: String, val snippet: String, val pageId: String? = null)

/** One answer. No [citations] means the confirmed entries don't say (06 M-ASK-01 "No answer"). */
@Serializable
data class AskAnswer(val answer: String, val citations: List<AskCitation> = emptyList(), val allowance: AskAllowance? = null)

/** Ask refused: [status] 429 is the cap (or the shared reading ceiling), with the allowance when the server sent it. */
class AskException(val status: Int, message: String, val allowance: AskAllowance?) : Exception(message)

@Serializable
private data class AskQuestion(val question: String)

@Serializable
private data class AllowanceReply(val allowance: AskAllowance? = null)

@Serializable
private data class AskError(val error: String? = null, val allowance: AskAllowance? = null)

/**
 * Ask (06 M-ASK-01) through the web's Ask route, the same one the desk uses (`/api/aircraft/{id}/ask`, Bearer):
 * online only, answered from confirmed entries with citations. Free with a published cap (M8): the server counts and
 * enforces it and every reply carries the allowance, so the phone never computes its own.
 */
class AskApi(
    private val http: HttpClient,
    private val apiBaseUrl: String,
    private val accessToken: suspend () -> String,
) {
    private fun url(aircraftId: String) = "${apiBaseUrl.trimEnd('/')}/api/aircraft/$aircraftId/ask"

    /** "12 of 30 questions left today", before asking. */
    suspend fun allowance(aircraftId: String): AskAllowance? =
        http.get(url(aircraftId)) { bearerAuth(accessToken()) }.orAskError().body<AllowanceReply>().allowance

    suspend fun ask(aircraftId: String, question: String): AskAnswer =
        http.post(url(aircraftId)) {
            bearerAuth(accessToken())
            contentType(ContentType.Application.Json)
            setBody(AskQuestion(question.trim()))
        }.orAskError().body()

    private suspend fun HttpResponse.orAskError(): HttpResponse {
        if (status.isSuccess()) return this
        val err = runCatching { wireJson.decodeFromString(AskError.serializer(), bodyAsText()) }.getOrNull()
        throw AskException(status.value, err?.error ?: "Asking didn't work. Try again.", err?.allowance)
    }

    companion object {
        /** M-ASK-01: the text reads as a question (ends with "?" or starts with a question word), so the Ask row leads. */
        fun looksLikeQuestion(text: String): Boolean {
            val t = text.trim()
            if (t.isEmpty()) return false
            if (t.endsWith("?")) return true
            val first = t.lowercase().takeWhile { it.isLetter() || it == '\'' }
            return first in QUESTION_WORDS
        }

        private val QUESTION_WORDS = setOf(
            "when", "what", "what's", "whats", "which", "who", "why", "how", "where", "is", "are", "was", "were",
            "did", "does", "do", "has", "have", "had", "can", "should",
        )
    }
}
