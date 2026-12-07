package com.mytaillog.app

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.mytaillog.core.api.AircraftAccess
import com.mytaillog.core.api.AircraftRole
import com.mytaillog.core.api.EnrolledAircraft
import com.mytaillog.core.api.HangarLevel
import com.mytaillog.core.api.HangarService
import com.mytaillog.core.api.HangarStatusRow
import com.mytaillog.core.api.HangarSummary
import com.mytaillog.core.api.ManualDetails
import com.mytaillog.core.api.RegistryRecord
import com.mytaillog.core.api.StatusSnapshot
import com.mytaillog.core.api.hangarStatusOrder
import com.mytaillog.core.api.refusalMessage
import com.mytaillog.core.domain.hangar.HEARD_ABOUT
import com.mytaillog.core.domain.hangar.annualDate
import com.mytaillog.core.domain.hangar.isLookupTail
import com.mytaillog.core.domain.hangar.normalizeTail
import com.mytaillog.design.ButtonKind
import com.mytaillog.design.DButton
import com.mytaillog.design.LucideIcons
import com.mytaillog.design.MarkKind
import com.mytaillog.design.MyTailLogTheme
import com.mytaillog.design.PhoneHeader
import com.mytaillog.design.PhoneLeaf
import com.mytaillog.design.Section
import com.mytaillog.design.StatusMark
import com.mytaillog.design.StateLayerIndication
import com.mytaillog.design.Tokens
import com.mytaillog.design.Verdict
import com.mytaillog.design.dTextFieldColors
import com.mytaillog.design.focusRing
import com.mytaillog.design.section
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import java.time.LocalDate
import java.time.Month
import java.time.format.TextStyle
import java.util.UUID

// 06 M-HANGAR-01 Hangar, M-HANGAR-02 Add an aircraft, M-HANGAR-03 First setup. All online (05 §6.5: enrolment and
// setup are never queued); the rules live in core (domain/hangar, api/HangarApi) and the server re-checks them.

/** The aircraft list has arrived (an empty one included), so "no aircraft yet" means it. */
private val StatusUi.listLoaded: Boolean get() = noAircraft || aircraft.isNotEmpty()

/** Open the hangar on launch while the account has no aircraft of its own (only the demo, or nothing). */
fun needsHangar(ui: StatusUi): Boolean = ui.listLoaded && ui.aircraft.none { !it.aircraft.isDemo }

/**
 * Wraps the signed-in shell: the hangar while there is no aircraft of the owner's (or when the switcher's "All
 * aircraft" opens it), Add an aircraft over it, and first setup after an enrolment. [content] gets "open the hangar".
 */
