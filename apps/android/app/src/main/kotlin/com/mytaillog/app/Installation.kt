package com.mytaillog.app

import android.content.Context
import android.content.SharedPreferences
import java.util.UUID

/**
 * This install's id for POST /api/push (migration 0228, docs/mobile-and-sync.md): a UUID made once and sent with every
 * registration, so a push token bound to this install moves only to a caller that sends the same id.
 *
 * Kept in its own app-private preferences file. The manifest turns Auto Backup off and data_extraction_rules.xml
 * excludes every domain from cloud backup and device transfer, so a restore onto another phone makes its own id.
 * It names the install, not the account: sign-out (Account.signOut, wipeUserFiles, Push.unregister) leaves it, because
 * a new id on the same phone would make the server refuse that phone's token to the next account on it (409).
 */
object InstallationId {
    const val PREFS = "installation"
    private const val KEY = "id"

    fun get(context: Context): String? = get(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE))

    /** The stored id, made and stored on first use (and when what is stored isn't a UUID). */
    @Synchronized
    fun get(prefs: SharedPreferences): String? {
        prefs.getString(KEY, null)?.let { stored -> parse(stored)?.let { return it } }
        val id = UUID.randomUUID().toString()
        // commit, not apply: the id is sent right after, and a process killed before an apply lands would make another.
        return id.takeIf { prefs.edit().putString(KEY, id).commit() }
    }

    private fun parse(s: String): String? = runCatching { UUID.fromString(s) }.getOrNull()
        ?.toString()?.takeIf { it.equals(s, ignoreCase = true) }
}
