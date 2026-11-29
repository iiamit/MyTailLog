package com.mytaillog.app

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import com.mytaillog.core.api.AskAllowance
import com.mytaillog.core.api.AskAnswer
import com.mytaillog.core.api.AskApi
import com.mytaillog.core.api.AskCitation
import com.mytaillog.core.api.AskException
import com.mytaillog.core.db.SearchHit
import com.mytaillog.core.db.SearchKind
import com.mytaillog.design.LucideIcons
import com.mytaillog.design.MyTailLogTheme
import com.mytaillog.design.Tokens
import com.mytaillog.design.TrustLevel
import com.mytaillog.design.TrustMark
import com.mytaillog.design.dTextFieldColors
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

/** What Search and Ask shows (06 M-ASK-01). [answer] is the last answer for this aircraft this session. */
data class SearchAskUi(
    val aircraftId: String? = null,
    val query: String = "",
    val hits: List<SearchHit> = emptyList(),
    val allowance: AskAllowance? = null,
    val asking: Boolean = false,
    val asked: String? = null,
    val answer: AskAnswer? = null,
    val error: String? = null,
    val recent: List<String> = emptyList(),
)

/**
 * Search over the phone's mirror (offline OK) and Ask through the server (online only, free with a published cap,
 * M8). The allowance shown is always the server's. The answer is kept per aircraft for the session and cleared on
 * aircraft change.
 */
class SearchAskViewModel(
    private val search: suspend (aircraftId: String, text: String) -> List<SearchHit>,
    private val ask: suspend (aircraftId: String, question: String) -> AskAnswer,
    private val allowance: suspend (aircraftId: String) -> AskAllowance?,
) : ViewModel() {
    private val state = MutableStateFlow(SearchAskUi())
    val ui: StateFlow<SearchAskUi> = state.asStateFlow()
    private var searching: Job? = null

    /** The aircraft open in Status; a change clears the conversation (M-ASK-01). */
    fun show(aircraftId: String?) {
        if (aircraftId == state.value.aircraftId) return
        searching?.cancel()
        state.value = SearchAskUi(aircraftId = aircraftId, recent = state.value.recent)
    }

    /** Opening the cover: the allowance, when there is signal. */
    fun opened(online: Boolean) {
        val id = state.value.aircraftId ?: return
        if (!online) return
        viewModelScope.launch {
            val a = runCatching { allowance(id) }.getOrNull() ?: return@launch
            state.update { if (it.aircraftId == id) it.copy(allowance = a) else it }
        }
    }

    /** Live results as the owner types; a newer key cancels the older query. */
    fun type(text: String) {
        state.update { it.copy(query = text, error = null) }
        val id = state.value.aircraftId ?: return
        searching?.cancel()
        if (text.isBlank()) { state.update { it.copy(hits = emptyList()) }; return }
        searching = viewModelScope.launch {
            val hits = try { search(id, text) } catch (e: CancellationException) { throw e } catch (_: Exception) { emptyList() }
            state.update { if (it.aircraftId == id && it.query == text) it.copy(hits = hits) else it }
        }
    }

    fun ask(question: String = state.value.query) {
        val id = state.value.aircraftId ?: return
        val q = question.trim()
        if (q.isEmpty() || state.value.asking) return
        state.update { it.copy(asking = true, asked = q, answer = null, error = null, recent = (listOf(q) + it.recent.filter { r -> r != q }).take(5)) }
        viewModelScope.launch {
            try {
                val a = ask(id, q)
                state.update { if (it.aircraftId == id) it.copy(asking = false, answer = a, allowance = a.allowance ?: it.allowance) else it }
            } catch (e: CancellationException) {
                throw e
            } catch (e: AskException) {
                state.update { if (it.aircraftId == id) it.copy(asking = false, error = e.message, allowance = e.allowance ?: it.allowance) else it }
            } catch (_: Exception) {
                state.update { if (it.aircraftId == id) it.copy(asking = false, error = ASK_FAILED) else it }
            }
        }
    }

    /** "New question". */
    fun clear() = state.update { it.copy(query = "", hits = emptyList(), asked = null, answer = null, error = null) }

    companion object {
        const val ASK_FAILED = "Asking didn't work. Try again."
    }
}

