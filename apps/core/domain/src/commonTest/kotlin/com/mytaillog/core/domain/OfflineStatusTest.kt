package com.mytaillog.core.domain

import com.mytaillog.core.domain.due.AircraftRow
import com.mytaillog.core.domain.due.DueInput
import com.mytaillog.core.domain.due.HoursReadingRow
import com.mytaillog.core.domain.due.MaintenanceItemRow
import com.mytaillog.core.domain.due.MeterResetRow
import com.mytaillog.core.domain.due.OfflineRows
import com.mytaillog.core.domain.due.StatusBody
import com.mytaillog.core.domain.due.StatusHold
import com.mytaillog.core.domain.due.WaitingChange
import com.mytaillog.core.domain.due.computeStatus
import com.mytaillog.core.domain.due.offlineStatus
import com.mytaillog.core.domain.markdone.MarkDone
import com.mytaillog.core.domain.markdone.MarkDoneRequest
import com.mytaillog.core.domain.markdone.buildMarkDone
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertSame
import kotlin.test.assertTrue
import kotlin.test.fail

/**
 * Offline Status (NAT-07, 09 §3.12, decision memo M2): the last server snapshot plus this phone's waiting changes.
 * Each adjustment is held to what the server will show once the change lands (computeStatus over the rows with the
 * change applied), on the fields 3.12 says the phone moves.
 */
class OfflineStatusTest {
    private val today = "2026-11-18"
    private val aircraft = AircraftRow(id = "a1", tailNumber = "N734DM", enrollmentDate = "2026-01-01", enrollmentTach = 2000.0)
    private val annual = MaintenanceItemRow(id = "mx-annual", kind = "annual", label = "Annual", regulatory = true, intervalMonths = 12, lastDoneDate = "2026-06-10")
    private val hundred = MaintenanceItemRow(id = "mx-100", kind = "hundred_hour", label = "100-hour", regulatory = true, intervalHours = 100.0, lastDoneDate = "2026-07-15", lastDoneHours = 1992.0)
    private val input = DueInput(
        aircraft = aircraft,
        maintenanceItem = listOf(annual, hundred),
        hoursReading = listOf(
            HoursReadingRow(id = "r1", readingDate = "2026-09-01", tach = 2050.0, source = "manual"),
            HoursReadingRow(id = "r2", readingDate = "2026-10-01", tach = 2070.0, source = "manual"),
            HoursReadingRow(id = "r3", readingDate = "2026-11-01", tach = 2080.0, source = "manual"),
        ),
    )
    private val rows = OfflineRows(input.maintenanceItem, input.itemCompletion, input.meterReset)

    private fun flight(id: String, tach: Double, date: String = today) =
        WaitingChange(id, "reading.create", buildJsonObject { put("id", id); put("date", date); put("tach", tach); put("source", "manual") })

    private fun withReading(i: DueInput, id: String, tach: Double, date: String = today) =
        i.copy(hoursReading = i.hoursReading + HoursReadingRow(id = id, readingDate = date, tach = tach, source = "manual"))

    /** The fields 09 §3.12 moves on the phone, per item, so the server's later answer can be compared to them. */
    private fun moved(b: StatusBody) = b.items.associate { i ->
        i.key to listOf(i.status, i.calendar?.dueDate, i.calendar?.daysLeft, i.calendar?.calendarMonthRule, i.hours?.meter, i.hours?.dueAt, i.hours?.remaining, i.lastDone?.date, i.lastDone?.hours)
    }

    @Test
    fun nothingWaitingGivesTheSnapshotBack() {
        val snap = computeStatus(input, today)
        val none = offlineStatus(snap, emptyList(), rows)
        assertSame(snap, none.body)
        assertFalse(none.onThisPhone)
        // A change that doesn't move Status (a squawk) leaves it as the server said.
        val squawk = offlineStatus(snap, listOf(WaitingChange("s1", "squawk.create", buildJsonObject { put("description", "Nav light out") })), rows)
        assertSame(snap, squawk.body)
        assertFalse(squawk.onThisPhone)
    }

    @Test
    fun aFlightLoggedOfflineMovesHoursLeftAndTheVerdict() {
        val snap = computeStatus(input, today)
        val before = snap.items.first { it.key == "mx:mx-100" }
        assertEquals(12.0, before.hours!!.remaining)
        assertEquals("current", before.status)
        assertEquals("all_clear", snap.situation)
        assertEquals("Nothing tracked is overdue. Next: 100-hour inspection, about Dec 13.", snap.verdict.text)

        val local = offlineStatus(snap, listOf(flight("f1", 2083.0)), rows)
        assertTrue(local.onThisPhone)
        assertEquals(setOf("mx:mx-100"), local.items)
        assertEquals(setOf("tach"), local.meters)
        val after = local.body.items.first { it.key == "mx:mx-100" }
        assertEquals(9.0, after.hours!!.remaining)
        assertEquals("due_soon", after.status)
        assertEquals(2083.0, local.body.meters["tach"]!!.stitched)
        assertEquals(today, local.body.meters["tach"]!!.asOf)
        assertEquals(1, local.body.counts.dueSoon)
        assertEquals("attention", local.body.situation)
        assertEquals("Nothing tracked is overdue. Next: 100-hour inspection in about 9.0 hours.", local.body.verdict.text)
        assertEquals(listOf(listOf(0, "Nothing tracked is overdue".length)), local.body.verdict.emphasis)
        // The line ahead's ring follows the item.
        assertEquals("due_soon", local.body.lineAhead.rings.first { it.itemKey == "mx:mx-100" }.status)

        // What the server will say once the flight lands.
        val server = computeStatus(withReading(input, "f1", 2083.0), today)
        assertEquals(moved(server), moved(local.body))
        assertEquals(server.situation, local.body.situation)
        assertEquals(server.verdict, local.body.verdict)
        assertEquals(server.counts, local.body.counts)
    }

