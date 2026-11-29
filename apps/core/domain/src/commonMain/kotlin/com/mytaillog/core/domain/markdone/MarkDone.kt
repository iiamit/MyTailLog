package com.mytaillog.core.domain.markdone

import com.mytaillog.core.domain.due.DueInput
import com.mytaillog.core.domain.due.DueItem
import com.mytaillog.core.domain.due.HoursReadingRow
import com.mytaillog.core.domain.due.ItemCompletionRow
import com.mytaillog.core.domain.due.LogEntryRow
import com.mytaillog.core.domain.due.computeStatus
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

// Mark done on the phones (06 M-STATUS-06, M-STATUS-07). Port of apps/web/src/lib/due/markDone.ts: the `mx.complete`
// payload a phone queues and the new-due preview it shows before Save. packages/shared/fixtures/mark-done.json pins
// both sides (MarkDoneFixturesTest here, apps/web/test/mark-done.test.ts there). Change one, change both.

/** The 14 CFR 91.171(d) record of a VOR check: place, bearing error, the logbook, and the owner's typed name. */
@Serializable
data class VorLog(
    val place: String,
    val bearingError: String,
    val logbookId: String,
    /** The owner types their name; 91.171(d) asks for a signature. */
    val signature: String,
    val notes: String? = null,
)

@Serializable
data class MarkDoneRequest(
    val itemId: String,
    val itemLabel: String,
    /** YYYY-MM-DD, never after today in the owner's time zone. */
    val date: String,
    /** The meter as it read when the work was done; null when the owner left it blank. */
    val hours: Double? = null,
    /** tach, hobbs or airframe: the dial the hours came from. */
    val meter: String,
    val vor: VorLog? = null,
    /** An entry already on the aircraft that records the work ("Link the logbook entry"); a VOR log writes its own. */
    val linkEntryId: String? = null,
)

object MarkDone {
    const val TYPE = "mx.complete"
    const val TABLE = "maintenance_item"
    private val METERS = setOf("tach", "hobbs", "airframe")
    private val UUID = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
    private val ISO_DATE = Regex("^\\d{4}-\\d{2}-\\d{2}$")

    /** Why Save can't go ahead, in the app's words; null when the request is fine. */
    fun problem(req: MarkDoneRequest, today: String): String? {
        if (!ISO_DATE.matches(req.date)) return "Pick a date."
        if (req.date > today) return "Pick a date on or before today."
        val h = req.hours
        if (h != null && !(h.isFinite() && h >= 0)) return "Hours must be zero or a positive number."
        if (req.meter !in METERS) return "Pick a valid meter."
        val v = req.vor
        if (v != null && (v.place.isBlank() || v.bearingError.isBlank() || v.logbookId.isBlank() || v.signature.isBlank()))
            return "A VOR check needs the place, the bearing error, the logbook and your name (14 CFR 91.171(d))."
        // The server refuses the same (apps/web/src/lib/writes/maintenance.ts); a VOR check ignores the link.
        val link = req.linkEntryId
        if (v == null && link != null && !UUID.matches(link)) return "That entry isn't on this aircraft."
        return null
    }

    fun vorDescription(v: VorLog): String = "VOR accuracy check — ${v.place.trim()}, bearing error ${v.bearingError.trim()}"

    fun vorWorkPerformed(v: VorLog): String {
        val notes = v.notes?.trim().orEmpty()
        return "VOR receiver accuracy check performed per 14 CFR 91.171. Place: ${v.place.trim()}. " +
            "Bearing error: ${v.bearingError.trim()}.${if (notes.isNotEmpty()) " $notes" else ""}"
    }

    fun label(req: MarkDoneRequest): String = "${req.itemLabel} marked done"

    private fun on(req: MarkDoneRequest, meter: String): Double? = if (req.meter == meter) req.hours else null

    /**
     * The `mx.complete` payload (apps/web/src/lib/writes/maintenance.ts MarkDoneInput). One id, the mutation's, keys the
     * meter reading, the completion and the log entry, so a retry after a lost response never writes any of them twice.
     */
    fun payload(mutationId: String, req: MarkDoneRequest): JsonObject {
        val v = req.vor
        return buildJsonObject {
            put("itemId", req.itemId)
            put("entryId", mutationId)
            put("completionId", mutationId)
            put("recordCompletion", true)
            put("date", req.date)
            put("hours", req.hours)
            put("meter", req.meter)
            put("logbookId", v?.logbookId)
            put("description", v?.let(::vorDescription))
            put("workPerformed", v?.let(::vorWorkPerformed))
            put("signature", v?.signature?.trim())
            put("linkEntryId", if (v != null) null else req.linkEntryId)
            put("tach", on(req, "tach"))
            put("hobbs", on(req, "hobbs"))
        }
    }

    /** The rows after the server applies the change (SQL mark_maintenance_done), as the due engine reads them. */
    fun apply(input: DueInput, mutationId: String, req: MarkDoneRequest): DueInput {
        val v = req.vor
        return input.copy(
            maintenanceItem = input.maintenanceItem.map {
                if (it.id == req.itemId) it.copy(lastDoneDate = req.date, lastDoneHours = req.hours, meter = req.meter) else it
            },
            hoursReading = if (req.hours == null) input.hoursReading else input.hoursReading + HoursReadingRow(
                id = mutationId, readingDate = req.date, tach = on(req, "tach"), hobbs = on(req, "hobbs"),
                airframe = on(req, "airframe"), source = "manual",
            ),
            logEntry = if (v == null) input.logEntry else input.logEntry + LogEntryRow(
                id = mutationId, logbookId = v.logbookId, pageId = null, entryDate = req.date, tach = on(req, "tach"),
                hobbs = on(req, "hobbs"), trust = "confirmed", signatureName = v.signature.trim(),
                description = vorDescription(v), workPerformed = vorWorkPerformed(v),
            ),
            itemCompletion = input.itemCompletion + ItemCompletionRow(
                id = mutationId, maintenanceItemId = req.itemId, adComplianceId = null,
                logEntryId = if (v != null) mutationId else req.linkEntryId, doneDate = req.date, doneHours = req.hours,
            ),
        )
    }

    /**
     * The part of [req] the preview depends on. The VOR log's place, bearing error and notes only become the new entry's
     * words, which never change the item's due, status or last done; the typed name does (it is the last done's signer).
     * So `preview(input, id, previewKey(req))` equals `preview(input, id, req)`, and a screen re-runs the preview only
     * when this key changes, not on every keystroke in those fields.
     */
    fun previewKey(req: MarkDoneRequest): MarkDoneRequest =
        req.copy(vor = req.vor?.copy(place = "", bearingError = "", notes = null))

    /** The item as Status will show it once the change syncs; null when the item isn't among the rows. */
    fun preview(input: DueInput, mutationId: String, req: MarkDoneRequest, today: String): DueItem? =
        computeStatus(apply(input, mutationId, req), today).items.firstOrNull { it.key == "mx:${req.itemId}" }
}

/** A built change: the payload to queue under [mutationId], its outbox label, or the reason it can't be saved. */
data class MarkDoneBuild(val mutationId: String, val payload: JsonObject?, val label: String?, val problem: String?)

/** Validates and builds the `mx.complete` change in one step, as the apps call it. */
fun buildMarkDone(mutationId: String, req: MarkDoneRequest, today: String): MarkDoneBuild {
    val problem = MarkDone.problem(req, today)
    return if (problem != null) MarkDoneBuild(mutationId, null, null, problem)
    else MarkDoneBuild(mutationId, MarkDone.payload(mutationId, req), MarkDone.label(req), null)
}