/** Where a result or citation goes. */
sealed interface SearchTarget {
    data class Hit(val hit: SearchHit) : SearchTarget
    data class Page(val pageId: String) : SearchTarget
    data class Entry(val entryId: String) : SearchTarget
}

/** The landing a result opens (05 §5.5). */
fun searchLanding(target: SearchTarget): Landing = when (target) {
    is SearchTarget.Page -> Landing(Destination.Logbooks, "$BOOKS_PAGE/${target.pageId}")
    is SearchTarget.Entry -> Landing(Destination.Logbooks, "$BOOKS_ENTRY/${target.entryId}")
    is SearchTarget.Hit -> when (target.hit.kind) {
        SearchKind.Entry -> Landing(Destination.Logbooks, "$BOOKS_ENTRY/${target.hit.id}")
        SearchKind.Item -> Landing(Destination.Maintenance, Routes.of(Routes.ITEM, target.hit.id))
        SearchKind.Ad -> Landing(Destination.Maintenance, Routes.of(Routes.AD, target.hit.id))
        SearchKind.Squawk -> Landing(Destination.Maintenance, Routes.of(Routes.SQUAWK, target.hit.id))
        SearchKind.Document -> Landing(Destination.Documents, Routes.of(Routes.DOC, target.hit.id))
        SearchKind.Equipment -> Landing(Destination.Aircraft, Routes.of(Routes.COMPONENT, target.hit.id))
    }
}

private val TRY = listOf(R.string.ask_try_engine, R.string.ask_try_annual, R.string.ask_try_elt, R.string.ask_try_gtn)

/**
 * M-ASK-01 Search and Ask: a full-screen cover on the leaf with the field at the top and the keyboard up. Results are
 * grouped Entries, Tracked items, ADs, Documents, Squawks, Equipment; the Ask row leads once the text reads as a
 * question. Citations open their page.
 */
