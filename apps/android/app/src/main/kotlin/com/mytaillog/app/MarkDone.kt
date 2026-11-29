package com.mytaillog.app

import android.view.HapticFeedbackConstants
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import com.mytaillog.core.db.markDonePreviewer
import com.mytaillog.core.domain.Mutation
import com.mytaillog.core.domain.due.DueItem
import com.mytaillog.core.domain.markdone.MarkDone
import com.mytaillog.core.domain.markdone.MarkDoneRequest
import com.mytaillog.core.domain.markdone.VorLog
import com.mytaillog.core.domain.markdone.buildMarkDone
import com.mytaillog.core.sync.RowRef
import com.mytaillog.core.sync.SyncEngine
import com.mytaillog.design.ButtonKind
import com.mytaillog.design.DButton
import com.mytaillog.design.GroupHeader
import com.mytaillog.design.MyTailLogTheme
import com.mytaillog.design.StatusMark
import com.mytaillog.design.Tokens
import java.time.LocalDate

// M-STATUS-06 Mark done and M-STATUS-07 the VOR check log (NAT-03): the date (past only), the meter prefilled from the
// latest reading, the new due as Status will show it, one Save; then what was saved, with Undo while it is still on
// this phone. The change goes through the outbox (`mx.complete`), so it works offline and Status moves after sync.
// The core builds the change and the preview (core:domain markdone/MarkDone.kt); iOS has the same in MarkDoneScreens.swift.
// "Link the logbook entry" points the completion at an entry already on the aircraft (SQL checks it, 0165); a VOR
// check writes its own entry instead.

/** A logbook the VOR check can be written in. */
data class LogbookChoice(val id: String, val name: String, val type: String?)

/** Owners and editors mark a tracked maintenance item done; ADs and documents have their own forms in Maint. */
fun canMarkDone(recs: Recs?, item: DueItem, aircraftId: String?): Boolean =
    recs != null && recs.canEdit && item.source == "maintenance" && item.key.startsWith("mx:") && recs.id == aircraftId

/** The meter an item counts on: its hours limit's, else the item's own choice, else the engine's default (09 §3.2). */
fun markDoneMeter(item: DueItem, rowMeter: String?): String =
    item.hours?.meter ?: rowMeter ?: if (item.kind == "oil_change") "hobbs" else "tach"

/** Queues the change under [mutationId] against the item's mirrored row; returns the reason it can't be saved, or null. */
fun Recs.markDone(mutationId: String, req: MarkDoneRequest, today: String, failed: String): String? {
    val built = buildMarkDone(mutationId, req, today)
    built.problem?.let { return it }
    val payload = built.payload ?: return failed
    val base = store.mirror.raw(MarkDone.TABLE, req.itemId)?.s("updated_at") ?: NOT_ON_SERVER
    return try {
        store.enqueue(Mutation(mutationId, MarkDone.TYPE, id, payload, base), built.label ?: req.itemLabel, RowRef(MarkDone.TABLE, req.itemId))
        kick()
        null
    } catch (e: Exception) {
        failed
    }
}

@Composable
private fun meterName(meter: String): String = when (meter) {
    "hobbs" -> stringResource(R.string.markdone_meter_hobbs)
    "airframe" -> stringResource(R.string.markdone_meter_airframe)
    else -> stringResource(R.string.markdone_meter_tach)
}

