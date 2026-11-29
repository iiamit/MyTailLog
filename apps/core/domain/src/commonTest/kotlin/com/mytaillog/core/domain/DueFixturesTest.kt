package com.mytaillog.core.domain

import com.mytaillog.core.domain.due.ALGO_VERSION
import com.mytaillog.core.domain.due.DueInput
import com.mytaillog.core.domain.due.PlanResult
import com.mytaillog.core.domain.due.StatusBody
import com.mytaillog.core.domain.due.computeStatus
import com.mytaillog.core.domain.due.planDate
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.test.fail

/**
 * Runs every due-engine fixture (packages/shared/fixtures, generated from the TypeScript engine) through the Kotlin
 * port, on the Android host and the iOS simulator (TST-07):
 * - each file's `algoVersion` must be this engine's [ALGO_VERSION];
 * - each case's readable `expected` view must match (keys it names), and its `full` body must match both ways, so a
 *   field added, dropped or changed on one side only fails;
 * - due-fuzz.json.gz (about 2,000 seeded random inputs) must match both ways, body and plan;
 * - manifest.json's offline rules (09 §3.12) must each have their fixtures here.
 * On a failure, rebuild the TypeScript side of a case with
 * `cd apps/web && node --import tsx ../../packages/shared/scripts/build-due-fixtures.ts --case "<name>"`.
 */
class DueFixturesTest {
    private val files = listOf(
        "due-calendar", "due-hours", "status-thresholds", "projection", "verdict", "visits", "plan-date", "visit-risk",
        "snapshot-N734DM-2026-11-18",
    )
    private val json = Json { ignoreUnknownKeys = true; explicitNulls = true; encodeDefaults = true }

    private fun status(input: DueInput, today: String, plan: Boolean): JsonElement = json.encodeToJsonElement(
        StatusBody.serializer(),
        if (plan) computeStatus(input, today, horizonMonths = 24, visitLimit = 6) else computeStatus(input, today),
    )

    private fun plan(input: DueInput, today: String, p: JsonObject): JsonElement = json.encodeToJsonElement(
        PlanResult.serializer(),
        planDate(
            computeStatus(input, today, horizonMonths = 24, visitLimit = 6),
            p["date"]!!.jsonPrimitive.content,
            (p["hoursPerWeek"] as? JsonPrimitive)?.doubleOrNull,
        ),
    )

    private fun report(failures: List<String>, total: Int, what: String) {
        if (failures.isEmpty()) return
        // Group by where the bodies part, so one root cause across many cases reads as one line.
        val byPath = failures.groupingBy { it.substringAfter(" @ ").substringBefore(" (").replace(Regex("\\[[^\\]]*\\]"), "[]") }.eachCount()
        fail(
            "${failures.size} of $total $what differ.\nBy path: " +
                byPath.entries.sortedByDescending { it.value }.take(15).joinToString { "${it.key} ×${it.value}" } +
                "\n" + failures.take(30).joinToString("\n"),
        )
    }

    @Test
    fun everyDueFixtureMatchesTheKotlinEngine() {
        var total = 0
        val failures = mutableListOf<String>()
        for (name in files) {
            val file = Json.parseToJsonElement(JsonDiff.read("$name.json")).jsonObject
            assertEquals(ALGO_VERSION, JsonDiff.int(file["algoVersion"]), "$name.json algoVersion: regenerate or port the rule change")
            for (c in file["cases"]!!.jsonArray) {
                val o = c.jsonObject
                val label = "$name: ${o["name"]!!.jsonPrimitive.content}"
                val input = json.decodeFromJsonElement(DueInput.serializer(), o["input"]!!)
                val today = o["today"]!!.jsonPrimitive.content
                // plan-date: input._plan = { date, hoursPerWeek }, status with Plan ahead's visit options (24 months, 6).
                val p = o["input"]!!.jsonObject["_plan"] as? JsonObject
                val body = status(input, today, p != null)
                val expected = o["expected"]!!
                val viewDiff = when {
                    p != null -> JsonDiff.both(expected, plan(input, today, p))
                    name.startsWith("snapshot-") -> JsonDiff.both(expected, body)
                    else -> JsonDiff.subset(expected, body)
                }
                viewDiff?.let { failures.add("$label @ $it") }
                o["full"]?.let { full -> JsonDiff.both(full, body)?.let { failures.add("$label (full) @ $it") } }
                total++
            }
        }
        report(failures, total, "cases")
        assertTrue(total >= 100, "$total cases")
    }