@Composable
fun SearchAskScreen(vm: SearchAskViewModel, tail: String?, online: Boolean, onOpen: (SearchTarget) -> Unit, onClose: () -> Unit) {
    val ui by vm.ui.collectAsStateWithLifecycle()
    val c = MyTailLogTheme.colors
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }
    // Again when signal comes back, so the allowance line and Ask work without reopening.
    LaunchedEffect(online) { vm.opened(online) }
    BackHandler(onBack = onClose)
    val question = AskApi.looksLikeQuestion(ui.query)
    Column(Modifier.fillMaxSize().background(c.leaf).windowInsetsPadding(WindowInsets.safeDrawing).imePadding().testTag("search-ask")) {
        Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = Tokens.Space.s4), verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(
                value = ui.query,
                onValueChange = vm::type,
                modifier = Modifier.weight(1f).focusRequester(focus).testTag("search-field"),
                placeholder = { Text(if (tail != null) stringResource(R.string.ask_field, tail) else stringResource(R.string.ask_field_plain)) },
                leadingIcon = { Icon(LucideIcons.Search, contentDescription = null, tint = c.ink2, modifier = Modifier.size(20.dp)) },
                singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = if (question && online) ImeAction.Send else ImeAction.Search),
                keyboardActions = KeyboardActions(onSend = { vm.ask() }),
                colors = dTextFieldColors(),
            )
            TextButton(onClick = onClose, modifier = Modifier.heightIn(min = 48.dp)) {
                Text(stringResource(R.string.cancel), color = c.ink, style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight(600)))
            }
        }
        Text(
            when {
                !online -> stringResource(R.string.ask_offline)
                ui.allowance != null -> stringResource(R.string.ask_allowance, ui.allowance!!.left, ui.allowance!!.cap)
                else -> stringResource(R.string.ask_needs_signal)
            },
            color = c.ink3,
            style = MaterialTheme.typography.labelMedium,
            modifier = Modifier.padding(horizontal = Tokens.Space.s4).testTag("ask-allowance"),
        )
        LazyColumn(Modifier.fillMaxSize().padding(horizontal = Tokens.Space.s4)) {
            if (ui.query.isBlank() && ui.asked == null) {
                if (ui.recent.isNotEmpty()) {
                    item { com.mytaillog.design.GroupHeader(stringResource(R.string.ask_recent)) }
                    items(ui.recent) { r -> SearchRow(r, null, onClick = { vm.type(r) }) }
                }
                item {
                    com.mytaillog.design.GroupHeader(stringResource(R.string.ask_try))
                    FlowRow(Modifier.padding(top = Tokens.Space.s2), horizontalArrangement = Arrangement.spacedBy(Tokens.Space.s2), verticalArrangement = Arrangement.spacedBy(Tokens.Space.s2)) {
                        TRY.forEach { res ->
                            val t = stringResource(res)
                            Text(t, color = c.ink, style = MaterialTheme.typography.bodyMedium,
                                modifier = Modifier.clip(RoundedCornerShape(Tokens.Radius.pill)).background(c.leaf2)
                                    .clickable(role = Role.Button) { vm.type(t) }.heightIn(min = 48.dp).padding(horizontal = Tokens.Space.s3, vertical = 14.dp))
                        }
                    }
                }
            }
            if (ui.query.isNotBlank() && question) item { AskRow(ui.query, online, vm) }
            if (ui.asking || ui.answer != null || ui.error != null) item { AnswerBlock(ui, onOpen, vm) }
            if (ui.query.isNotBlank()) {
                item {
                    val n = ui.hits.size
                    Text(pluralStringResource(R.plurals.search_count, n, n), color = c.ink3, style = MaterialTheme.typography.labelMedium,
                        modifier = Modifier.padding(top = Tokens.Space.s3).semantics { liveRegion = LiveRegionMode.Polite }.testTag("search-count"))
                }
                SearchKind.entries.forEach { kind ->
                    val group = ui.hits.filter { it.kind == kind }
                    if (group.isEmpty()) return@forEach
                    item(key = "h-${kind.wire}") { com.mytaillog.design.GroupHeader(stringResource(kindTitle(kind)), count = group.size.toString()) }
                    items(group, key = { "${it.kind.wire}-${it.id}" }) { h -> HitRow(h) { onOpen(SearchTarget.Hit(h)) } }
                }
                if (!question) item { AskRow(ui.query, online, vm) }
            }
        }
    }
}

private fun kindTitle(k: SearchKind) = when (k) {
    SearchKind.Entry -> R.string.search_group_entries
    SearchKind.Item -> R.string.search_group_items
    SearchKind.Ad -> R.string.search_group_ads
    SearchKind.Document -> R.string.search_group_documents
    SearchKind.Squawk -> R.string.search_group_squawks
    SearchKind.Equipment -> R.string.search_group_equipment
}

@Composable
private fun SearchRow(title: String, meta: String?, onClick: () -> Unit, modifier: Modifier = Modifier, trailing: @Composable () -> Unit = {}) {
    val c = MyTailLogTheme.colors
    Row(
        modifier.fillMaxWidth().heightIn(min = 58.dp).clickable(role = Role.Button, onClick = onClick).padding(vertical = Tokens.Space.s2),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, color = c.ink, style = MaterialTheme.typography.bodyLarge, maxLines = 2)
            if (meta != null) Text(meta, color = c.ink2, style = MaterialTheme.typography.bodyMedium)
        }
        trailing()
    }
}