@Composable
fun HangarGate(
    ui: StatusUi,
    service: HangarService,
    online: Boolean,
    loadStatus: suspend (String) -> StatusSnapshot,
    select: (String) -> Unit,
    refresh: () -> Unit,
    today: String = LocalDate.now().toString(),
    newId: () -> String = { UUID.randomUUID().toString() },
    loadSummary: suspend () -> HangarSummary? = { null },
    onStartPage: (() -> Unit)? = null,
    content: @Composable (openHangar: () -> Unit) -> Unit,
) {
    var open by rememberSaveable { mutableStateOf(false) }
    var lookingAround by rememberSaveable { mutableStateOf(false) }
    var adding by rememberSaveable { mutableStateOf(false) }
    var setupId by rememberSaveable { mutableStateOf<String?>(null) }
    var setupTail by rememberSaveable { mutableStateOf("") }
    var firstAircraft by rememberSaveable { mutableStateOf(false) }
    // On launch with no aircraft of the owner's, the hangar is the whole screen (there is no shell yet).
    val launchHangar = needsHangar(ui) && !lookingAround
    // Owner decision 8: the server's worst status per aircraft, read each time the hangar shows (the last copy kept when
    // there is no signal, marked stale). Null until it arrives: the hangar keeps the role order meanwhile.
    var summary by remember { mutableStateOf<HangarSummary?>(null) }
    val showing = setupId == null && (launchHangar || open)
    // Read again when signal returns, so the "Last known statuses" note goes once the server answers.
    LaunchedEffect(showing, ui.aircraft, online) {
        if (!showing) return@LaunchedEffect
        try {
            loadSummary()?.let { summary = it }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // No summary: the hangar stays in role order without marks.
        }
    }

    val id = setupId
    when {
        id != null -> FirstSetupScreen(service, id, setupTail, loadStatus, askHeard = firstAircraft, today = today, onStartPage = onStartPage?.let { start -> { setupId = null; open = false; refresh(); start() } }) {
            setupId = null
            open = false
            refresh()
        }
        launchHangar -> HangarScreen(
            aircraft = hangarStatusOrder(ui.aircraft, summary),
            online = online,
            summary = summary,
            onOpen = { a -> open = false; lookingAround = true; select(a) },
            onAdd = { adding = true },
        )
        // The switcher's "All aircraft" covers the shell instead of replacing it, so each tab keeps its stack and
        // scroll (06 M-HANGAR-01). Under the cover the shell is hidden from TalkBack and takes no touches.
        else -> Box(Modifier.fillMaxSize()) {
            Box(Modifier.fillMaxSize().then(if (open) Modifier.clearAndSetSemantics {} else Modifier)) { content { open = true } }
            if (open) {
                Box(Modifier.fillMaxSize().pointerInput(Unit) {}) {
                    HangarScreen(
                        aircraft = hangarStatusOrder(ui.aircraft, summary),
                        online = online,
                        summary = summary,
                        onOpen = { a -> open = false; lookingAround = true; select(a) },
                        onAdd = { adding = true },
                        back = ui.current?.let { it.aircraft.tailNumber to { open = false } },
                    )
                }
            }
        }
    }
    if (adding) {
        AddAircraftSheet(
            service, ui.aircraft, online, newId = newId,
            onDismiss = { adding = false },
            onOpen = { a -> adding = false; open = false; lookingAround = true; select(a) },
            onAdded = { a ->
                firstAircraft = ui.aircraft.none { it.role == AircraftRole.Owner && !it.aircraft.isDemo }
                adding = false
                setupTail = a.tailNumber
                setupId = a.id
                select(a.id) // Status starts loading the new aircraft while setup runs
            },
        )
    }
}

/**
 * M-HANGAR-01: every aircraft the owner can open, and **Add an aircraft** pinned at the foot. With [summary] (owner
 * decision 8) each row carries its worst StatusMark and Verdict line; [aircraft] arrives already in hangar order.
 */
@Composable
fun HangarScreen(
    aircraft: List<AircraftAccess>,
    online: Boolean,
    onOpen: (String) -> Unit,
    onAdd: () -> Unit,
    back: Pair<String, () -> Unit>? = null,
    summary: HangarSummary? = null,
) {
    val c = MyTailLogTheme.colors
    back?.let { (_, go) -> BackHandler(onBack = go) }
    Column(Modifier.fillMaxSize().background(c.section(Section.Status).board)) {
        PhoneHeader(stringResource(R.string.hangar_title), Section.Status, back = back)
        PhoneLeaf(Modifier.weight(1f)) {
            Column(Modifier.fillMaxSize()) {
                Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
                    val demo = aircraft.firstOrNull { it.aircraft.isDemo }
                    val own = aircraft.filterNot { it.aircraft.isDemo }
                    if (own.isEmpty()) {
                        Title(stringResource(R.string.hangar_empty_title), Modifier.padding(bottom = Tokens.Space.s2))
                        Lede(stringResource(R.string.hangar_empty_body))
                        demo?.let { d ->
                            Note(stringResource(R.string.hangar_demo_here, d.aircraft.tailNumber), Modifier.padding(top = Tokens.Space.s4))
                            DButton(stringResource(R.string.hangar_look_around), { onOpen(d.aircraft.id) }, kind = ButtonKind.Quiet)
                        }
                    } else {
                        summary?.takeIf { it.stale }?.let { Note(stringResource(R.string.hangar_stale, asOfText(it.asOf)), Modifier.padding(bottom = Tokens.Space.s2)) }
                        aircraft.forEachIndexed { i, a ->
                            if (i > 0) Box(Modifier.fillMaxWidth().height(2.dp).background(c.ink))
                            // A row the summary doesn't name is Unknown, never shown as fine; no summary at all, no mark.
                            val status = summary?.let { it.row(a.aircraft.id) ?: HangarStatusRow(a.aircraft.id) }
                            HangarRow(a, status) { onOpen(a.aircraft.id) }
                        }
                    }
                }
                Column(Modifier.padding(top = Tokens.Space.s2), verticalArrangement = Arrangement.spacedBy(Tokens.Space.s1)) {
                    DButton(stringResource(R.string.hangar_add), onAdd, enabled = online, icon = LucideIcons.Plus)
                    if (!online) Note(stringResource(R.string.hangar_needs_signal))
                }
            }
        }
    }
}

