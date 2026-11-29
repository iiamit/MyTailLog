package com.mytaillog.core.api

import io.ktor.client.HttpClient
import io.ktor.client.request.bearerAuth
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.http.ContentType
import io.ktor.http.contentType
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.Serializable

/**
 * What a deletion attempt came to; the phones map each to copy (06 M-SYS-02) and never show raw server text.
 * [NeedsSupport] is the server's 409 `signed_entries`: the account has logbook entries signed in MyTailLog, which
 * can't be deleted automatically, so retrying never helps and the owner emails [SUPPORT_EMAIL] instead.
 */
enum class DeletionOutcome { Deleted, NoSignal, SignedOut, NeedsSupport, Refused, ServerError }

/** Where an owner whose account can't be deleted from the phone writes (the server's 409 copy names it too). */
const val SUPPORT_EMAIL = "support@mytaillog.com"

@Serializable
private data class DeletionRequest(val confirm: String)

/**
 * Account deletion from the phone (05 §8.6, App Store 5.1.1(v), Play's account-deletion rule): `POST /api/account/delete`
 * with `{"confirm":"delete"}` and the caller's own bearer token. Online only; the caller wipes this phone's copy only
 * after [DeletionOutcome.Deleted].
 */
class AccountApi(
    private val http: HttpClient,
    private val baseUrl: String,
    private val accessToken: suspend () -> String,
) {
    suspend fun deleteAccount(): DeletionOutcome {
        val response = try {
            http.post("${baseUrl.trimEnd('/')}/api/account/delete") {
                bearerAuth(accessToken())
                contentType(ContentType.Application.Json)
                setBody(DeletionRequest(CONFIRM_WORD))
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return DeletionOutcome.NoSignal
        }
        return when (val s = response.status.value) {
            in 200..299 -> DeletionOutcome.Deleted
            401 -> DeletionOutcome.SignedOut
            409 -> DeletionOutcome.NeedsSupport
            in 400..499 -> DeletionOutcome.Refused
            else -> if (s == 408) DeletionOutcome.NoSignal else DeletionOutcome.ServerError
        }
    }

    companion object {
        /** The word the owner types, and what the server's `confirm` must say (any case). */
        const val CONFIRM_WORD = "delete"

        /** Whether the typed confirmation unlocks Delete: "delete" in any case, spaces around it ignored. */
        fun confirms(typed: String): Boolean = typed.trim().equals(CONFIRM_WORD, ignoreCase = true)
    }
}
