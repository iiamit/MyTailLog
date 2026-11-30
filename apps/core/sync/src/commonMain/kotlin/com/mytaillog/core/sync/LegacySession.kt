package com.mytaillog.core.sync

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/** Whether the previous version's unsent work belongs to the account signed in now (05 §29.3 step 2). */
enum class LegacyOwner {
    /** The old app's stored session is this user's: the import may run. */
    Same,
    /** The old session is another account's: never uploaded under this one. Keep for now or delete. */
    Other,
    /** No old session could be read (or the ones found disagree): never uploaded. Keep for now or delete. */
    Unknown,
}

/**
 * Whose work the previous version left (05 §29.3 step 2). apps/mobile/src/supabase.ts keeps the Supabase session in
 * `@aparajita/capacitor-secure-storage` (8.x) under its key prefix `capacitor-storage_` plus supabase-js's storage key
 * `sb-<project ref>-auth-token`; the value is supabase-js's session JSON, whose `user.id` is the account.
 *
 * - iOS: a generic-password Keychain item written by KeychainSwift (no service, no key prefix of its own), whose account
 *   is the prefixed key and whose data is the UTF-8 session text. Both apps share the bundle id, so the native app reads
 *   the same item.
 * - Android: SharedPreferences [ANDROID_PREFS]; each value is `base64(ciphertext) + U+0010 + base64(iv)` (android.util
 *   Base64, no padding, no wrap), AES/GCM/NoPadding with a 128-bit tag under the AndroidKeyStore secret key whose alias
 *   is the same prefixed key.
 *
 * The old app's sign-out deleted its queue (apps/mobile/src/sync-apply.ts signOutStatements), so unsent work still in
 * its database was made by the session still stored. Only a matching user id lets the import run; nothing here is sent
 * anywhere, and the old storage is only read.
 */
object LegacySession {
    const val KEY_PREFIX = "capacitor-storage_"
    const val ANDROID_PREFS = "WSSecureStorageSharedPreferences"
    const val ANDROID_IV_SEPARATOR = '\u0010'

    /** The Supabase session item (not its PKCE code verifier, nor any other item the old app kept). */
    fun isSessionKey(key: String): Boolean = key.startsWith(KEY_PREFIX + "sb-") && key.endsWith("-auth-token")

    /**
     * The user id in one stored session: `user.id` (supabase-js 2), else `currentSession.user.id` (older builds), else
     * the `sub` claim of `access_token`. Null when none can be read.
     */
    fun userId(session: String): String? {
        val o = runCatching { Json.parseToJsonElement(session) as? JsonObject }.getOrNull() ?: return null
        fun JsonObject.obj(k: String) = this[k] as? JsonObject
        fun JsonObject.str(k: String) = (this[k] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
        o.obj("user")?.str("id")?.let { return it }
        o.obj("currentSession")?.obj("user")?.str("id")?.let { return it }
        val token = o.str("access_token") ?: o.obj("currentSession")?.str("access_token") ?: return null
        return jwtSubject(token)
    }

    /** The one account every readable session names; null when there is none, or when they disagree. */
    fun owner(sessions: Collection<String>): String? = sessions.mapNotNull(::userId).distinct().singleOrNull()

    /** [sessions] are the stored session texts the platform could read; [signedIn] is the account signed in now. */
    fun ownership(sessions: Collection<String>, signedIn: String): LegacyOwner {
        val owner = owner(sessions) ?: return LegacyOwner.Unknown
        return if (owner == signedIn) LegacyOwner.Same else LegacyOwner.Other
    }

    private fun jwtSubject(token: String): String? {
        val payload = token.split('.').getOrNull(1) ?: return null
        val text = base64UrlDecode(payload)?.decodeToString() ?: return null
        val o = runCatching { Json.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: return null
        return (o["sub"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() }
    }

    private const val ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"

    /** Base64url without padding (a JWT segment); standard-alphabet characters are accepted too. Null on bad input. */
    internal fun base64UrlDecode(s: String): ByteArray? {
        val out = ArrayList<Byte>(s.length * 3 / 4)
        var buffer = 0
        var bits = 0
        for (ch in s.trimEnd('=')) {
            val v = when (ch) { '+' -> 62; '/' -> 63; else -> ALPHABET.indexOf(ch) }
            if (v < 0) return null
            buffer = ((buffer shl 6) or v) and 0xFFFF
            bits += 6
            if (bits >= 8) {
                bits -= 8
                out.add(((buffer shr bits) and 0xFF).toByte())
            }
        }
        return out.toByteArray()
    }
}