    @Test
    fun twoFlightsOfflineTakeTheLatestReading() {
        val snap = computeStatus(input, today)
        val local = offlineStatus(snap, listOf(flight("f1", 2082.0, "2026-11-10"), flight("f2", 2093.5)), rows)
        val after = local.body.items.first { it.key == "mx:mx-100" }
        assertEquals(-1.5, after.hours!!.remaining)
        assertEquals("overdue", after.status)
        assertEquals("1 item is overdue: 100-hour inspection lapsed 1.5 hours ago.", local.body.verdict.text)
        val server = computeStatus(withReading(withReading(input, "f1", 2082.0, "2026-11-10"), "f2", 2093.5), today)
        assertEquals(moved(server), moved(local.body))
        assertEquals(server.verdict, local.body.verdict)
    }

    @Test
    fun onlineTheServerSnapshotReplacesTheAdjustedOne() {
        val snap = computeStatus(input, today)
        assertTrue(offlineStatus(snap, listOf(flight("f1", 2083.0)), rows).onThisPhone)
        // The flight lands: the outbox is empty and the next snapshot is the server's, shown as it is.
        val server = computeStatus(withReading(input, "f1", 2083.0), today)
        val synced = offlineStatus(server, emptyList(), rows)
        assertSame(server, synced.body)
        assertFalse(synced.onThisPhone)
        // A new snapshot that already counts a change still in the outbox is not moved twice.
        val overlap = offlineStatus(server, listOf(flight("f1", 2083.0)), rows)
        assertSame(server, overlap.body)
        assertFalse(overlap.onThisPhone)
    }

    @Test
    fun aMeterReplacedHereStitchesTheNewDial() {
        val snap = computeStatus(input, today)
        val reset = WaitingChange("m1", "meterReset.create", buildJsonObject {
            put("id", "m1"); put("meter", "tach"); put("date", today); put("prior", 2083.0); put("next", 0.0)
        })
        val local = offlineStatus(snap, listOf(reset, flight("f1", 2.0)), rows)
        assertEquals(2085.0, local.body.meters["tach"]!!.stitched)
        assertEquals(2.0, local.body.meters["tach"]!!.face)
        val server = computeStatus(
            withReading(input, "f1", 2.0).copy(meterReset = listOf(MeterResetRow(meter = "tach", resetDate = today, priorValue = 2083.0, newValue = 0.0))),
            today,
        )
        assertEquals(moved(server), moved(local.body))
    }

    @Test
    fun aRefusedOrUnreadablePayloadMovesNothing() {
        val snap = computeStatus(input, today)
        val bad = listOf(
            WaitingChange("b1", "reading.create", buildJsonObject { put("id", "b1"); put("date", "yesterday"); put("tach", 2090.0) }),
            WaitingChange("b2", "reading.create", buildJsonObject { put("id", "b2"); put("date", today); put("tach", 2090.0); put("source", "tach_estimate") }),
            WaitingChange("b3", "mx.complete", buildJsonObject { put("itemId", "not-mirrored"); put("date", today); put("meter", "tach") }),
        )
        val local = offlineStatus(snap, bad, rows)
        assertSame(snap, local.body)
        assertFalse(local.onThisPhone)
    }

