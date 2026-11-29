package com.mytaillog.core.sync

import com.mytaillog.core.domain.SyncColumns
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject

/**
 * One field of a conflict: what the owner saw (base), what they set (mine), what the server holds (theirs).
 * [theirsKnown]: the server row has this column, so "changed by them" is known rather than guessed.
 * [alwaysSent]: Keep both re-sends it even when it equals the base ([SyncColumns.ALWAYS_SEND]).
 */
data class FieldDiff(
    val field: String, val base: JsonElement?, val mine: JsonElement, val theirs: JsonElement?,
    val theirsKnown: Boolean = theirs != null, val alwaysSent: Boolean = false,
) {
    val changedByMe get() = !same(mine, base)
    val changedByThem get() = !same(theirs, base)
    /** Both changed it, to different values: "Keep both changes" is not offered. */
    val clash get() = changedByMe && changedByThem && !same(mine, theirs)
    /** Keep both writes this field and the other person moved it to something else. */
    internal val blocksKeepBoth get() = (changedByMe || alwaysSent) && (!theirsKnown || (changedByThem && !same(mine, theirs)))
}

private fun same(a: JsonElement?, b: JsonElement?) = (a ?: JsonNull) == (b ?: JsonNull)

/**
 * The three-way diff behind M-SYS-01 (05 §6.6) and "Keep both changes" (09 §5.5). Payload keys map to columns as
 * `mineFields` does in apps/web/src/lib/sync/mutations.ts: snake_case, except the per-type aliases in [SyncColumns]
 * (`reading.update` date → reading_date, …), which are generated from packages/shared/fixtures/sync-columns.json.
 * packages/shared/fixtures/sync-conflicts.json holds these rules to the server's (ConflictFixturesTest).
 */
object Conflicts {
    private val ID_KEY = SyncColumns.ID_KEY
    private val NESTED = SyncColumns.NESTED
    private fun snake(k: String) = k.replace(Regex("[A-Z]")) { "_" + it.value.lowercase() }

    /** The column a payload key writes on the target row; null when it lands on another row (mx.complete's entry fields). */
    fun column(key: String, type: String?): String? {
        val alias = type?.let { SyncColumns.COLUMN_ALIAS[it] } ?: emptyMap()
        return if (key in alias) alias[key] else snake(key)
    }

    private fun rowPart(payload: JsonObject) = NESTED.firstNotNullOfOrNull { payload[it] as? JsonObject } ?: payload

    /** The row-shaped fields a payload sets, keyed by column. */
    fun mine(payload: JsonObject, type: String? = null): Map<String, JsonElement> = buildMap {
        for ((k, v) in rowPart(payload)) {
            if (ID_KEY.containsMatchIn(k)) continue
            val col = column(k, type) ?: continue
            put(col, v)
        }
    }

    private fun alwaysSent(type: String?) = type?.let { SyncColumns.ALWAYS_SEND[it] } ?: emptyList()

    fun diff(baseRow: JsonObject?, payload: JsonObject, serverRow: JsonObject?, type: String? = null): List<FieldDiff> {
        val always = alwaysSent(type).mapNotNull { column(it, type) }.toSet()
        return mine(payload, type).map { (col, v) ->
            FieldDiff(col, baseRow?.get(col), v, serverRow?.get(col), serverRow?.containsKey(col) == true, col in always)
        }
    }

    /**
     * Every field the Keep both push writes (the owner's changes, plus [SyncColumns.ALWAYS_SEND] fields) can be checked
     * on the server row, and the other person didn't move any of them to a different value.
     */
    fun canKeepBoth(diffs: List<FieldDiff>) = diffs.none { it.blocksKeepBoth }

    /**
     * "Keep both changes": re-submit only the fields the owner actually changed, so the other person's edits to the
     * rest survive. Identity keys, keys that land on another row, and [SyncColumns.ALWAYS_SEND] keys (the server
     * defaults an absent one, e.g. mx.complete hours to null) stay.
     */
    fun onlyMine(payload: JsonObject, baseRow: JsonObject?, type: String? = null): JsonObject {
        val nestedKey = NESTED.firstOrNull { payload[it] is JsonObject }
        val always = alwaysSent(type)
        fun keep(src: JsonObject) = JsonObject(src.filter { (k, v) ->
            if (ID_KEY.containsMatchIn(k) || k in always) return@filter true
            val col = column(k, type)
            col == null || !same(v, baseRow?.get(col))
        })
        return if (nestedKey != null) JsonObject(payload + (nestedKey to keep(payload[nestedKey] as JsonObject))) else keep(payload)
    }

    /**
     * `baseFields` of a Keep both push: the base value of every row field it re-sends, keyed like the payload. The
     * server refuses the push if any of those fields moved since (apps/web lib/sync/v2.ts keepBothHolds).
     */
    fun baseFields(payload: JsonObject, baseRow: JsonObject?, type: String? = null): JsonObject = JsonObject(buildMap {
        for (k in rowPart(payload).keys) {
            if (ID_KEY.containsMatchIn(k)) continue
            val col = column(k, type) ?: continue
            put(k, baseRow?.get(col) ?: JsonNull)
        }
    })
}
