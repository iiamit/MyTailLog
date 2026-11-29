package com.mytaillog.core.sync

import com.mytaillog.core.domain.SyncColumns
import kotlinx.io.buffered
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlinx.io.readString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * packages/shared/fixtures/sync-conflicts.json, generated from the server's rules (apps/web lib/sync/mutations.ts):
 * the phone's yours/theirs diff, whether it offers "Keep both changes", and the Keep both push (payload and
 * baseFields) must match the server's for every case, including the aliased types (reading.update, mx.complete,
 * component.remove, squawk.resolve, entry.confirm). Before COR-03 the alias table wasn't ported and the date clashes
 * here read as "changed by me only", so Keep both was offered and overwrote the other person's date.
 */
class ConflictFixturesTest {
    private fun read(name: String): JsonObject {
        val text = SystemFileSystem.source(Path(SYNC_FIXTURES_DIR, name)).buffered().use { it.readString() }
        return Json.parseToJsonElement(text).jsonObject
    }

    private fun JsonElement?.orNull(): JsonElement = this ?: JsonNull
    private fun JsonObject.objOrNull(key: String) = (this[key] as? JsonObject)

    @Test
    fun theGeneratedColumnTableIsTheFixture() {
        val columns = read("sync-columns.json")
        val alias = columns["columnAlias"]!!.jsonObject.mapValues { (_, keys) ->
            keys.jsonObject.mapValues { (_, v) -> if (v is JsonNull) null else v.jsonPrimitive.content }
        }
        assertEquals(alias, SyncColumns.COLUMN_ALIAS)
        val always = columns["alwaysSend"]!!.jsonObject.mapValues { (_, keys) -> keys.jsonArray.map { it.jsonPrimitive.content } }
        assertEquals(always, SyncColumns.ALWAYS_SEND)
        assertEquals(columns["nested"]!!.jsonArray.map { it.jsonPrimitive.content }, SyncColumns.NESTED)
        assertEquals(columns["idKey"]!!.jsonPrimitive.content, SyncColumns.ID_KEY.pattern)
    }

    @Test
    fun everyCaseMatchesTheServer() {
        val cases = read("sync-conflicts.json")["cases"]!!.jsonArray
        assertTrue(cases.size >= 10)
        val types = mutableSetOf<String>()
        for (c in cases.map { it.jsonObject }) {
            val name = c["name"]!!.jsonPrimitive.content
            val input = c["input"]!!.jsonObject
            val expected = c["expected"]!!.jsonObject
            val type = input["type"]!!.jsonPrimitive.content
            types += type
            val payload = input["payload"]!!.jsonObject
            val baseRow = input.objOrNull("baseRow")
            val serverRow = input.objOrNull("serverRow")

            val diffs = Conflicts.diff(baseRow, payload, serverRow, type)
            val want = expected["diffs"] as JsonArray
            assertEquals(want.map { it.jsonObject["field"]!!.jsonPrimitive.content }, diffs.map { it.field }, "$name: fields")
            for ((d, w) in diffs.zip(want.map { it.jsonObject })) {
                assertEquals(w["base"].orNull(), d.base.orNull(), "$name: ${d.field} base")
                assertEquals(w["mine"].orNull(), d.mine, "$name: ${d.field} mine")
                assertEquals(w["theirs"].orNull(), d.theirs.orNull(), "$name: ${d.field} theirs")
                assertEquals(w["theirsKnown"]!!.jsonPrimitive.boolean, d.theirsKnown, "$name: ${d.field} theirsKnown")
                assertEquals(w["changedByMe"]!!.jsonPrimitive.boolean, d.changedByMe, "$name: ${d.field} changedByMe")
                assertEquals(w["changedByThem"]!!.jsonPrimitive.boolean, d.changedByThem, "$name: ${d.field} changedByThem")
                assertEquals(w["clash"]!!.jsonPrimitive.boolean, d.clash, "$name: ${d.field} clash")
                assertEquals(w["alwaysSent"]!!.jsonPrimitive.boolean, d.alwaysSent, "$name: ${d.field} alwaysSent")
            }
            assertEquals(expected["canKeepBoth"]!!.jsonPrimitive.boolean, Conflicts.canKeepBoth(diffs), "$name: canKeepBoth")

            expected.objOrNull("keepBoth")?.let { kb ->
                val merged = Conflicts.onlyMine(payload, baseRow, type)
                assertEquals(kb["payload"], merged, "$name: keep both payload")
                assertEquals(kb["baseFields"], Conflicts.baseFields(merged, baseRow, type), "$name: keep both baseFields")
            }
            val naive = expected["naiveKeepBoth"]!!.jsonObject
            assertEquals(naive["baseFields"], Conflicts.baseFields(payload, baseRow, type), "$name: naive baseFields")
        }
        for (t in listOf("reading.update", "mx.complete", "component.remove", "squawk.resolve", "entry.confirm")) assertTrue(t in types, t)
    }
}