private fun HangarLevel.mark(): MarkKind = when (this) {
    HangarLevel.Overdue -> MarkKind.Overdue
    HangarLevel.DueSoon -> MarkKind.DueSoon
    HangarLevel.Ok -> MarkKind.Current
    HangarLevel.Unknown -> MarkKind.NoRecord
}

private fun HangarLevel.word(): Int = when (this) {
    HangarLevel.Overdue -> R.string.hangar_level_overdue
    HangarLevel.DueSoon -> R.string.hangar_level_due_soon
    HangarLevel.Ok -> R.string.hangar_level_ok
    HangarLevel.Unknown -> R.string.hangar_level_unknown
}

@Composable
private fun HangarRow(a: AircraftAccess, status: HangarStatusRow?, onClick: () -> Unit) {
    val c = MyTailLogTheme.colors
    val line = stringResource(
        when {
            a.aircraft.isDemo -> R.string.hangar_demo_line
            a.role == AircraftRole.Owner -> R.string.hangar_role_owner
            a.role == AircraftRole.Editor -> R.string.hangar_role_editor
            else -> R.string.hangar_role_viewer
        },
    )
    val word = status?.let { stringResource(it.worst.word()) }
    val verdict = status?.verdict?.trim()?.takeIf { it.isNotEmpty() }
    val oldest = status?.oldestOverdue?.let { stringResource(R.string.hangar_oldest_overdue, it) }
    val spoken = if (word == null) {
        stringResource(R.string.hangar_row_spoken, a.aircraft.tailNumber, line)
    } else {
        val said = listOfNotNull(word, verdict?.trimEnd('.'), oldest).joinToString(". ")
        stringResource(R.string.hangar_row_status_spoken, a.aircraft.tailNumber, said, line)
    }
    Row(
        Modifier.fillMaxWidth().heightIn(min = 72.dp).focusRing()
            .clickable(role = Role.Button, interactionSource = null, indication = StateLayerIndication(c.ink), onClick = onClick)
            .semantics(mergeDescendants = true) { contentDescription = spoken }
            .padding(vertical = Tokens.Space.s3),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Tokens.Space.s2)) {
                Text(a.aircraft.tailNumber, color = c.ink, style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight(800)))
                if (a.aircraft.isDemo) {
                    Text(
                        stringResource(R.string.hangar_demo_tag), color = c.ink, style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight(700)),
                        modifier = Modifier.border(1.dp, c.controlBorder, RoundedCornerShape(Tokens.Radius.s)).padding(horizontal = 6.dp, vertical = 2.dp),
                    )
                }
            }
            if (status != null && word != null) {
                StatusMark(status.worst.mark(), word, Modifier.padding(top = Tokens.Space.s1), compact = true)
                verdict?.let { Text(it, color = c.ink, style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis) }
                oldest?.let { Text(it, color = c.ink2, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis) }
            }
            Text(line, color = c.ink3, style = MaterialTheme.typography.bodyMedium)
        }
        Icon(LucideIcons.ChevronRight, contentDescription = null, tint = c.ink3, modifier = Modifier.size(20.dp))
    }
}

private sealed interface Lookup {
    data object Enter : Lookup
    data object Looking : Lookup
    data class Found(val record: RegistryRecord) : Lookup
    data object Missing : Lookup
    data class Already(val id: String, val tail: String) : Lookup
}

/**
 * M-HANGAR-02: tail → the FAA registry → confirm → enrol. Nothing is created until **That's my aircraft** (or, on a
 * registry miss, **Add N… anyway**). The client id is kept across retries, so a lost reply never makes a second aircraft.
 */
