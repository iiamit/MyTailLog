package com.mytaillog.core.domain

import com.mytaillog.core.domain.due.ALGO_VERSION
import com.mytaillog.core.domain.due.DueInput
import com.mytaillog.core.domain.due.DueItem
import com.mytaillog.core.domain.due.computeStatus
import com.mytaillog.core.domain.markdone.MarkDone
import com.mytaillog.core.domain.markdone.MarkDoneRequest
import com.mytaillog.core.domain.markdone.VorLog
import com.mytaillog.core.domain.markdone.buildMarkDone
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.test.fail

/**
 * Mark done (NAT-03): packages/shared/fixtures/mark-done.json, written from apps/web/src/lib/due/markDone.ts, run
 * through the Kotlin port on the Android host and the iOS simulator. Each case must give the same refusal, the same
 * `mx.complete` payload and label, and a preview equal (both ways) to the item the TypeScript engine shows after the
 * server's write. apps/web/test/mark-done.test.ts holds that preview to the server's own write path.
 */
class MarkDoneFixturesTest {
    private val json = Json { ignoreUnknownKeys = true; explicitNulls = true; encodeDefaults = true }

    @Test
    fun everyMarkDoneCaseMatchesTheTypeScriptRules() {
        val file = Json.parseToJsonElement(JsonDiff.read("mark-done.json")).jsonObject
        assertEquals(ALGO_VERSION, JsonDiff.int(file["algoVersion"]), "mark-done.json algoVersion: regenerate it")
        val id = file["mutationId"]!!.jsonPrimitive.content
        val cases = file["cases"]!!.jsonArray.map { it.jsonObject }
        assertTrue(cases.size >= 14, "${cases.size} cases")
        val failures = mutableListOf<String>()
        for (c in cases) {
            val name = c["name"]!!.jsonPrimitive.content
            val today = c["today"]!!.jsonPrimitive.content
            val input = json.decodeFromJsonElement(DueInput.serializer(), c["input"]!!)
            val req = json.decodeFromJsonElement(MarkDoneRequest.serializer(), c["request"]!!)
            val expected = c["expected"]!!.jsonObject
            val built = buildMarkDone(id, req, today)
            JsonDiff.both(expected["problem"], built.problem?.let { kotlinx.serialization.json.JsonPrimitive(it) } ?: JsonNull)
                ?.let { failures += "$name: problem$it" }
            JsonDiff.both(expected["label"], built.label?.let { kotlinx.serialization.json.JsonPrimitive(it) } ?: JsonNull)
                ?.let { failures += "$name: label$it" }
            JsonDiff.both(expected["payload"], built.payload ?: JsonNull)?.let { failures += "$name: payload$it" }
            if (built.problem == null) {
                val item = MarkDone.preview(input, id, req, today)
                val got = item?.let { json.encodeToJsonElement(DueItem.serializer(), it) } ?: JsonNull
                JsonDiff.both(expected["item"], got)?.let { failures += "$name: item$it" }
            }
        }
        if (failures.isNotEmpty()) fail("${failures.size} mark-done differences:\n" + failures.joinToString("\n"))
    }

    @Test
    fun theVorLogIsAConfirmedEntryThatBecomesThePageThatSaysSo() {
        val input = DueInput(
            aircraft = com.mytaillog.core.domain.due.AircraftRow(id = "a", tailNumber = "N1"),
            maintenanceItem = listOf(
                com.mytaillog.core.domain.due.MaintenanceItemRow(id = "vor", kind = "vor", label = "VOR", regulatory = true,
                    intervalMonths = 1, lastDoneDate = "2026-09-01", ifrOnly = true),
            ),
            logbook = listOf(com.mytaillog.core.domain.due.LogbookRow("lb", "avionics")),
        )
        val before = computeStatus(input, "2026-11-18").items.single { it.key == "mx:vor" }
        assertEquals("overdue", before.status)
        val req = MarkDoneRequest("vor", "VOR", "2026-11-17", null, "tach", VorLog("KBED VOT", "+2°", "lb", "  Pat Owner "))
        val after = MarkDone.preview(input, "m1", req, "2026-11-18")!!
        assertEquals("current", after.status)
        assertEquals("2026-12-17", after.calendar?.dueDate)
        assertEquals("m1", after.lastDone?.entryId)
        assertEquals("Pat Owner", after.lastDone?.signer)
        val payload = buildMarkDone("m1", req, "2026-11-18").payload!!
        assertEquals("Pat Owner", payload["signature"]!!.jsonPrimitive.content)
        assertEquals("lb", payload["logbookId"]!!.jsonPrimitive.content)
        // Without the signature nothing is built.
        val unsigned = buildMarkDone("m2", req.copy(vor = req.vor!!.copy(signature = " ")), "2026-11-18")
        assertNull(unsigned.payload)
        assertNotEquals(null, unsigned.problem)
    }