/** The Mark done form, then Saved. [onClose] leaves it; [onLanded] runs once the change has reached the server. */
@Composable
fun MarkDoneForm(recs: Recs, item: DueItem, logbooks: List<LogbookChoice>, onClose: () -> Unit, onLanded: () -> Unit = {}) {
    val itemId = item.key.removePrefix("mx:")
    val row = remember(itemId) { recs.store.mirror.raw(MarkDone.TABLE, itemId) }
    val isVor = (item.kind.takeIf { it.isNotEmpty() } ?: row?.s("kind")) == "vor"
    val meter = markDoneMeter(item, row?.s("meter"))
    val latest = recs.meter(meter)
    val mutationId = rememberSaveable(item.key) { newId() }
    var date by rememberSaveable { mutableStateOf<String?>(LocalDate.now().toString()) }
    var hours by rememberSaveable { mutableStateOf(latest?.let { fmt1(it) } ?: "") }
    var place by rememberSaveable { mutableStateOf("") }
    var bearing by rememberSaveable { mutableStateOf("") }
    var signature by rememberSaveable { mutableStateOf("") }
    var notes by rememberSaveable { mutableStateOf("") }
    var logbookId by rememberSaveable {
        // A VOR check belongs in the avionics log, else the aircraft (airframe) log, else whatever exists.
        mutableStateOf((logbooks.firstOrNull { it.type == "avionics" } ?: logbooks.firstOrNull { it.type == "airframe" } ?: logbooks.firstOrNull())?.id ?: "")
    }
    var linkEntryId by rememberSaveable { mutableStateOf<String?>(null) }
    var problem by rememberSaveable { mutableStateOf<String?>(null) }
    var saved by rememberSaveable { mutableStateOf(false) }
    val view = LocalView.current
    val failed = stringResource(R.string.markdone_failed)
    val today = LocalDate.now().toString()

    if (saved) {
        MarkDoneSaved(recs, item, mutationId, isVor, date ?: today, onClose, onLanded)
        return
    }
    val req = MarkDoneRequest(
        itemId = itemId, itemLabel = item.label, date = date ?: "",
        hours = hours.trim().takeIf { it.isNotEmpty() }?.let { num(it) ?: -1.0 }, meter = meter,
        vor = if (isVor) VorLog(place, bearing, logbookId, signature, notes.takeIf { it.isNotBlank() }) else null,
        linkEntryId = if (isVor) null else linkEntryId,
    )
    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Space.s1)) {
        Title(stringResource(if (isVor) R.string.markdone_vor_title else R.string.markdone_title))
        Text(item.label, color = MyTailLogTheme.colors.ink, style = MaterialTheme.typography.titleMedium, modifier = Modifier.semantics { heading() })
        Note(lastDoneText(item)?.let { stringResource(R.string.markdone_last_done, it) } ?: stringResource(R.string.markdone_never))
        DateRow(stringResource(R.string.markdone_date), date, { date = it }, pastOnly = true)
        Field(meterName(meter), hours, { hours = it }, number = true, placeholder = stringResource(R.string.markdone_meter_placeholder))
        latest?.let { Note(stringResource(R.string.markdone_latest, fmt1(it))) }
        val last = item.lastDone?.date
        val h = num(hours)
        when {
            date != null && last != null && date!! < last -> Note(stringResource(R.string.markdone_before_last, longDate(last)))
            h != null && latest != null && h < latest -> Note(stringResource(R.string.markdone_lower, fmt1(latest)))
        }
        if (isVor) {
            GroupHeader(stringResource(R.string.markdone_vor_heading))
            Field(stringResource(R.string.markdone_place), place, { place = it }, placeholder = stringResource(R.string.markdone_place_hint))
            Field(stringResource(R.string.markdone_bearing), bearing, { bearing = it }, placeholder = stringResource(R.string.markdone_bearing_hint))
            if (logbooks.isNotEmpty()) Choice(stringResource(R.string.markdone_logbook), logbooks.map { it.id to it.name }, logbookId) { logbookId = it }
            else Note(stringResource(R.string.markdone_no_logbook), alarm = true)
            Field(stringResource(R.string.markdone_signature), signature, { signature = it }, placeholder = stringResource(R.string.markdone_signature_hint))
            Note(stringResource(R.string.markdone_signature_note))
            Field(stringResource(R.string.markdone_notes), notes, { notes = it }, lines = 2)
        } else {
            EntryChoice(recs, stringResource(R.string.markdone_link_entry), linkEntryId, allowNone = stringResource(R.string.markdone_link_none)) { linkEntryId = it }
            Note(stringResource(R.string.markdone_link_note))
        }
        // The mirror is read once for this sheet; the engine re-runs only when the date, meter, link, logbook or name changes.
        val previewer = remember(recs.id, mutationId) { runCatching { recs.store.mirror.markDonePreviewer(recs.id) }.getOrNull() }
        val after = runCatching { previewer?.preview(mutationId, req, today) }.getOrNull()
        if (after != null) {
            GroupHeader(stringResource(R.string.markdone_after))
            val calendar = calendarDue(after)
            val hoursLine = hoursDue(after)
            RecRow(calendar ?: hoursLine ?: stringResource(R.string.markdone_no_limit), lines = if (calendar != null) listOfNotNull(hoursLine) else emptyList(),
                trailing = { StatusMark(markKind(after.status), statusWord(after.status), compact = true) })
        }
        problem?.let { Note(it, Modifier.padding(top = Tokens.Space.s2).semantics { liveRegion = LiveRegionMode.Polite }, alarm = true) }
        DButton(stringResource(if (isVor) R.string.markdone_save_vor else R.string.markdone_save), {
            problem = recs.markDone(mutationId, req, today, failed)
            if (problem == null) {
                view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
                saved = true
            } else {
                view.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
            }
        }, modifier = Modifier.padding(top = Tokens.Space.s4))
        Note(stringResource(if (recs.online) R.string.markdone_online_note else R.string.markdone_offline_note), Modifier.padding(top = Tokens.Space.s2))
    }
}

/** What one Save wrote, with Undo while the change is still on this phone; [onLanded] once it reached the server. */
@Composable
private fun MarkDoneSaved(recs: Recs, item: DueItem, mutationId: String, vor: Boolean, date: String, onClose: () -> Unit, onLanded: () -> Unit) {
    val waiting = recs.watch(mutationId) { recs.store.queued().firstOrNull { it.id == mutationId } }
    // Gone from the outbox means landed, unless Undo took it out here: that isn't a landing and Status needn't refresh.
    var undoneHere by remember { mutableStateOf(false) }
    LaunchedEffect(waiting == null) { if (waiting == null && !undoneHere) onLanded() }
    val undone = stringResource(R.string.markdone_undone)
    Column(verticalArrangement = Arrangement.spacedBy(Tokens.Space.s2), modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }) {
        Title(stringResource(R.string.markdone_saved, item.label, longDate(date)))
        // The 91.171(d) record exists once the entry is on the server; until then it is on this phone, and a refusal has none.
        if (vor && !undoneHere) {
            when {
                waiting == null -> Lede(stringResource(R.string.markdone_saved_vor))
                waiting.status != "refused" -> Lede(stringResource(R.string.markdone_saved_vor_phone))
            }
        }
        when {
            undoneHere -> Note(undone)
            waiting == null -> Note(stringResource(R.string.markdone_landed))
            waiting.status == "refused" -> Note(waiting.error ?: stringResource(R.string.markdone_refused), alarm = true)
            recs.online -> Note(stringResource(R.string.markdone_sending))
            else -> Note(stringResource(R.string.markdone_waiting))
        }
        Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Space.s2), modifier = Modifier.padding(top = Tokens.Space.s4)) {
            if (waiting != null && waiting.status != SyncEngine.SENDING) {
                DButton(stringResource(R.string.markdone_undo), {
                    undoneHere = true
                    recs.store.discard(mutationId)
                    recs.toast = Toast(undone)
                    onClose()
                }, kind = ButtonKind.Secondary, modifier = Modifier.weight(1f))
            }
            DButton(stringResource(R.string.markdone_done), onClose, modifier = Modifier.weight(1f))
        }
    }
}
