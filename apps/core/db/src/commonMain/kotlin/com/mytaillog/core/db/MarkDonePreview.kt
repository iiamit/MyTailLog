package com.mytaillog.core.db

import com.mytaillog.core.domain.due.AdComplianceRow
import com.mytaillog.core.domain.due.AircraftRow
import com.mytaillog.core.domain.due.DueInput
import com.mytaillog.core.domain.due.DueItem
import com.mytaillog.core.domain.due.HoursReadingRow
import com.mytaillog.core.domain.due.ItemCompletionRow
import com.mytaillog.core.domain.due.LogEntryRow
import com.mytaillog.core.domain.due.LogbookRow
import com.mytaillog.core.domain.due.MaintenanceItemRow
import com.mytaillog.core.domain.due.MeterResetRow
import com.mytaillog.core.domain.due.PageRow
import com.mytaillog.core.domain.markdone.MarkDone
import com.mytaillog.core.domain.markdone.MarkDoneRequest
import kotlinx.serialization.KSerializer
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject

private val rowJson = Json { ignoreUnknownKeys = true; explicitNulls = false; coerceInputValues = true }

private fun <T> MirrorStore.decoded(table: String, aircraftId: String, serializer: KSerializer<T>): List<T> =
    rows(table, aircraftId).mapNotNull { row: JsonObject -> runCatching { rowJson.decodeFromJsonElement(serializer, row) }.getOrNull() }

/**
 * The due engine's rows for one aircraft as this phone's mirror holds them (server truth; waiting changes are not laid
 * over). Only what Mark done's preview needs: the items, completions, entries and pages that prove a last done, and the
 * meters (readings and replacements). Null when the aircraft isn't mirrored. A row that doesn't decode is skipped.
 */
fun MirrorStore.markDoneInput(aircraftId: String): DueInput? {
    val aircraft = raw("aircraft", aircraftId)?.let { runCatching { rowJson.decodeFromJsonElement(AircraftRow.serializer(), it) }.getOrNull() }
        ?: return null
    return DueInput(
        aircraft = aircraft,
        maintenanceItem = decoded("maintenance_item", aircraftId, MaintenanceItemRow.serializer()),
        adCompliance = decoded("ad_compliance", aircraftId, AdComplianceRow.serializer()),
        itemCompletion = decoded("item_completion", aircraftId, ItemCompletionRow.serializer()),
        logEntry = decoded("log_entry", aircraftId, LogEntryRow.serializer()),
        logbook = decoded("logbook", aircraftId, LogbookRow.serializer()),
        page = decoded("page", aircraftId, PageRow.serializer()),
        hoursReading = decoded("hours_reading", aircraftId, HoursReadingRow.serializer()),
        meterReset = decoded("meter_reset", aircraftId, MeterResetRow.serializer()),
    )
}

/**
 * Mark done's new-due preview (06 M-STATUS-06) on this phone: the item as Status will show it once the change syncs,
 * worked out from the mirror. Null when the aircraft or the item isn't mirrored.
 */
fun MirrorStore.markDonePreview(aircraftId: String, mutationId: String, req: MarkDoneRequest, today: String): DueItem? =
    markDoneInput(aircraftId)?.let { MarkDone.preview(it, mutationId, req, today) }

/**
 * Mark done's preview for one open sheet. The mirror is read and decoded once, when the sheet opens, and the due engine
 * re-runs only when [MarkDone.previewKey] changes (the date, the meter, the link, the logbook or the typed name), so
 * typing in the VOR fields doesn't re-read every row of the aircraft. [loads] counts the engine runs, for tests.
 */
class MarkDonePreviewer(private val input: DueInput?) {
    private var lastKey: Pair<MarkDoneRequest, String>? = null
    private var last: DueItem? = null
    var loads = 0
        private set

    fun preview(mutationId: String, req: MarkDoneRequest, today: String): DueItem? {
        val rows = input ?: return null
        val key = MarkDone.previewKey(req) to "$mutationId|$today"
        if (key != lastKey) {
            last = MarkDone.preview(rows, mutationId, key.first, today)
            lastKey = key
            loads++
        }
        return last
    }
}

/** A [MarkDonePreviewer] over this aircraft's mirrored rows as they are now. */
fun MirrorStore.markDonePreviewer(aircraftId: String): MarkDonePreviewer = MarkDonePreviewer(markDoneInput(aircraftId))
