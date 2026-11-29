package com.mytaillog.app

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.foundation.layout.Row
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.Alignment
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.unit.dp
import com.mytaillog.core.api.*
import com.mytaillog.design.*
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import java.util.UUID

private val identityLabels = mapOf("make" to R.string.identity_make, "model" to R.string.identity_model, "serial_number" to R.string.identity_serial, "part_number" to R.string.identity_part, "tail_number" to R.string.identity_registration)

@Composable
fun PageIdentityReview(vm: BooksViewModel, books: Books, page: PageRow, aircraftId: String, canEdit: Boolean) {
    val res = LocalResources.current
    var expanded by remember(page.id) { mutableStateOf(books.entries.none { it.pageId == page.id } || page.identitySuggestions.any { it.status == "pending" }) }
    DButton(res.getString(R.string.identity_toggle), { expanded = !expanded }, kind = ButtonKind.Quiet)
    if (!expanded) return
    val scope = rememberCoroutineScope()
    var busy by remember(page.id) { mutableStateOf(false) }
    var message by remember(page.id) { mutableStateOf<String?>(null) }
    val c = MyTailLogTheme.colors
    val disabled = busy || !canEdit || vm.detailsPending(page.id)
    fun save(decision: JsonObject) {
        busy = true
        scope.launch {
            val result = vm.write(listOf(BookWrites.details(aircraftId, page, decision)))
            message = when { result == null -> res.getString(R.string.identity_save_failed); result.isEmpty() -> res.getString(R.string.identity_saved_phone); else -> res.getString(R.string.identity_saved_linked) }
            busy = false
        }
    }
    Column(Modifier.fillMaxWidth().padding(vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(res.getString(R.string.identity_contents), color = c.ink, style = MaterialTheme.typography.titleMedium)
        Text(res.getString(R.string.identity_contents_note), color = c.ink, style = MaterialTheme.typography.bodyMedium)
        var showKinds by remember(page.id) { mutableStateOf(false) }
        DButton(res.getString(R.string.identity_page_type, page.contentKinds.joinToString().ifEmpty { res.getString(R.string.identity_not_classified) })), { showKinds = !showKinds }, kind = ButtonKind.Quiet)
        if (showKinds) listOf("identity", "equipment", "maintenance", "reference", "blank").forEach { kind ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Checkbox(kind in page.contentKinds, enabled = !disabled, onCheckedChange = { checked ->
                    val kinds = page.contentKinds.filterNot { it == kind } + if (checked) listOf(kind) else emptyList()
                    save(buildJsonObject { put("action", "classify"); put("kinds", JsonArray(kinds.map(::JsonPrimitive))) })
                })
                Text(if (kind == "identity") res.getString(R.string.identity_identification) else kind.replaceFirstChar { it.uppercase() }, color = c.ink)
            }
        }
        page.identitySuggestions.forEach { suggestion ->
            if (suggestion.status == "pending") key(suggestion.id) {
                IdentitySuggestionForm(suggestion, books.identityTargets, aircraftId, disabled, ::save)
            } else Text(res.getString(if (suggestion.status == "accepted") R.string.identity_accepted else R.string.identity_dismissed, suggestion.name), color = c.ink)
        }
        if (canEdit) DButton(res.getString(R.string.identity_find), {
            busy = true
            scope.launch { message = vm.reread(page.id) ?: res.getString(R.string.identity_queued); busy = false }
        }, enabled = !disabled, kind = ButtonKind.Quiet)
        message?.let { Text(it, color = c.ink, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite }) }
    }
}

@Composable
private fun IdentitySuggestionForm(s: IdentitySuggestion, targets: List<IdentityTarget>, aircraftId: String, disabled: Boolean, save: (JsonObject) -> Unit) {
    val c = MyTailLogTheme.colors
    val res = LocalResources.current
    val fields = remember(s.id) { mutableStateMapOf<String, String>().apply { putAll(s.fields) } }
    var target by remember(s.id) { mutableStateOf(if (s.subject == "aircraft") aircraftId else "new") }
    var installed by remember(s.id) { mutableStateOf(false) }
    val current = targets.firstOrNull { it.id == target }
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(s.name, color = c.ink, style = MaterialTheme.typography.titleMedium)
        Text(s.quote, color = c.ink, style = MaterialTheme.typography.bodyLarge)
        Text(res.getString(if (s.confidence < 0.8) R.string.identity_uncertain else R.string.identity_read_by_ai), color = c.ink)
        if (s.subject != "aircraft") Choice(res.getString(R.string.identity_apply_to), listOf("new" to res.getString(R.string.identity_new_record)) + targets.filter { it.id != aircraftId }.map { it.id to listOfNotNull(it.name, it.serialNumber).joinToString(" · ") }, target) { target = it }
        fields.keys.sorted().forEach { field ->
            OutlinedTextField(fields[field].orEmpty(), { fields[field] = it.take(200) }, enabled = !disabled,
                label = { Text(identityLabels[field]?.let { res.getString(it) } ?: field) }, supportingText = { Text(res.getString(R.string.identity_currently, current?.value(field) ?: res.getString(R.string.identity_not_recorded))) },
                modifier = Modifier.fillMaxWidth(), colors = dTextFieldColors(), singleLine = true)
        }
        if (s.subject != "aircraft" && target == "new") Row(verticalAlignment = Alignment.CenterVertically) {
            Checkbox(installed, enabled = !disabled, onCheckedChange = { installed = it })
            Text(res.getString(R.string.identity_installed), color = c.ink, style = MaterialTheme.typography.bodyMedium)
        }
        DButton(res.getString(R.string.identity_accept), { save(buildJsonObject {
            put("action", "accept"); put("suggestionId", s.id)
            put("fields", JsonObject(fields.mapValues { JsonPrimitive(it.value.trim()) }.filterValues { it.content.isNotEmpty() }))
            put("targetId", current?.id ?: UUID.randomUUID().toString()); current?.let { put("targetBase", it.updatedAt) }; put("installed", installed)
        }) }, enabled = !disabled, kind = ButtonKind.Secondary)
        DButton(res.getString(R.string.identity_dismiss), { save(buildJsonObject { put("action", "dismiss"); put("suggestionId", s.id) }) }, enabled = !disabled, kind = ButtonKind.Quiet)
    }
}
