package com.mytaillog.core.domain.due

import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlin.math.ceil
import kotlin.math.floor

// Offline Status on the phones (09 §3.12, decision memo M2 as narrowed on 2026-11-28): not a full on-device recompute.
// The last server snapshot stays the base. For changes still waiting in this phone's outbox, only these move:
//   1. the meters, from the snapshot's meters plus readings saved here (stitched across a meter replaced here);
//   2. hours left on every hours item, and its projected date at the snapshot's rate;
//   3. the next due of an item marked done here (09 §3.2: calendar month rule, VOR 30 days, hours from the done hours);
//   4. each moved item's status by the 3.2 thresholds;
//   6. visits at risk, from the moved first dates.
// The situation moves only between all clear, attention and the annual month, and the Verdict sentence is re-run for
// those three (12 §4); every other part of the Verdict, the suggested visit grouping and the counts that are not due
// counts are the snapshot's. The result is "On this phone" while it differs from the snapshot; the next pull replaces
// the snapshot and, once the outbox is empty, the result is the server's again.
//
// Two deliberate choices, for the owner to confirm:
//  - 09 §3.12 takes the situation and the Verdict sentence from the snapshot. NAT-07's acceptance check asks for the
//    Verdict to move when a flight is logged offline, so those three situations are re-run here (held to the server's
//    answer by the parity tests against computeStatus). This is a deviation from 3.12 taken under M2 / NAT-07.
//  - Day counts use the snapshot's `today`, as Status did before NAT-07: offline across midnight, days left and
//    calendar statuses stay on the snapshot's day while hours move (the widgets shift day counts themselves). A Mark
//    done is still dated by the phone (buildMarkDone), and its next due is worked out from that date.
// A Mark done here wins over a mirrored item's last_done_date even when that date is newer, because the server does
// the same (mark_maintenance_done adds a completion, and the engine reads completions before the item's own fields);
// only a newer completion row keeps its place.

/** A change waiting in this phone's outbox (not refused, not in conflict), in queue order. */
data class WaitingChange(val id: String, val type: String, val payload: JsonObject)

/**
 * Status as this phone shows it. [body] is the snapshot with the waiting changes applied; [onThisPhone] is true when
 * that differs from the server's snapshot. [items] and [meters] name what was worked out here, for the marker.
 */
data class OfflineStatus(
    val body: StatusBody,
    val onThisPhone: Boolean,
    val items: Set<String> = emptySet(),
    val meters: Set<String> = emptySet(),
)

/**
 * The mirror rows the adjustment needs beside the snapshot: the items' intervals, completions already synced, and the
 * meters replaced (so hours from before a replacement are not put on the new dial's scale).
 */
data class OfflineRows(
    val maintenanceItem: List<MaintenanceItemRow> = emptyList(),
    val itemCompletion: List<ItemCompletionRow> = emptyList(),
    val meterReset: List<MeterResetRow> = emptyList(),
)

private class LocalReading(val id: String, val date: String, val values: Map<String, Double>, val source: String)
private class LocalReset(val meter: String, val date: String, val prior: Double?, val next: Double)
private class LocalDone(val id: String, val itemId: String, val date: String, val hours: Double?, val meter: String, val entryId: String?, val signer: String?)

