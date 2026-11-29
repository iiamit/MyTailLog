package com.mytaillog.core.db

import com.mytaillog.core.db.outbox.Mutation as Queued
import com.mytaillog.core.domain.due.ItemCompletionRow
import com.mytaillog.core.domain.due.MaintenanceItemRow
import com.mytaillog.core.domain.due.MeterResetRow
import com.mytaillog.core.domain.due.OfflineRows
import com.mytaillog.core.domain.due.OfflineStatus
import com.mytaillog.core.domain.due.StatusBody
import com.mytaillog.core.domain.due.StatusHold
import com.mytaillog.core.domain.due.WaitingChange
import com.mytaillog.core.domain.due.offlineStatus
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject

private val offlineRowJson = Json { ignoreUnknownKeys = true; explicitNulls = false; coerceInputValues = true }

private fun <T> MirrorStore.offlineDecoded(table: String, aircraftId: String, serializer: kotlinx.serialization.KSerializer<T>): List<T> =
    rows(table, aircraftId).mapNotNull { row: JsonObject -> runCatching { offlineRowJson.decodeFromJsonElement(serializer, row) }.getOrNull() }

/** The mirror rows offline Status reads beside the snapshot (09 §3.12): items, completions and meters replaced. */
fun MirrorStore.offlineRows(aircraftId: String): OfflineRows = OfflineRows(
    maintenanceItem = offlineDecoded("maintenance_item", aircraftId, MaintenanceItemRow.serializer()),
    itemCompletion = offlineDecoded("item_completion", aircraftId, ItemCompletionRow.serializer()),
    meterReset = offlineDecoded("meter_reset", aircraftId, MeterResetRow.serializer()),
)

/**
 * The outbox rows for [aircraftId] that Status counts, in queue order: everything not refused and not in conflict
 * (a refused change never lands, and one in conflict waits on the owner, so Status shows the server's row for both).
 */
fun waitingChanges(queued: List<Queued>, aircraftId: String): List<WaitingChange> = queued
    .filter { it.aircraft_id == aircraftId && it.status != "refused" && it.status != "conflict" }
    .sortedWith(compareBy<Queued> { it.created_at }.thenBy { it.id })
    .mapNotNull { q -> runCatching { Json.parseToJsonElement(q.payload).jsonObject }.getOrNull()?.let { WaitingChange(q.id, q.type, it) } }

/**
 * Status as this phone shows it (NAT-07): [snapshot], the server's, with this aircraft's waiting changes from [queued]
 * applied over the mirror's rows. Both phones and their widgets read this one result.
 */
fun MirrorStore.offlineStatus(snapshot: StatusBody, queued: List<Queued>): OfflineStatus =
    offlineStatus(snapshot, waitingChanges(queued, snapshot.aircraftId), offlineRows(snapshot.aircraftId))

/** Whether a change for [aircraftId] was refused or is in conflict: it never lands as queued, so nothing may hold it. */
fun unsettled(queued: List<Queued>, aircraftId: String): Boolean =
    queued.any { it.aircraft_id == aircraftId && (it.status == "refused" || it.status == "conflict") }

/**
 * Status as this phone shows it, held across a send by [hold] (NAT-07): [snapshot] is the server's, computed at
 * [snapshotAt]. Right after a push drains the outbox, the adjusted result stays until a newer snapshot arrives.
 */
fun MirrorStore.offlineStatus(snapshot: StatusBody, snapshotAt: String?, queued: List<Queued>, hold: StatusHold): OfflineStatus =
    hold.read(snapshot, snapshotAt, offlineStatus(snapshot, queued), unsettled(queued, snapshot.aircraftId))
