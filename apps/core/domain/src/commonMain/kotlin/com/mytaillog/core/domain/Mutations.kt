package com.mytaillog.core.domain

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * The mutation catalogue of apps/web/src/lib/sync/mutations.ts (MUTATIONS). The server is the authority; the build
 * generates [MutationCatalogue] from packages/shared/fixtures/mutations.json (written from the server's table by
 * build-sync-fixtures.ts), so this copy cannot drift. It lets the phone refuse online-only types before queueing them
 * and attach `base` where the server will demand it.
 */
object Mutations {
    enum class Base { Never, Always, IfId }

    /** `anyRole`: viewers may send it too (it writes only the sender's own rows, 09 §5.3). */
    data class Rule(val base: Base, val online: Boolean = false, val anyRole: Boolean = false)

    const val MAX_PER_PUSH = MutationCatalogue.MAX_PER_PUSH

    val catalogue: Map<String, Rule> = MutationCatalogue.TYPES

    fun isKnown(type: String): Boolean = type in catalogue

    /** Online-only types are never queued (00 §3 rule 7, 05 §6.5). */
    fun isOnlineOnly(type: String): Boolean = catalogue[type]?.online == true

    /** Whether this mutation changes an existing row and so must carry `base`. */
    fun needsBase(type: String, payload: JsonObject): Boolean = when (catalogue[type]?.base) {
        Base.Always -> true
        Base.IfId -> (payload["id"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.isNotEmpty() == true
        else -> false
    }
}
