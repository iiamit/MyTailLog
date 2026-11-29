package com.mytaillog.core.sync

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** 05 §29.3 step 2: the previous version's work is imported only for the account whose session it kept. */
class LegacySessionTest {
    private val me = "00000000-0000-4000-8000-0000000000a1"
    private val dana = "00000000-0000-4000-8000-0000000000b2"

    private fun session(userId: String) =
        """{"access_token":"x.y.z","token_type":"bearer","expires_at":1900000000,"refresh_token":"r","user":{"id":"$userId","email":"someone@example.test"}}"""

    /** A JWT whose payload is {"sub": "<userId>"} (header and signature are not checked: this is only a hint of whose it is). */
    private fun jwt(userId: String): String {
        val payload = """{"sub":"$userId","role":"authenticated"}""".encodeToByteArray()
        val alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
        val sb = StringBuilder()
        var i = 0
        while (i < payload.size) {
            val b = (payload[i].toInt() and 0xFF shl 16) or ((payload.getOrNull(i + 1)?.toInt() ?: 0) and 0xFF shl 8) or ((payload.getOrNull(i + 2)?.toInt() ?: 0) and 0xFF)
            val n = minOf(3, payload.size - i) + 1
            for (k in 0 until n) sb.append(alphabet[(b shr (18 - 6 * k)) and 0x3F])
            i += 3
        }
        return "eyJhbGciOiJIUzI1NiJ9.$sb.sig"
    }

    @Test
    fun onlyTheSupabaseSessionItemCounts() {
        assertTrue(LegacySession.isSessionKey("capacitor-storage_sb-abcdefghijklmnop-auth-token"))
        assertFalse(LegacySession.isSessionKey("capacitor-storage_sb-abcdefghijklmnop-auth-token-code-verifier"))
        assertFalse(LegacySession.isSessionKey("sb-abcdefghijklmnop-auth-token"))
        assertFalse(LegacySession.isSessionKey("capacitor-storage_mytaillog:choice"))
    }

    @Test
    fun theUserIdComesFromTheStoredSession() {
        assertEquals(me, LegacySession.userId(session(me)))
        assertEquals(me, LegacySession.userId("""{"currentSession":{"user":{"id":"$me"}},"expiresAt":1}"""))
        assertEquals(me, LegacySession.userId("""{"access_token":"${jwt(me)}"}"""))
        assertNull(LegacySession.userId("not json"))
        assertNull(LegacySession.userId("""{"user":{"id":""}}"""))
        assertNull(LegacySession.userId("""{"access_token":"garbage"}"""))
        assertNull(LegacySession.userId("[]"))
    }

    @Test
    fun aSameUserSessionAllowsTheImport() {
        assertEquals(LegacyOwner.Same, LegacySession.ownership(listOf(session(me)), me))
    }

    @Test
    fun anotherUsersSessionNeverUploadsUnderThisAccount() {
        assertEquals(LegacyOwner.Other, LegacySession.ownership(listOf(session(dana)), me))
    }

    @Test
    fun noReadableOrDisagreeingSessionsAreUnknown() {
        assertEquals(LegacyOwner.Unknown, LegacySession.ownership(emptyList(), me))
        assertEquals(LegacyOwner.Unknown, LegacySession.ownership(listOf("{}", "broken"), me))
        // Two projects' sessions naming different accounts: can't tell whose the work is.
        assertEquals(LegacyOwner.Unknown, LegacySession.ownership(listOf(session(me), session(dana)), me))
        // Unreadable items beside one readable session don't hide it.
        assertEquals(LegacyOwner.Same, LegacySession.ownership(listOf("broken", session(me)), me))
    }
}
