package com.mytaillog.core.domain

import com.mytaillog.core.domain.due.ALGO_VERSION
import com.mytaillog.core.domain.due.DueInput
import com.mytaillog.core.domain.due.StatusBody
import com.mytaillog.core.domain.due.computeStatus
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * The spec oracle (TST-07): packages/shared/fixtures/oracle.json holds the worked examples of 09 §3 and 12 §4 with
 * values written by hand, not generated from the TypeScript engine, so both engines are held to the spec itself.
 * apps/web/test/due-oracle.test.ts checks the same file with the same path grammar.
 */
class DueOracleTest {
    private val json = Json { ignoreUnknownKeys = true; explicitNulls = true; encodeDefaults = true }

    /** `a.b`, `a[2]`, `a[key=mx:x]`, and a final `.length` on an array; a missing step is null (due-oracle.test.ts). */
    private fun resolve(root: JsonElement, path: String): JsonElement {
        var cur: JsonElement = root
        for (seg in path.split(".")) {
            val m = Regex("^([^\\[\\]]*)((?:\\[[^\\]]*\\])*)$").find(seg) ?: error("bad path segment $seg in $path")
            val field = m.groupValues[1]
            val brackets = m.groupValues[2]
            if (field == "length" && cur is JsonArray && brackets.isEmpty()) return JsonPrimitive(cur.size)
            if (field.isNotEmpty()) cur = (cur as? JsonObject)?.get(field) ?: JsonNull
            for (b in Regex("\\[[^\\]]*\\]").findAll(brackets).map { it.value.drop(1).dropLast(1) }) {
                val arr = cur as? JsonArray ?: return JsonNull
                val eq = b.indexOf('=')
                cur = if (eq < 0) arr.getOrNull(b.toInt()) ?: JsonNull
                else arr.firstOrNull { el ->
                    val v = (el as? JsonObject)?.get(b.substring(0, eq))
                    v is JsonPrimitive && v !is JsonNull && v.content == b.substring(eq + 1)
                } ?: JsonNull
            }
        }
        return cur
    }

    @Test
    fun theSpecOracleHoldsForTheKotlinEngine() {
        val file = Json.parseToJsonElement(JsonDiff.read("oracle.json")).jsonObject
        assertEquals(ALGO_VERSION, JsonDiff.int(file["algoVersion"]), "oracle.json is written for this algorithm version")
        val wrong = mutableListOf<String>()
        var checks = 0
        for (c in file["cases"]!!.jsonArray.map { it.jsonObject }) {
            val input = json.decodeFromJsonElement(DueInput.serializer(), c["input"]!!)
            val body = json.encodeToJsonElement(StatusBody.serializer(), computeStatus(input, c["today"]!!.jsonPrimitive.content))
            for ((path, want) in c["expect"]!!.jsonObject) {
                checks++
                val got = resolve(body, path)
                JsonDiff.both(want, got)?.let { wrong.add("${c["name"]!!.jsonPrimitive.content}: $path$it") }
            }
        }
        assertTrue(wrong.isEmpty(), "${wrong.size} of $checks oracle values differ:\n" + wrong.joinToString("\n"))
        assertTrue(checks >= 100, "$checks oracle checks")
    }

    @Test
    fun thePathGrammar() {
        val body = Json.parseToJsonElement("""{"items":[{"key":"mx:a","n":1},{"key":"mx:b","n":2}],"e":[[0,17]]}""")
        assertEquals("2", resolve(body, "items[key=mx:b].n").jsonPrimitive.content)
        assertEquals("mx:b", resolve(body, "items[1].key").jsonPrimitive.content)
        assertEquals("2", resolve(body, "items.length").jsonPrimitive.content)
        assertEquals("17", resolve(body, "e[0][1]").jsonPrimitive.content)
        assertEquals(JsonNull, resolve(body, "items[key=mx:z].n"))
        assertEquals(JsonNull, resolve(body, "nope.deeper"))
    }
}