    /**
     * Every Mark done case of packages/shared/fixtures/mark-done.json, queued offline: the item (and the 100-hour an
     * annual re-bases) shows what the server's write will give, from the snapshot alone plus the mirror's item rows.
     */
    @Test
    fun markDoneOfflineCompletesTheItemAsTheServerWill() {
        val json = Json { ignoreUnknownKeys = true; explicitNulls = true; encodeDefaults = true }
        val file = Json.parseToJsonElement(JsonDiff.read("mark-done.json")).jsonObject
        val id = file["mutationId"]!!.jsonPrimitive.content
        val failures = mutableListOf<String>()
        var checked = 0
        for (c in file["cases"]!!.jsonArray.map { it.jsonObject }) {
            val name = c["name"]!!.jsonPrimitive.content
            val day = c["today"]!!.jsonPrimitive.content
            val input = json.decodeFromJsonElement(DueInput.serializer(), c["input"]!!)
            val req = json.decodeFromJsonElement(MarkDoneRequest.serializer(), c["request"]!!)
            val built = buildMarkDone(id, req, day)
            val payload: JsonObject = built.payload ?: continue
            val snap = computeStatus(input, day)
            val local = offlineStatus(snap, listOf(WaitingChange(id, MarkDone.TYPE, payload)), OfflineRows(input.maintenanceItem, input.itemCompletion, input.meterReset))
            val server = computeStatus(MarkDone.apply(input, id, req), day)
            val want = moved(server)
            val got = moved(local.body)
            for ((key, w) in want) if (got[key] != w) failures += "$name: $key\n  server ${w}\n  phone  ${got[key]}"
            if (want != moved(snap) && !local.onThisPhone) failures += "$name: not marked On this phone"
            checked++
        }
        assertTrue(checked >= 13, "$checked cases")
        if (failures.isNotEmpty()) fail("${failures.size} offline Mark done differences:\n" + failures.joinToString("\n"))
    }

    @Test
    fun aCompletionOnTheServerNewerThanTheOneMadeHereKeepsItsPlace() {
        val day = today
        val withRows = input.copy(itemCompletion = listOf(com.mytaillog.core.domain.due.ItemCompletionRow(id = "c1", maintenanceItemId = "mx-annual", doneDate = "2026-10-01")))
        val snap = computeStatus(withRows, day)
        val req = MarkDoneRequest(itemId = "mx-annual", itemLabel = "Annual", date = "2026-09-01", meter = "tach")
        val payload = buildMarkDone("m1", req, day).payload!!
        val local = offlineStatus(snap, listOf(WaitingChange("m1", MarkDone.TYPE, payload)), OfflineRows(withRows.maintenanceItem, withRows.itemCompletion))
        val server = computeStatus(MarkDone.apply(withRows, "m1", req), day)
        assertEquals(moved(server), moved(local.body))
        assertNotEquals("2026-09-01", local.body.items.first { it.key == "mx:mx-annual" }.lastDone?.date)
    }

    /**
     * The server does the same when a mirrored item's own last_done_date is newer and there is no completion row: Mark
     * done adds a completion and the engine reads completions first. So the phone follows the change made here.
     */
    @Test
    fun anItemsOwnNewerLastDoneFollowsTheServer() {
        val day = today
        val newer = input.copy(maintenanceItem = listOf(annual.copy(lastDoneDate = "2026-10-01"), hundred))
        val snap = computeStatus(newer, day)
        val req = MarkDoneRequest(itemId = "mx-annual", itemLabel = "Annual", date = "2026-09-01", meter = "tach")
        val payload = buildMarkDone("m1", req, day).payload!!
        val local = offlineStatus(snap, listOf(WaitingChange("m1", MarkDone.TYPE, payload)), OfflineRows(newer.maintenanceItem))
        val server = computeStatus(MarkDone.apply(newer, "m1", req), day)
        assertEquals(moved(server), moved(local.body))
    }

    /** NAT-07 after a send: the adjusted result is held over the same snapshot until a newer one, a refusal or a discard. */
    @Test
    fun aSendKeepsTheAdjustedStatusUntilANewerSnapshot() {
        val snap = computeStatus(input, today)
        val at = "2026-11-18T08:00:00Z"
        val hold = StatusHold()
        val waiting = offlineStatus(snap, listOf(flight("f1", 2083.0)), rows)
        assertSame(waiting, hold.read(snap, at, waiting, unsettled = false))

        // The push drains the outbox; the snapshot under it is unchanged, so the flight still counts.
        val drained = offlineStatus(snap, emptyList(), rows)
        assertSame(waiting, hold.read(snap, at, drained, unsettled = false))
        assertSame(waiting, hold.read(snap, at, drained, unsettled = false), "held on every read until the snapshot changes")

        // The server's next snapshot replaces it, and the old one doesn't bring the hold back.
        val server = computeStatus(withReading(input, "f1", 2083.0), today)
        val synced = offlineStatus(server, emptyList(), rows)
        assertSame(synced, hold.read(server, "2026-11-18T09:00:00Z", synced, unsettled = false))
        assertSame(drained, hold.read(snap, at, drained, unsettled = false))

        // Same computedAt but another body is a new snapshot too.
        hold.read(snap, at, waiting, unsettled = false)
        assertSame(synced, hold.read(server, at, synced, unsettled = false))

        // A refusal or a discard ends the hold.
        hold.read(snap, at, waiting, unsettled = false)
        assertSame(drained, hold.read(snap, at, drained, unsettled = true))
        hold.read(snap, at, waiting, unsettled = false)
        hold.forget()
        assertSame(drained, hold.read(snap, at, drained, unsettled = false))
        // No computedAt: nothing to tie a hold to.
        hold.read(snap, null, waiting, unsettled = false)
        assertSame(drained, hold.read(snap, null, drained, unsettled = false))
    }
}