private fun JsonObject.str(k: String): String? = (this[k] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.contentOrNull?.ifEmpty { null }
private fun JsonObject.num(k: String): Double? = (this[k] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.let { it.doubleOrNull ?: it.contentOrNull?.toDoubleOrNull() }
private val ISO = Regex("^\\d{4}-\\d{2}-\\d{2}$")
private val OFFLINE_METERS = listOf("tach", "hobbs", "airframe")

/** The waiting changes Status adjusts for: readings (`reading.create`), meters replaced, and Mark done (`mx.complete`). */
private class Locals(val readings: List<LocalReading>, val resets: List<LocalReset>, val done: List<LocalDone>)

private fun locals(waiting: List<WaitingChange>): Locals {
    val readings = mutableListOf<LocalReading>()
    val resets = mutableListOf<LocalReset>()
    val done = mutableListOf<LocalDone>()
    for (w in waiting) {
        val p = w.payload
        when (w.type) {
            "reading.create" -> {
                val date = p.str("date")?.takeIf { ISO.matches(it) } ?: continue
                val v = OFFLINE_METERS.mapNotNull { m -> p.num(m)?.takeIf { it.isFinite() && it >= 0 }?.let { m to it } }.toMap().toMutableMap()
                if (v["hobbs"] != null && v["hobbs"] == v["tach"]) v.remove("hobbs") // as the engine: one dial read twice
                val source = p.str("source") ?: "manual"
                if (source.endsWith("_estimate")) continue // the engine never reads an estimate as a meter
                if (v.isNotEmpty()) readings += LocalReading(p.str("id") ?: w.id, date, v, source)
            }
            "meterReset.create" -> {
                val meter = p.str("meter")?.takeIf { it in OFFLINE_METERS } ?: continue
                val date = p.str("date")?.takeIf { ISO.matches(it) } ?: continue
                val next = p.num("next") ?: continue
                resets += LocalReset(meter, date, p.num("prior"), next)
            }
            "mx.complete" -> {
                val itemId = p.str("itemId") ?: continue
                val date = p.str("date")?.takeIf { ISO.matches(it) } ?: continue
                val meter = p.str("meter")?.takeIf { it in OFFLINE_METERS } ?: "tach"
                val hours = p.num("hours")?.takeIf { it.isFinite() && it >= 0 }
                // A VOR log writes its own entry under the change's id; otherwise the linked entry, if any.
                val vor = p.str("logbookId") != null
                val entry = if (vor) p.str("entryId") ?: w.id else p.str("linkEntryId")
                done += LocalDone(w.id, itemId, date, hours, meter, entry, p.str("signature"))
                // Mark done saves the meter as a reading too (SQL mark_maintenance_done; MarkDone.apply).
                if (hours != null) readings += LocalReading(w.id, date, mapOf(meter to hours), "manual")
            }
        }
    }
    return Locals(readings, resets, done)
}

/**
 * [snapshot] with this phone's [waiting] changes applied (09 §3.12). [rows] are the mirror's maintenance items and
 * completions for the aircraft: an item marked done here needs its intervals, and a completion already on the server
 * that is newer than the one made here keeps its place, as the server would. With nothing waiting that moves Status,
 * the snapshot comes back unchanged and [OfflineStatus.onThisPhone] is false.
 */
fun offlineStatus(snapshot: StatusBody, waiting: List<WaitingChange>, rows: OfflineRows = OfflineRows()): OfflineStatus {
    val local = locals(waiting)
    if (local.readings.isEmpty() && local.done.isEmpty()) return OfflineStatus(snapshot, false)
    val today = snapshot.today
    val rate = snapshot.rate

    // 1. Meters: a value on a dial becomes a total by adding what each earlier replacement took off (09 §3.3). The
    // server's replacements come from the mirror; one with no prior value takes what the snapshot's offset (stitched
    // minus face) leaves over. Without mirror rows the snapshot's offset holds for every date. A replacement saved here
    // adds its own.
    fun snapshotOffset(m: String): Double = snapshot.meters[m]?.let { v -> if (v.face != null && v.stitched != null) round1(v.stitched - v.face) else 0.0 } ?: 0.0
    val serverResets: Map<String, List<Pair<String, Double>>> = rows.meterReset.groupBy { it.meter }.mapValues { (m, list) ->
        val sorted = list.sortedBy { it.resetDate }
        val known = sorted.sumOf { r -> r.priorValue?.let { it - r.newValue } ?: 0.0 }
        val unknown = sorted.count { it.priorValue == null }
        val share = if (unknown > 0) (snapshotOffset(m) - known) / unknown else 0.0
        sorted.map { r -> r.resetDate to (r.priorValue?.let { it - r.newValue } ?: share) }
    }
    val localResets: Map<String, List<Pair<String, Double>>> = local.resets.groupBy { it.meter }.mapValues { (m, list) ->
        list.sortedBy { it.date }.map { r ->
            val prior = r.prior ?: (listOfNotNull(snapshot.meters[m]?.face) + local.readings.filter { it.date < r.date }.mapNotNull { it.values[m] }).maxOrNull() ?: 0.0
            r.date to (prior - r.next)
        }
    }
    fun offsetAt(m: String, date: String): Double {
        val server = serverResets[m]?.filter { date >= it.first }?.sumOf { it.second } ?: snapshotOffset(m)
        return server + (localResets[m]?.filter { date >= it.first }?.sumOf { it.second } ?: 0.0)
    }
    fun total(m: String, v: Double, date: String): Double = offsetAt(m, date).let { o -> if (o == 0.0) v else round1(v + o) }

    val meters = LinkedHashMap(snapshot.meters)
    val movedMeters = mutableSetOf<String>()
    for (m in OFFLINE_METERS) {
        val start = snapshot.meters[m] ?: MeterView(null, null, null, null, null)
        var best = start
        for (r in local.readings) {
            val v = r.values[m] ?: continue
            val t = total(m, v, r.date)
            val bd = best.asOf ?: ""
            val bt = best.stitched
            if (bt == null || r.date > bd || (r.date == bd && t > bt)) best = MeterView(v, t, r.date, r.source, r.id)
        }
        if (best != start) { meters[m] = best; movedMeters += m }
    }

    // 3. Items marked done here: the latest per item, unless a completion already on the server is newer.
    val rowById = rows.maintenanceItem.associateBy { it.id }
    val doneByItem = local.done.groupBy { it.itemId }.mapValues { (_, l) ->
        l.sortedWith(compareByDescending<LocalDone> { it.date }.thenByDescending { it.hours ?: -1.0 }).first()
    }.filter { (itemId, d) ->
        rowById.containsKey(itemId) && rows.itemCompletion.none { it.maintenanceItemId == itemId && it.doneDate > d.date }
    }
    val annualRow = rows.maintenanceItem.firstOrNull { it.kind == "annual" }
    val annualKey = annualRow?.let { "mx:${it.id}" } ?: snapshot.items.firstOrNull { it.source == "maintenance" && it.kind == "annual" }?.key
    val annualDone = annualRow?.let { doneByItem[it.id] }
    val annualLast: LastDone? = annualDone?.let { LastDone(it.date, it.hours, null, null, null, null, null) }
        ?: snapshot.items.firstOrNull { it.key == annualKey }?.lastDone

    class Limits(val dueDate: String?, val monthRule: Boolean, val meter: String?, val dueAt: Double?, val estimated: Boolean, val lastDone: LastDone?, val waiting: String?)

    fun limitsOf(i: DueItem): Limits? {
        val row = if (i.source == "maintenance") rowById[i.key.removePrefix("mx:")] else null
        val d = row?.let { doneByItem[it.id] }
        val rebase100 = row?.kind == "hundred_hour" && annualDone != null && row.intervalHours != null
        if (row == null || (d == null && !rebase100)) return null
        var dueDate = i.calendar?.dueDate
        var monthRule = i.calendar?.calendarMonthRule ?: false
        var last = i.lastDone
        var meter = i.hours?.meter ?: row.meter
        var estimated = i.hours?.estimatedMeter ?: false
        var baseHours = last?.hours
        var baseDate = last?.takeIf { it.hours != null }?.date
        if (d != null) {
            last = LastDone(d.date, d.hours, d.entryId, null, null, "confirmed", d.signer?.trim()?.ifEmpty { null })
            meter = d.meter; estimated = false // Mark done sets the item's meter to the one entered
            monthRule = false
            dueDate = when {
                row.expiresOn != null -> row.expiresOn
                row.intervalMonths != null && row.intervalMonths != 0 -> when {
                    row.kind == "vor" -> Dates.addDays(d.date, 30)
                    row.kind in CALENDAR_MONTH_KINDS -> { monthRule = true; Dates.endOfMonthAfter(d.date, row.intervalMonths) }
                    else -> Dates.addMonths(d.date, row.intervalMonths)
                }
                else -> null
            }
            baseHours = d.hours; baseDate = if (d.hours != null) d.date else null
        }
        if (row.kind == "hundred_hour" && annualLast?.hours != null && annualLast.date != null) {
            val on = row.meter ?: "tach"
            if (baseHours == null || total(on, annualLast.hours, annualLast.date) > total(on, baseHours, baseDate ?: annualLast.date)) {
                baseHours = annualLast.hours; baseDate = annualLast.date
            }
        }
        val m = meter ?: if (row.kind == "oil_change") "hobbs" else "tach"
        val dueAt = if (baseHours != null && row.intervalHours != null) round1(total(m, baseHours, baseDate ?: today) + row.intervalHours)
            else if (d == null) i.hours?.dueAt else null
        return Limits(dueDate, monthRule, m, dueAt, estimated, last, if (d != null) null else i.waitingEntryId)
    }

    // 2 and 4. Hours left on the moved meters, and status by the thresholds, for every item that moved.
    val movedItems = mutableSetOf<String>()
    val items = snapshot.items.map { i ->
        val lim = limitsOf(i)
        val meter = lim?.meter ?: i.hours?.meter
        if (lim == null && (i.hours == null || meter !in movedMeters)) return@map i
        val dueDate = lim?.dueDate ?: if (lim == null) i.calendar?.dueDate else null
        val dueAt = if (lim != null) lim.dueAt else i.hours?.dueAt
        val estimated = lim?.estimated ?: i.hours?.estimatedMeter ?: false
        val cur = meter?.let { meters[it]?.stitched }
        val remaining = if (dueAt != null && cur != null) round1(dueAt - cur) else null
        val daysLeft = dueDate?.let { Dates.between(today, it) }
        val soonDays = if (i.kind == "vor" && i.source == "maintenance") VOR_DUE_SOON_DAYS else DUE_SOON_DAYS
        val noMeter = dueAt != null && cur == null
        val status = when {
            (daysLeft != null && daysLeft < 0) || (remaining != null && remaining <= 0) -> "overdue"
            (daysLeft != null && daysLeft <= soonDays) || (remaining != null && remaining <= DUE_SOON_HOURS) -> "due_soon"
            (daysLeft == null && remaining == null) || noMeter -> "no_record"
            else -> "current"
        }
        val projectedDate = if (remaining != null && remaining > 0 && rate.basis != "none" && rate.hoursPerDay > 0)
            Dates.addDays(today, ceil(remaining / rate.hoursPerDay).toLong()) else null
        val hoursDate = if (remaining == null) null else if (remaining <= 0) today else projectedDate
        var first: String? = null
        var firstDate: String? = null
        if (dueDate != null && remaining != null) {
            first = if (hoursDate == null) (if (remaining <= DUE_SOON_HOURS) "hours" else "calendar") else if (dueDate <= hoursDate) "calendar" else "hours"
            firstDate = if (first == "calendar") dueDate else hoursDate
        } else if (dueDate != null) { first = "calendar"; firstDate = dueDate }
        else if (remaining != null) { first = "hours"; firstDate = hoursDate }
        if (status == "no_record") { first = if (dueDate != null) "calendar" else null; firstDate = dueDate }
        val next = i.copy(
            status = status,
            calendar = dueDate?.let { CalendarLimit(it, daysLeft!!, lim?.monthRule ?: i.calendar?.calendarMonthRule ?: false) },
            hours = if (dueAt != null && remaining != null) HoursLimit(meter!!, dueAt, remaining, projectedDate, rate.basis, estimated) else null,
            first = first,
            firstDate = firstDate,
            lastDone = lim?.lastDone ?: i.lastDone,
            waitingEntryId = if (lim != null) lim.waiting else i.waitingEntryId,
        )
        if (next != i) movedItems += i.key
        next
    }.sortedWith(compareBy<DueItem> { RANK[it.status] }.thenBy { it.firstDate ?: "9999" }.thenBy { it.key })

    if (movedItems.isEmpty() && movedMeters.isEmpty()) return OfflineStatus(snapshot, false)

    // Situation: only between all clear, attention and the annual month (09 §3.6); in the shop, for sale and setup stay.
    val annualItem = annualKey?.let { k -> items.firstOrNull { it.key == k } }
    val situation = if (snapshot.situation in setOf("all_clear", "attention", "annual_month")) when {
        annualItem?.calendar != null && annualItem.status != "overdue" && annualItem.calendar.daysLeft <= 60 -> "annual_month"
        items.any { it.status == "overdue" || it.status == "due_soon" } -> "attention"
        else -> "all_clear"
    } else snapshot.situation

    // 6. Visits: each member's status and how early it would be, and which items now lapse before the visit week.
    val byKey = items.associateBy { it.key }
    fun flown(to: String) = rate.hoursPerDay * maxOf(0, Dates.between(today, to))
    fun early(i: DueItem, weekOf: String): EarlyBy? {
        if (i.status == "overdue" || i.firstDate == null) return null
        val at = Dates.addDays(weekOf, 2)
        if (i.first == "hours" && i.hours != null) {
            val h = floor(i.hours.remaining - flown(at) + 0.5).toInt()
            return if (h > 0) EarlyBy(hours = h) else null
        }
        val d = Dates.between(at, i.firstDate)
        return if (d > 0) EarlyBy(days = d) else null
    }
    fun visit(v: VisitView): VisitView {
        if (v.items.none { it.key in movedItems }) return v
        val members = v.items.map { m ->
            val i = byKey[m.key] ?: return@map m
            m.copy(earlyBy = if (!m.done) early(i, v.weekOf) else null, status = i.status)
        }
        val due = v.items.mapNotNull { m -> byKey[m.key]?.takeIf { !m.done && it.status != "overdue" } }
        return v.copy(
            items = members,
            clearsBeforeLapse = due.size,
            atRisk = due.mapNotNull { i -> i.firstDate?.takeIf { it < v.weekOf }?.let { AtRisk(i.key, it) } },
        )
    }
    val visits = Visits(snapshot.visits.suggested.map(::visit), snapshot.visits.planned.map(::visit))

    // The line ahead's rings from the moved first dates (09 §3.4).
    val to = when (situation) {
        snapshot.situation -> snapshot.lineAhead.to
        "annual_month" -> Dates.addDays(today, 60)
        else -> Dates.addMonths(today, 12)
    }
    val lineAhead = if (situation == "setup") snapshot.lineAhead else {
        val rings = mutableListOf<Ring>()
        val undated = mutableListOf<String>()
        for (i in items) {
            if (i.source == "document" || i.line == null) continue
            if (i.firstDate == null || i.status == "no_record") { undated.add(i.key); continue }
            val date = if (i.status == "overdue") today else i.firstDate
            if (date <= to) rings.add(Ring(i.key, i.line, date, if (i.first == "hours") "projected" else "calendar", i.status))
        }
        LineAhead(snapshot.lineAhead.from, to, rings, undated)
    }

    // The Verdict (12 §4): re-run for the three situations whose sentence is about due items; the rest is the snapshot's.
    val sentence = when (situation) {
        "all_clear", "attention" -> fallbackSentence(items, today)
        "annual_month" -> annualItem?.takeIf { it.calendar != null }?.let { annualSentence(it, items) }
        else -> null
    }
    val stalePrefix = "Hours are from your last "
    val oldLines = snapshot.verdict.lines
    val stale = if (situation != "setup") staleMeterLine(items, meters, today) else null
    val at = oldLines.indexOfFirst { it.startsWith(stalePrefix) }.takeIf { it >= 0 }
        ?: oldLines.indexOfFirst { it.startsWith("A squawk is marked Ground") }.takeIf { it >= 0 } ?: oldLines.size
    val lines = oldLines.filterNot { it.startsWith(stalePrefix) }.toMutableList().also { l -> stale?.let { l.add(minOf(at, l.size), it) } }
    val verdict = if (sentence != null) verdictOf(sentence.first, sentence.second, lines) else snapshot.verdict.copy(lines = lines)

    val body = snapshot.copy(
        situation = situation,
        verdict = verdict,
        meters = meters,
        items = items,
        visits = visits,
        lineAhead = lineAhead,
        counts = snapshot.counts.copy(
            overdue = items.count { it.status == "overdue" },
            dueSoon = items.count { it.status == "due_soon" },
            noRecord = items.count { it.status == "no_record" },
        ),
    )
    return OfflineStatus(body, body != snapshot, movedItems, movedMeters)
}

/**
 * Status across a send (NAT-07). When a push lands, the outbox empties before the next snapshot arrives. The snapshot
 * this phone kept predates the changes the server just took, so laying the now empty outbox over it would put hours
 * left, the items and the Verdict back for a moment, or until a refresh succeeds. So the last adjusted result is held
 * while the server snapshot under it is still the same one (same computedAt and body) and nothing for the aircraft is
 * refused or in conflict. A newer snapshot, a refusal or conflict ([read]'s `unsettled`), or a change discarded on the
 * phone ([forget]) ends the hold, and the server's snapshot is shown as it is.
 *
 * One per signed-in store. Not thread-safe: callers serialize (Android under a lock, iOS on the main actor).
 */
class StatusHold {
    private class Held(val status: OfflineStatus, val over: StatusBody, val at: String?)
    private val held = mutableMapOf<String, Held>()

    /** What to show for [snapshot] (computed at [snapshotAt]) given [now], the outbox laid over it at this moment. */
    fun read(snapshot: StatusBody, snapshotAt: String?, now: OfflineStatus, unsettled: Boolean): OfflineStatus {
        val id = snapshot.aircraftId
        if (now.onThisPhone) {
            held[id] = Held(now, snapshot, snapshotAt)
            return now
        }
        val h = held[id]
        if (h != null && !unsettled && snapshotAt != null && h.at == snapshotAt && h.over == snapshot) return h.status
        held.remove(id)
        return now
    }

    /** A change was discarded here: it will never land, so nothing held may still count it. */
    fun forget() = held.clear()
}