    @Test
    fun aLinkedEntryIsThePageThatSaysSoUnlessTheVorLogWritesItsOwn() {
        val file = Json.parseToJsonElement(JsonDiff.read("mark-done.json")).jsonObject
        val cases = file["cases"]!!.jsonArray.map { it.jsonObject }
        val linked = cases.single { it["name"]!!.jsonPrimitive.content.startsWith("annual linked to the entry") }
        val req = json.decodeFromJsonElement(MarkDoneRequest.serializer(), linked["request"]!!)
        val input = json.decodeFromJsonElement(DueInput.serializer(), linked["input"]!!)
        val entry = req.linkEntryId!!
        assertEquals(entry, buildMarkDone("m1", req, "2026-11-18").payload!!["linkEntryId"]!!.jsonPrimitive.content)
        val after = MarkDone.preview(input, "m1", req, "2026-11-18")!!
        assertEquals(entry, after.lastDone?.entryId)
        assertEquals("pg-af-13", after.lastDone?.pageId)
        val vor = req.copy(itemId = "mx-vor", vor = VorLog("KBED VOT", "+2°", "lb-av", "Pat Owner"))
        assertEquals(JsonNull, buildMarkDone("m1", vor, "2026-11-18").payload!!["linkEntryId"])
    }

    /** The preview key drops only the VOR words that can't move the item, so the cached preview is the exact one. */
    @Test
    fun thePreviewKeyIgnoresTheVorWordsButNotWhatMovesTheItem() {
        val input = DueInput(
            aircraft = com.mytaillog.core.domain.due.AircraftRow(id = "a", tailNumber = "N1"),
            maintenanceItem = listOf(
                com.mytaillog.core.domain.due.MaintenanceItemRow(id = "vor", kind = "vor", label = "VOR", regulatory = true,
                    intervalMonths = 1, lastDoneDate = "2026-09-01", ifrOnly = true),
            ),
            logbook = listOf(com.mytaillog.core.domain.due.LogbookRow("lb", "avionics")),
        )
        val req = MarkDoneRequest("vor", "VOR", "2026-11-17", null, "tach", VorLog("KBED VOT", "+2°", "lb", "Pat Owner", "Bench"))
        val key = MarkDone.previewKey(req)
        assertEquals(MarkDone.preview(input, "m1", req, "2026-11-18"), MarkDone.preview(input, "m1", key, "2026-11-18"))
        assertEquals(key, MarkDone.previewKey(req.copy(vor = req.vor!!.copy(place = "KBOS 110 radial", bearingError = "-1°", notes = null))))
        assertNotEquals(key, MarkDone.previewKey(req.copy(date = "2026-11-16")))
        assertNotEquals(key, MarkDone.previewKey(req.copy(vor = req.vor!!.copy(signature = "Sam Owner"))))
        assertNotEquals(key, MarkDone.previewKey(req.copy(hours = 2166.0)))
        val plain = MarkDoneRequest("vor", "VOR", "2026-11-17", null, "tach", linkEntryId = "e1")
        assertNotEquals(MarkDone.previewKey(plain), MarkDone.previewKey(plain.copy(linkEntryId = null)))
    }
}