    @Test
    fun theFuzzCasesMatchBothWays() {
        // One case per line (build-due-fixtures.ts buildFuzz): parse the header, then each line on its own.
        val lines = JsonDiff.read("due-fuzz.json.gz").split("\n").filter { it.isNotBlank() }
        val head = Json.parseToJsonElement(lines.first() + "]}").jsonObject
        assertEquals(ALGO_VERSION, JsonDiff.int(head["algoVersion"]), "due-fuzz.json.gz algoVersion")
        val seed = head["seed"]!!.jsonPrimitive.content
        val cases = lines.drop(1).dropLast(1)
        assertEquals(JsonDiff.int(head["count"]), cases.size, "due-fuzz.json.gz case count")
        val failures = mutableListOf<String>()
        for (line in cases) {
            val o = Json.parseToJsonElement(line.removeSuffix(",")).jsonObject
            val name = o["name"]!!.jsonPrimitive.content
            try {
                val input = json.decodeFromJsonElement(DueInput.serializer(), o["input"]!!)
                val today = o["today"]!!.jsonPrimitive.content
                val p = o["input"]!!.jsonObject["_plan"] as? JsonObject
                JsonDiff.both(o["expected"], status(input, today, p != null))?.let { failures.add("$name @ $it") }
                if (p != null) JsonDiff.both(o["plan"], plan(input, today, p))?.let { failures.add("$name (plan) @ $it") }
            } catch (e: Exception) {
                failures.add("$name @ (threw ${e::class.simpleName}: ${e.message?.take(120)})")
            }
        }
        report(failures, cases.size, "fuzz cases (seed $seed)")
        assertTrue(cases.size >= 2000, "${cases.size} fuzz cases")
    }

    @Test
    fun everyOfflineRuleHasItsFixtures() {
        // manifest.json (09 §3, §3.12): the rules the phones recompute must be covered by fixtures this suite reads.
        val rules = Json.parseToJsonElement(JsonDiff.read("manifest.json")).jsonObject["rules"]!!.jsonArray.map { it.jsonObject }
        val ids = rules.map { it["id"]!!.jsonPrimitive.content }
        for (n in 1..7) assertTrue("3.12.$n" in ids, "manifest lists 09 §3.12 item $n")
        val short = mutableListOf<String>()
        for (r in rules.filter { it["offline"]?.jsonPrimitive?.content == "true" }) {
            val refs = r["fixtures"]!!.jsonArray.map { it.jsonObject }
            if (refs.isEmpty()) short.add("${r["id"]} has no fixture")
            for (ref in refs) {
                val file = ref["file"]!!.jsonPrimitive.content
                val match = ref["match"]?.jsonPrimitive?.content
                val names = if (file.endsWith(".gz")) {
                    JsonDiff.read(file).split("\n").drop(1).dropLast(1).filter { it.isNotBlank() }.map { "fuzz" }
                } else {
                    Json.parseToJsonElement(JsonDiff.read(file)).jsonObject["cases"]!!.jsonArray.map {
                        val c = it.jsonObject
                        "${c["name"]?.jsonPrimitive?.content} ${c["spec"]?.jsonPrimitive?.content ?: ""}"
                    }
                }
                val n = names.count { match == null || it.contains(match) }
                if (n < JsonDiff.int(ref["min"])!!) short.add("${r["id"]!!.jsonPrimitive.content} $file${match?.let { " \"$it\"" } ?: ""}: $n")
            }
        }
        assertTrue(short.isEmpty(), short.joinToString("\n"))
    }

    @Test
    fun theDiffsCatchADifference() {
        val a = Json.parseToJsonElement("""{"x":[1,{"y":"a"}]}""")
        assertNull(JsonDiff.subset(a, Json.parseToJsonElement("""{"x":[1.0,{"y":"a","z":2}],"w":0}""")))
        assertEquals(".x[1].y (\"a\" != \"b\")", JsonDiff.subset(a, Json.parseToJsonElement("""{"x":[1,{"y":"b"}]}""")))
        assertEquals(".x[0] (1 != 2)", JsonDiff.subset(a, Json.parseToJsonElement("""{"x":[2,{"y":"a"}]}""")))
        // Both ways: an extra key on either side fails, unless it is null (a missing key equals null).
        assertEquals(".x[1].z (null != 2)", JsonDiff.both(a, Json.parseToJsonElement("""{"x":[1.0,{"y":"a","z":2}]}""")))
        assertEquals(".w (0 != null)", JsonDiff.both(Json.parseToJsonElement("""{"w":0}"""), Json.parseToJsonElement("{}")))
        assertNull(JsonDiff.both(a, Json.parseToJsonElement("""{"x":[1.0,{"y":"a","z":null}],"w":null}""")))
        assertEquals(".i[0 mx:a].s (\"x\" != \"y\")", JsonDiff.both(
            Json.parseToJsonElement("""{"i":[{"key":"mx:a","s":"x"}]}"""), Json.parseToJsonElement("""{"i":[{"key":"mx:a","s":"y"}]}"""),
        ))
    }
}