@Composable
fun AddAircraftSheet(
    service: HangarService,
    known: List<AircraftAccess>,
    online: Boolean,
    onDismiss: () -> Unit,
    onOpen: (String) -> Unit,
    onAdded: (EnrolledAircraft) -> Unit,
    newId: () -> String = { UUID.randomUUID().toString() },
) {
    val c = MyTailLogTheme.colors
    val scope = rememberCoroutineScope()
    var typed by rememberSaveable { mutableStateOf("") }
    var lookup by remember { mutableStateOf<Lookup>(Lookup.Enter) }
    var error by remember { mutableStateOf<String?>(null) }
    var adding by remember { mutableStateOf(false) }
    var make by rememberSaveable { mutableStateOf("") }
    var model by rememberSaveable { mutableStateOf("") }
    var year by rememberSaveable { mutableStateOf("") }
    var serial by rememberSaveable { mutableStateOf("") }
    val tail = normalizeTail(typed)
    // A new idempotency key per tail: a lost reply for one tail must never make a later, different tail's enrol
    // replay the first one (the server's retry path returns the row that id already made).
    val enrolId = rememberSaveable(tail) { newId() }
    val invalidTail = stringResource(R.string.add_aircraft_tail_invalid)
    val lookupFailed = stringResource(R.string.add_aircraft_lookup_failed)
    val addFailed = stringResource(R.string.add_aircraft_failed)

    fun lookUp() {
        error = null
        if (!isLookupTail(tail)) { error = invalidTail; return }
        known.firstOrNull { !it.aircraft.isDemo && it.aircraft.tailNumber.equals(tail, ignoreCase = true) }?.let {
            lookup = Lookup.Already(it.aircraft.id, it.aircraft.tailNumber); return
        }
        lookup = Lookup.Looking
        scope.launch {
            lookup = try {
                service.lookup(tail)?.let { Lookup.Found(it) } ?: Lookup.Missing
            } catch (e: CancellationException) { throw e } catch (_: Exception) { error = lookupFailed; Lookup.Enter }
        }
    }

    fun enrol(record: RegistryRecord?, manual: ManualDetails?) {
        error = null
        adding = true
        scope.launch {
            try {
                onAdded(service.enroll(enrolId, tail, record, manual))
            } catch (e: CancellationException) { throw e } catch (e: Exception) { error = refusalMessage(e) ?: addFailed } finally { adding = false }
        }
    }

    Sheet(stringResource(R.string.add_aircraft_title), onDismiss, dirty = adding, full = true) {
        OutlinedTextField(
            typed, { typed = it.take(12); if (lookup !is Lookup.Looking) lookup = Lookup.Enter },
            label = { Text(stringResource(R.string.add_aircraft_tail)) },
            singleLine = true,
            enabled = !adding,
            textStyle = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight(700)),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters, keyboardType = KeyboardType.Ascii, imeAction = ImeAction.Search),
            keyboardActions = KeyboardActions(onSearch = { if (online) lookUp() }),
            colors = dTextFieldColors(),
            modifier = Modifier.fillMaxWidth().padding(vertical = Tokens.Space.s1),
        )
        if (lookup == Lookup.Enter || lookup == Lookup.Looking) {
            DButton(
                stringResource(R.string.add_aircraft_look_up), ::lookUp, kind = ButtonKind.Secondary, enabled = online && tail.isNotEmpty(),
                busyText = if (lookup == Lookup.Looking) stringResource(R.string.add_aircraft_looking) else null,
            )
        }
        if (!online) Note(stringResource(R.string.hangar_needs_signal), Modifier.padding(top = Tokens.Space.s1))
        error?.let { Note(it, Modifier.padding(top = Tokens.Space.s2).semantics { liveRegion = LiveRegionMode.Polite }, alarm = true) }
        val busy = if (adding) stringResource(R.string.add_aircraft_adding, tail) else null
        when (val l = lookup) {
            is Lookup.Found -> {
                Well {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Tokens.Space.s2)) {
                        Icon(LucideIcons.CircleCheck, contentDescription = null, tint = c.ink, modifier = Modifier.size(18.dp))
                        Text(stringResource(R.string.add_aircraft_found), color = c.ink, style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight(700)))
                    }
                    l.record.aircraftLine?.let { KeyValue(stringResource(R.string.add_aircraft_key_aircraft), it) }
                    l.record.serialNumber?.let { KeyValue(stringResource(R.string.add_aircraft_key_serial), it) }
                    l.record.engineLine?.let { KeyValue(stringResource(R.string.add_aircraft_key_engine), it) }
                    l.record.registrantName?.let { KeyValue(stringResource(R.string.add_aircraft_key_registered), it) }
                }
                Note(stringResource(R.string.add_aircraft_logbooks), Modifier.padding(vertical = Tokens.Space.s2))
                DButton(stringResource(R.string.add_aircraft_confirm), { enrol(l.record, null) }, enabled = online, busyText = busy)
                DButton(stringResource(R.string.add_aircraft_try_another), { typed = ""; lookup = Lookup.Enter }, kind = ButtonKind.Quiet, enabled = !adding)
            }
            Lookup.Missing -> {
                Note(stringResource(R.string.add_aircraft_not_found, tail), Modifier.padding(vertical = Tokens.Space.s2))
                Field(stringResource(R.string.add_aircraft_make), make, { make = it.take(60) })
                Field(stringResource(R.string.add_aircraft_model), model, { model = it.take(60) })
                Field(stringResource(R.string.add_aircraft_year), year, { year = it.filter(Char::isDigit).take(4) }, number = true)
                Field(stringResource(R.string.add_aircraft_serial), serial, { serial = it.take(40) })
                Note(stringResource(R.string.add_aircraft_logbooks), Modifier.padding(vertical = Tokens.Space.s2))
                DButton(
                    stringResource(R.string.add_aircraft_anyway, tail),
                    { enrol(null, ManualDetails(make.ifBlank { null }, model.ifBlank { null }, year.toIntOrNull(), serial.ifBlank { null })) },
                    enabled = online, busyText = busy,
                )
                DButton(stringResource(R.string.add_aircraft_try_another), { typed = ""; lookup = Lookup.Enter }, kind = ButtonKind.Quiet, enabled = !adding)
            }
            is Lookup.Already -> {
                Note(stringResource(R.string.add_aircraft_already, l.tail), Modifier.padding(vertical = Tokens.Space.s2))
                DButton(stringResource(R.string.add_aircraft_open_it), { onOpen(l.id) })
            }
            else -> Unit
        }
    }
}