@Composable
private fun HitRow(h: SearchHit, onClick: () -> Unit) {
    val meta = listOfNotNull(h.date?.let(::askDate), h.status?.replace('_', ' ')).joinToString(" · ").ifEmpty { null }
    SearchRow(h.title, meta, onClick, Modifier.testTag("hit-${h.id}")) {
        // A TrustMark when the entry isn't confirmed (M-ASK-01).
        if (h.kind == SearchKind.Entry && h.trust == "ai_read") TrustMark(TrustLevel.AiRead, stringResource(R.string.search_ai_read))
    }
}

@Composable
private fun AskRow(text: String, online: Boolean, vm: SearchAskViewModel) {
    val c = MyTailLogTheme.colors
    Row(
        Modifier.fillMaxWidth().heightIn(min = 58.dp)
            .clickable(enabled = online, role = Role.Button) { vm.ask(text) }
            .testTag("ask-row"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Tokens.Space.s3),
    ) {
        Icon(LucideIcons.CircleHelp, contentDescription = null, tint = c.ink, modifier = Modifier.size(22.dp))
        Column(Modifier.weight(1f)) {
            Text(stringResource(R.string.ask_row, text.trim()), color = c.ink, style = MaterialTheme.typography.bodyLarge, maxLines = 2)
            if (!online) Text(stringResource(R.string.ask_offline), color = c.ink3, style = MaterialTheme.typography.bodyMedium)
        }
    }
}

@Composable
private fun AnswerBlock(ui: SearchAskUi, onOpen: (SearchTarget) -> Unit, vm: SearchAskViewModel) {
    val c = MyTailLogTheme.colors
    Column(Modifier.fillMaxWidth().padding(top = Tokens.Space.s4).semantics { liveRegion = LiveRegionMode.Polite }.testTag("ask-answer")) {
        when {
            ui.asking -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Tokens.Space.s2)) {
                CircularProgressIndicator(Modifier.size(16.dp), color = c.ink, strokeWidth = 2.dp)
                Text(stringResource(R.string.ask_reading), color = c.ink2, style = MaterialTheme.typography.bodyLarge)
            }
            ui.error != null -> Text(ui.error, color = c.alarmText, style = MaterialTheme.typography.bodyLarge)
            ui.answer != null -> {
                val a: AskAnswer = ui.answer
                val n = a.citations.size
                Text(if (n > 0) pluralStringResource(R.plurals.ask_answer_from, n, n) else stringResource(R.string.ask_no_answer_head),
                    color = c.ink3, style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight(700)))
                Text(a.answer, color = c.ink, style = MaterialTheme.typography.titleLarge, modifier = Modifier.padding(top = Tokens.Space.s2))
                a.citations.forEach { cite -> CitationRow(cite, onOpen) }
                Text(stringResource(R.string.ask_footer), color = c.ink3, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(top = Tokens.Space.s3))
            }
        }
        if (!ui.asking && (ui.answer != null || ui.error != null)) {
            TextButton(onClick = vm::clear, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.ask_new_question), color = c.ink) }
        }
    }
}

@Composable
private fun CitationRow(cite: AskCitation, onOpen: (SearchTarget) -> Unit) {
    val meta = listOfNotNull(cite.label, cite.date?.let(::askDate), if (cite.pageId != null) stringResource(R.string.ask_open_page) else null).joinToString(" · ")
    SearchRow(cite.snippet, meta, onClick = { onOpen(cite.pageId?.let { SearchTarget.Page(it) } ?: SearchTarget.Entry(cite.id)) }, Modifier.testTag("cite-${cite.id}"))
}

/** "2005-09-14" → "Sep 14, 2005"; anything else as it came. */
private fun askDate(iso: String): String = runCatching {
    val d = java.time.LocalDate.parse(iso.take(10))
    d.format(java.time.format.DateTimeFormatter.ofPattern("MMM d, yyyy", java.util.Locale.getDefault()))
}.getOrDefault(iso)