@Composable
private fun KeyValue(key: String, value: String) {
    val c = MyTailLogTheme.colors
    Row(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}, horizontalArrangement = Arrangement.spacedBy(Tokens.Space.s3)) {
        Text(key, color = c.ink3, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.widthIn(min = 96.dp))
        Text(value, color = c.ink, style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight(600)))
    }
}

private val HEARD_LABEL = mapOf(
    "reddit" to R.string.heard_reddit, "facebook_group" to R.string.heard_facebook_group, "forum" to R.string.heard_forum,
    "type_club" to R.string.heard_type_club, "search" to R.string.heard_search, "app_store" to R.string.heard_app_store,
    "friend_or_mechanic" to R.string.heard_friend_or_mechanic, "myflightbook" to R.string.heard_myflightbook, "other" to R.string.heard_other,
)

/**
 * M-HANGAR-03, the phone version of W-SETUP-01: today's meters, the last annual, then the first Verdict with the
 * reminders switch (on by default from enrolment) and the optional "How did you hear". Each answer saves as it goes
 * through POST /api/aircraft/{id}/setup, the same writes as the web; each step can be skipped.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun FirstSetupScreen(
    service: HangarService,
    aircraftId: String,
    tail: String,
    loadStatus: suspend (String) -> StatusSnapshot,
    askHeard: Boolean,
    today: String = LocalDate.now().toString(),
    onStartPage: (() -> Unit)? = null,
    onDone: () -> Unit,
) {
    val c = MyTailLogTheme.colors
    val scope = rememberCoroutineScope()
    var step by rememberSaveable { mutableStateOf(1) }
    var optionalSetup by rememberSaveable { mutableStateOf(false) }
    var tach by rememberSaveable { mutableStateOf("") }
    var hobbs by rememberSaveable { mutableStateOf("") }
    var month by rememberSaveable { mutableStateOf<Int?>(null) }
    var year by rememberSaveable { mutableStateOf(today.take(4)) }
    var day by rememberSaveable { mutableStateOf("") }
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val saveFailed = stringResource(R.string.setup_save_failed)
    val badDate = stringResource(R.string.setup_annual_invalid)
    BackHandler { if (step > 1) { error = null; step-- } else onDone() }

    fun save(write: suspend () -> Unit) {
        error = null
        saving = true
        scope.launch {
            try { write(); step++ } catch (e: CancellationException) { throw e } catch (e: Exception) { error = refusalMessage(e) ?: saveFailed } finally { saving = false }
        }
    }

    Column(Modifier.fillMaxSize().background(c.section(Section.Status).board)) {
        PhoneHeader(stringResource(R.string.setup_title, tail), Section.Status)
        PhoneLeaf(Modifier.weight(1f)) {
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
                if (!optionalSetup && onStartPage != null) {
                    Title(stringResource(R.string.first_page_title), Modifier.padding(vertical = Tokens.Space.s2))
                    Note(stringResource(R.string.first_page_scan_body))
                    DButton(stringResource(R.string.first_page_scan_action), onStartPage)
                    DButton(stringResource(R.string.first_page_optional), { optionalSetup = true }, kind = ButtonKind.Quiet)
                    DButton(stringResource(R.string.first_page_skip), onDone, kind = ButtonKind.Quiet)
                } else {
                    StepDots(step, 3)
                    val busy = if (saving) stringResource(R.string.setup_saving) else null
                    when (step) {
                        1 -> {
                            Title(stringResource(R.string.setup_meters_q), Modifier.padding(vertical = Tokens.Space.s2))
                            Field(stringResource(R.string.setup_tach), tach, { tach = it }, number = true)
                            Field(stringResource(R.string.setup_hobbs), hobbs, { hobbs = it }, number = true)
                            Note(stringResource(R.string.setup_meters_hint), Modifier.padding(bottom = Tokens.Space.s3))
                            error?.let { Note(it, alarm = true) }
                            DButton(stringResource(R.string.setup_next), {
                                val t = num(tach)
                                val h = num(hobbs)
                                // A retry after a lost reply records a second manual reading of the same values; accepted for 2.0.
                                if (t == null && h == null) step++ else save { service.saveMeters(aircraftId, t, h) }
                            }, busyText = busy)
                            DButton(stringResource(R.string.setup_skip), { error = null; step++ }, kind = ButtonKind.Quiet, enabled = !saving)
                        }
                        2 -> {
                            Title(stringResource(R.string.setup_annual_q), Modifier.padding(vertical = Tokens.Space.s2))
                            Note(stringResource(R.string.setup_annual_hint), Modifier.padding(bottom = Tokens.Space.s2))
                            Text(stringResource(R.string.setup_month), color = c.ink3, style = MaterialTheme.typography.labelMedium)
                            val locale = androidx.compose.ui.platform.LocalConfiguration.current.locales[0]
                            FlowRow(horizontalArrangement = Arrangement.spacedBy(Tokens.Space.s1), verticalArrangement = Arrangement.spacedBy(Tokens.Space.s1), modifier = Modifier.padding(vertical = Tokens.Space.s1)) {
                                Month.entries.forEach { m ->
                                    val on = month == m.value
                                    Box(
                                        Modifier.heightIn(min = 48.dp).widthIn(min = 64.dp).clip(RoundedCornerShape(Tokens.Radius.m))
                                            .background(if (on) c.ink else c.leaf).border(1.dp, if (on) c.ink else c.controlBorder, RoundedCornerShape(Tokens.Radius.m))
                                            .focusRing()
                                            .selectable(on, role = Role.RadioButton, interactionSource = null, indication = StateLayerIndication(c.ink)) { month = m.value }
                                            .semantics { contentDescription = m.getDisplayName(TextStyle.FULL, locale) },
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        Text(m.getDisplayName(TextStyle.SHORT, locale), color = if (on) c.leaf else c.ink, style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight(if (on) 800 else 600)))
                                    }
                                }
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(Tokens.Space.s2)) {
                                Field(stringResource(R.string.add_aircraft_year), year, { year = it.filter(Char::isDigit).take(4) }, Modifier.weight(1f), number = true)
                                Field(stringResource(R.string.setup_day), day, { day = it.filter(Char::isDigit).take(2) }, Modifier.weight(1f), number = true)
                            }
                            Note(stringResource(R.string.setup_day_hint))
                            Note(stringResource(R.string.setup_annual_web), Modifier.padding(vertical = Tokens.Space.s2))
                            error?.let { Note(it, alarm = true) }
                            DButton(stringResource(R.string.setup_next), {
                                val date = month?.let { m -> year.toIntOrNull()?.let { y -> annualDate(y, m, day.toIntOrNull(), today) } }
                                if (date == null || (day.isNotEmpty() && day.toIntOrNull() == null)) error = badDate
                                else save { service.saveItemDate(aircraftId, "annual", date) }
                            }, enabled = month != null, busyText = busy)
                            DButton(stringResource(R.string.setup_skip), { error = null; step++ }, kind = ButtonKind.Quiet, enabled = !saving)
                        }
                        else -> FirstVerdict(service, aircraftId, loadStatus, askHeard, onDone)
                    }
                }
                Spacer(Modifier.height(Tokens.Space.s6))
            }
        }
    }
}

@Composable
private fun StepDots(step: Int, of: Int) {
    val c = MyTailLogTheme.colors
    val label = stringResource(R.string.setup_step, step, of)
    Row(
        Modifier.padding(bottom = Tokens.Space.s2).semantics(mergeDescendants = true) { heading() },
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        repeat(of) { i -> Box(Modifier.size(8.dp).clip(CircleShape).background(if (i < step) c.ink else c.controlBorder)) }
        Text(label, color = c.ink3, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(start = Tokens.Space.s1))
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun FirstVerdict(service: HangarService, aircraftId: String, loadStatus: suspend (String) -> StatusSnapshot, askHeard: Boolean, onDone: () -> Unit) {
    val c = MyTailLogTheme.colors
    val scope = rememberCoroutineScope()
    var snap by remember { mutableStateOf<StatusSnapshot?>(null) }
    var failed by remember { mutableStateOf(false) }
    var reminders by remember { mutableStateOf<Boolean?>(null) }
    var heard by rememberSaveable { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    val saveFailed = stringResource(R.string.setup_save_failed)
    LaunchedEffect(aircraftId) {
        try { snap = loadStatus(aircraftId) } catch (e: CancellationException) { throw e } catch (_: Exception) { failed = true }
    }
    LaunchedEffect(Unit) {
        reminders = try { service.reminders() } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
    }

    Title(stringResource(R.string.setup_verdict_title), Modifier.padding(vertical = Tokens.Space.s2))
    val s = snap
    when {
        s != null -> {
            Verdict(s.body.verdict.text, s.body.verdict.emphasis.filter { it.size == 2 }.map { it[0] until it[1] })
            s.body.verdict.lines.forEach { Note(it, Modifier.padding(top = Tokens.Space.s1)) }
            Note(stringResource(R.string.setup_verdict_items), Modifier.padding(top = Tokens.Space.s2))
        }
        failed -> Note(stringResource(R.string.setup_verdict_failed))
        else -> com.mytaillog.design.Skeleton(0.8f, 28.dp)
    }

    reminders?.let { on ->
        Row(
            Modifier.fillMaxWidth().heightIn(min = 64.dp).padding(top = Tokens.Space.s4).focusRing()
                .toggleable(on, role = Role.Switch) { next ->
                    reminders = next
                    error = null
                    scope.launch {
                        try { service.setReminders(next) } catch (e: CancellationException) { throw e } catch (_: Exception) { reminders = !next; error = saveFailed }
                    }
                },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(Modifier.weight(1f)) {
                Text(stringResource(R.string.setup_reminders), color = c.ink, style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight(700)))
                Note(stringResource(R.string.setup_reminders_sub))
            }
            Switch(on, onCheckedChange = null, colors = SwitchDefaults.colors(checkedTrackColor = c.ink, checkedThumbColor = c.leaf))
        }
    }
    error?.let { Note(it, alarm = true) }

    if (askHeard) {
        Text(stringResource(R.string.setup_heard_q), color = c.ink, style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight(700)), modifier = Modifier.padding(top = Tokens.Space.s4).semantics { heading() })
        if (heard != null) {
            Note(stringResource(R.string.setup_heard_thanks), Modifier.semantics { liveRegion = LiveRegionMode.Polite })
        } else {
            Note(stringResource(R.string.setup_heard_optional))
            FlowRow(horizontalArrangement = Arrangement.spacedBy(Tokens.Space.s1), verticalArrangement = Arrangement.spacedBy(Tokens.Space.s1), modifier = Modifier.padding(top = Tokens.Space.s2)) {
                HEARD_ABOUT.forEach { key ->
                    Box(
                        Modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(Tokens.Radius.m)).border(1.dp, c.controlBorder, RoundedCornerShape(Tokens.Radius.m))
                            .focusRing().clickable(role = Role.Button, interactionSource = null, indication = StateLayerIndication(c.ink)) {
                                heard = key
                                // Optional and best effort, like the web's card: a lost answer is not worth an error.
                                scope.launch { runCatching { service.heardAbout(key) } }
                            }
                            .padding(horizontal = Tokens.Space.s3),
                        contentAlignment = Alignment.Center,
                    ) { Text(stringResource(HEARD_LABEL.getValue(key)), color = c.ink, style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight(600))) }
                }
            }
        }
    }
    DButton(stringResource(R.string.setup_open_status), onDone, modifier = Modifier.padding(top = Tokens.Space.s5))
}
