package com.mytaillog.app

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Checkbox
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.contentDescription
import com.mytaillog.design.ButtonKind
import com.mytaillog.design.DButton
import com.mytaillog.design.GroupHeader
import com.mytaillog.design.Tokens
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.*
import java.io.File

internal fun documentFindingEvent(finding: JsonObject, result: JsonObject, documentId: String): JsonObject {
    result.rows("findings").firstOrNull { it.s("id") == finding.s("id") }?.let { return it }
    val kind = when (finding.s("kind")) {
        "installation", "replacement" -> "equipment_install"
        "removal" -> "equipment_remove"
        "major_repair" -> "repair"
        "major_alteration" -> "alteration"
        else -> "reference"
    }
    val sources = result.rows("source_pages")
    val citations = finding.rows("evidence").mapNotNull { evidence ->
        val page = evidence.d("page")?.takeIf { it >= 1 && it <= Int.MAX_VALUE }?.toInt() ?: return@mapNotNull null
        val source = sources.getOrNull(page - 1)
        json("document_id" to (source?.s("document_id") ?: documentId), "page" to (source?.d("page")?.toInt() ?: page), "quote" to evidence.s("quote"))
    }
    return json("id" to finding.s("id"), "kind" to kind, "event_date" to finding.s("date"), "title" to (finding.s("name") ?: "Document finding"),
        "description" to (finding.s("name") ?: "Document finding"), "citations" to JsonArray(citations))
}

internal fun documentAnalysisSources(primary: String, selected: List<String>, available: Set<String>): List<String> =
    listOf(primary) + selected.filter { it != primary && it in available }.distinct()

internal fun documentEventSource(event: JsonObject): String? =
    event.s("source_document_id") ?: event.rows("citations").firstNotNullOfOrNull { it.s("document_id") }

internal fun documentComponentLabel(component: JsonObject): String {
    val identifiers = listOfNotNull(component.s("part_number")?.let { "P/N $it" }, component.s("serial_number")?.let { "S/N $it" })
    return (listOf(component.s("name") ?: "Component") + identifiers.ifEmpty { listOfNotNull(component.s("install_date")?.let(::longDate)) }).joinToString(" · ")
}

internal fun documentComponentEffect(componentId: String, action: String, fields: JsonObject, components: List<JsonObject>): JsonObject? {
    if (action !in listOf("install", "remove")) return null
    if (componentId == "new") {
        if (action != "install" || fields.s("name").isNullOrBlank() || fields.s("component_kind") !in listOf("engine", "propeller", "accessory", "equipment") || fields.s("category") !in listOf("airframe", "engine", "prop", "avionics", "other")) return null
        return JsonObject(fields + ("action" to JsonPrimitive(action)))
    }
    val component = components.firstOrNull { it.s("id") == componentId } ?: return null
    val version = component.s("updated_at") ?: return null
    return json("action" to action, "component_id" to componentId, "expected_updated_at" to version)
}

private val documentDraftSaver = Saver<JsonObject?, String>(save = { it?.toString() ?: "" }, restore = { if (it.isEmpty()) null else Json.parseToJsonElement(it).jsonObject })

@Composable
internal fun DocumentAnalysisSheet(recs: Recs, document: Rec, onDone: () -> Unit) {
    val resources = LocalResources.current
    val nav = LocalRecNav.current
    val scope = rememberCoroutineScope()
    val sync by recs.store.sync.collectAsStateWithLifecycleCompat()
    var answer by remember { mutableStateOf<JsonObject?>(null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var selected by rememberSaveable { mutableStateOf<String?>(null) }
    var event by rememberSaveable(stateSaver = documentDraftSaver) { mutableStateOf<JsonObject?>(null) }
    var extra by rememberSaveable { mutableStateOf(emptyList<String>()) }
    var choosingSources by rememberSaveable { mutableStateOf(false) }
    var updateEquipment by rememberSaveable { mutableStateOf(false) }
    var componentId by rememberSaveable { mutableStateOf("") }
    var componentAction by rememberSaveable { mutableStateOf("") }
    var componentFields by rememberSaveable(stateSaver = documentDraftSaver) { mutableStateOf<JsonObject?>(null) }
    var draftContext by rememberSaveable(stateSaver = documentDraftSaver) { mutableStateOf<JsonObject?>(null) }
    var sourceId by rememberSaveable { mutableStateOf<String?>(null) }
    var sourcePage by rememberSaveable { mutableStateOf(1) }
    var sourcesLoaded by rememberSaveable { mutableStateOf(false) }
    val analysis = answer?.get("analysis") as? JsonObject ?: json()
    val result = analysis["result"] as? JsonObject ?: json()
    val state = analysis.s("state") ?: "unread"
    val canEdit = recs.canEdit && answer?.get("canEdit")?.jsonPrimitive?.booleanOrNull == true
    val working = state in listOf("queued", "reading", "running", "processing")
    val revision = analysis.d("revision")?.toInt()
    val effectEligible = event?.s("kind") != "reference"
    val effect = if (effectEligible && !event?.s("event_date").isNullOrBlank()) documentComponentEffect(componentId, componentAction, componentFields ?: json(), draftContext?.rows("components").orEmpty()) else null

    fun availableSources() = recs.store.records("document", recs.id).filter { !it.pending }.map { it.id }.toSet()
    suspend fun load() {
        val loaded = recs.api.documentAnalysis(document.id)
        if (!sourcesLoaded) {
            val row = loaded["analysis"] as? JsonObject
            extra = (row?.get("source_document_ids") as? JsonArray).orEmpty().mapNotNull { it.jsonPrimitive.contentOrNull }.filter { it != document.id && it in availableSources() }
            sourcesLoaded = true
        }
        answer = loaded
    }
    fun request(block: suspend () -> Unit) {
        if (busy) return
        busy = true; error = null
        scope.launch {
            try { block() }
            catch (e: CancellationException) { throw e }
            catch (e: Exception) { error = e.message ?: resources.getString(R.string.document_analysis_error) }
            finally { busy = false }
        }
    }
    fun read(action: String) = request { recs.api.readDocument(document.id, action, revision, documentAnalysisSources(document.id, extra, availableSources())); load() }
    fun review(decision: String) = request {
        val id = selected ?: return@request
        val rev = draftContext?.d("revision")?.toInt() ?: return@request
        val fields = JsonObject((event ?: json()).filterKeys { it in listOf("kind", "event_date", "title", "description", "citations", "log_entry_id") })
        val review = json("finding_id" to id, "decision" to decision, "event" to fields)
        recs.api.reviewDocument(document.id, rev, if (decision == "accept" && updateEquipment && effect != null) JsonObject(review + ("component_effect" to effect)) else review)
        selected = null; event = null
        load(); recs.kick()
    }
    LaunchedEffect(sync.online) {
        if (sync.online) try { load() } catch (e: CancellationException) { throw e } catch (e: Exception) { error = e.message }
    }
    LaunchedEffect(state, sync.online) {
        if (working && sync.online) repeat(40) {
            delay(3000)
            try { load() } catch (e: CancellationException) { throw e } catch (e: Exception) { error = e.message; return@LaunchedEffect }
        }
    }
    if (sourceId == null) Sheet(stringResource(R.string.document_analysis_title), onDone, dirty = selected != null, discardWhat = stringResource(R.string.document_analysis_review), full = true, scrollResetKey = selected) {
        GroupHeader(document.s("title") ?: stringResource(R.string.docs_document))
        Note(stringResource(R.string.document_analysis_retained))
        if (!sync.online) Note(stringResource(R.string.document_analysis_offline))
        error?.let { Note(it, alarm = true) }
        analysis.s("error")?.let { Note(it, alarm = true) }
        Note(stringResource(R.string.document_analysis_state, state.replace('_', ' ')))
        if (busy || working) LinearProgressIndicator(Modifier.fillMaxWidth().padding(vertical = Tokens.Space.s3))
        if (selected != null && event != null) {
            GroupHeader(stringResource(R.string.document_analysis_editor))
            val fields = event!!
            fun edit(key: String, value: String?) {
                if (key == "kind" && fields.s(key) != value) {
                    updateEquipment = false; componentId = ""
                    componentAction = when (value) { "equipment_install" -> "install"; "equipment_remove" -> "remove"; else -> "" }
                }
                event = JsonObject(fields + (key to (value?.takeIf { it.isNotEmpty() }?.let(::JsonPrimitive) ?: JsonNull)))
            }
            Choice(stringResource(R.string.document_analysis_kind), listOf(
                "alteration" to stringResource(R.string.document_analysis_alteration), "repair" to stringResource(R.string.document_analysis_repair),
                "equipment_install" to stringResource(R.string.document_analysis_install), "equipment_remove" to stringResource(R.string.document_analysis_remove),
                "reference" to stringResource(R.string.document_analysis_reference)), fields.s("kind")) { edit("kind", it) }
            Field(stringResource(R.string.document_analysis_event_title), fields.s("title") ?: "", { edit("title", it) })
            Field(stringResource(R.string.document_analysis_date), fields.s("event_date") ?: "", { edit("event_date", it) })
            Field(stringResource(R.string.document_analysis_description), fields.s("description") ?: "", { edit("description", it) }, lines = 4)
            Choice(stringResource(R.string.document_analysis_link_entry), listOf("" to stringResource(R.string.document_analysis_unlinked)) + answer?.rows("entries").orEmpty().map { (it.s("id") ?: "") to listOfNotNull(it.s("entry_date"), it.s("title")).joinToString(" · ") }, fields.s("log_entry_id") ?: "") { edit("log_entry_id", it) }
            if (canEdit && effectEligible) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(updateEquipment, { updateEquipment = it }, modifier = Modifier.semantics { contentDescription = resources.getString(R.string.document_analysis_update_equipment) })
                    Note(stringResource(R.string.document_analysis_update_equipment))
                }
                if (updateEquipment) {
                    Note(stringResource(R.string.document_analysis_equipment_caution))
                    Choice(stringResource(R.string.document_analysis_equipment_action), listOf("" to stringResource(R.string.document_analysis_choose), "install" to stringResource(R.string.document_analysis_reinstall), "remove" to stringResource(R.string.document_analysis_remove)), componentAction) { componentAction = it }
                    val options = listOf("" to stringResource(R.string.document_analysis_choose)) + (if (componentAction == "install") listOf("new" to stringResource(R.string.document_analysis_new_component)) else emptyList()) + draftContext?.rows("components").orEmpty().map { (it.s("id") ?: "") to documentComponentLabel(it) }
                    Choice(stringResource(R.string.document_analysis_equipment), options, componentId) { componentId = it }
                    if (componentId == "new") {
                        val details = componentFields ?: json()
                        fun setDetail(key: String, value: String?) { componentFields = JsonObject(details + (key to (value?.takeIf { it.isNotEmpty() }?.let(::JsonPrimitive) ?: JsonNull))) }
                        Choice(stringResource(R.string.document_analysis_component_kind), listOf("" to stringResource(R.string.document_analysis_choose), "engine" to stringResource(R.string.document_analysis_complete_engine), "propeller" to stringResource(R.string.document_analysis_propeller), "accessory" to stringResource(R.string.document_analysis_accessory), "equipment" to stringResource(R.string.document_analysis_equipment)), details.s("component_kind") ?: "") { setDetail("component_kind", it) }
                        Choice(stringResource(R.string.document_analysis_system), listOf("" to stringResource(R.string.document_analysis_choose), "airframe" to "Airframe", "engine" to "Engine", "prop" to stringResource(R.string.document_analysis_propeller), "avionics" to "Avionics", "other" to "Other"), details.s("category") ?: "") { setDetail("category", it) }
                        Field(stringResource(R.string.document_analysis_equipment_name), details.s("name") ?: "", { setDetail("name", it) })
                        Field(stringResource(R.string.document_analysis_make), details.s("make") ?: "", { setDetail("make", it) })
                        Field(stringResource(R.string.document_analysis_model), details.s("model") ?: "", { setDetail("model", it) })
                        Field(stringResource(R.string.document_analysis_part), details.s("part_number") ?: "", { setDetail("part_number", it) })
                        Field(stringResource(R.string.document_analysis_serial), details.s("serial_number") ?: "", { setDetail("serial_number", it) })
                    }
                    if (fields.s("event_date").isNullOrBlank()) Note(stringResource(R.string.document_analysis_equipment_date), alarm = true)
                }
            }
            DocumentCitations(fields) { id, page -> sourceId = id; sourcePage = page }
            Note(stringResource(if (updateEquipment && effectEligible) R.string.document_analysis_equipment_applied else R.string.document_analysis_scope))
            DButton(stringResource(R.string.document_analysis_accept), { review("accept") }, enabled = sync.online && !busy && !fields.s("title").isNullOrBlank() && (!updateEquipment || !effectEligible || effect != null))
            DButton(stringResource(R.string.document_analysis_dismiss), { review("dismiss") }, kind = ButtonKind.Secondary, enabled = sync.online && !busy)
            DButton(stringResource(R.string.document_analysis_back), { selected = null; event = null }, kind = ButtonKind.Quiet, enabled = !busy)
        } else {
            if (canEdit) {
                if (!working) {
                    DButton(stringResource(R.string.document_analysis_continuations), { choosingSources = !choosingSources }, kind = ButtonKind.Quiet)
                    if (choosingSources) recs.store.records("document", recs.id).filter { it.id != document.id && !it.pending }.forEach { item ->
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Checkbox(item.id in extra, { checked -> extra = if (checked) extra + item.id else extra - item.id }, modifier = Modifier.semantics { contentDescription = item.s("title") ?: item.s("file_name") ?: resources.getString(R.string.docs_document) })
                            Note(item.s("title") ?: item.s("file_name") ?: resources.getString(R.string.docs_document))
                        }
                    }
                    DButton(stringResource(when (state) { "unread" -> R.string.document_analysis_read; "failed" -> R.string.document_analysis_retry; else -> R.string.document_analysis_reread }), {
                        read(when (state) { "unread" -> "start"; "failed" -> "retry"; else -> "reread" })
                    }, kind = ButtonKind.Secondary, enabled = sync.online && !busy)
                    Note(stringResource(R.string.document_analysis_allowance))
                } else DButton(stringResource(R.string.document_analysis_cancel), { read("cancel") }, kind = ButtonKind.Quiet, enabled = sync.online && !busy)
            }
            result.rows("forms").forEachIndexed { index, form ->
                GroupHeader(stringResource(R.string.document_analysis_form, index + 1))
                Note(form.s("summary") ?: "")
                Note(listOfNotNull(form.s("tail_number"), form.s("aircraft_serial"), form.s("unit")).joinToString(" · "))
                val pages = (form["pages"] as? JsonArray).orEmpty().mapNotNull { it.jsonPrimitive.contentOrNull }.joinToString(", ")
                Note(stringResource(R.string.document_analysis_pages, pages))
                Note(stringResource(R.string.document_analysis_approval, form.s("approval_status") ?: resources.getString(R.string.document_analysis_unknown)), alarm = form.s("approval_status") == "rejected")
                if (form.b("amended")) Note(stringResource(R.string.document_analysis_amended, form.s("amends_date")?.let(::longDate) ?: resources.getString(R.string.document_analysis_unknown)), alarm = true)
                Note(stringResource(R.string.document_analysis_dates, form.s("completion_date")?.let(::longDate) ?: resources.getString(R.string.document_analysis_unknown), form.s("approval_date")?.let(::longDate) ?: resources.getString(R.string.document_analysis_unknown)))
                form.rows("findings").forEach { finding ->
                    val id = finding.s("id") ?: ""
                    val reviewed = (analysis["reviewed_findings"] as? JsonObject)?.get(id) as? JsonObject
                    val proposed = documentFindingEvent(finding, result, document.id)
                    Note(listOfNotNull(finding.s("make"), finding.s("model"), finding.s("part_number")?.let { "P/N $it" }, finding.s("serial_number")?.let { "S/N $it" }).joinToString(" · "))
                    Note((finding["references"] as? JsonArray).orEmpty().mapNotNull { it.jsonPrimitive.contentOrNull }.joinToString(" · "))
                    RecRow(proposed.s("title") ?: resources.getString(R.string.document_analysis_finding), listOfNotNull(proposed.s("kind")?.replace('_', ' '), reviewed?.s("decision") ?: resources.getString(R.string.document_analysis_needs_review)))
                    if (canEdit && reviewed == null) DButton(stringResource(R.string.document_analysis_review), {
                        selected = id; event = proposed; draftContext = json("revision" to revision, "components" to JsonArray(answer?.rows("components").orEmpty())); updateEquipment = false; componentId = ""
                        componentAction = when (proposed.s("kind")) { "equipment_install" -> "install"; "equipment_remove" -> "remove"; else -> "" }
                        componentFields = JsonObject(finding.filterKeys { it in listOf("name", "make", "model", "part_number", "serial_number") })
                    }, kind = ButtonKind.Secondary, enabled = !busy)
                    DocumentCitations(proposed) { documentId, page -> sourceId = documentId; sourcePage = page }
                }
                DocumentWarnings(form)
            }
            if (canEdit && result.rows("forms").isNotEmpty()) DButton(stringResource(R.string.document_analysis_open_equipment), { onDone(); nav.open(Routes.EQUIPMENT) }, kind = ButtonKind.Quiet, enabled = !busy)
            DocumentWarnings(result)
            if (state == "ready" && result.rows("forms").isEmpty()) Empty(stringResource(R.string.document_analysis_empty))
            val events = answer?.rows("events").orEmpty()
            if (events.isNotEmpty()) {
                GroupHeader(stringResource(R.string.document_analysis_history), count = "${events.size}")
                events.forEach { item -> RecRow(item.s("title") ?: resources.getString(R.string.document_analysis_finding), listOf(item.s("event_date")?.let(::longDate) ?: resources.getString(R.string.document_analysis_unknown), resources.getString(R.string.document_analysis_historical))) }
            }
        }
        DButton(stringResource(R.string.document_analysis_refresh), { request { load() } }, kind = ButtonKind.Quiet, enabled = sync.online && !busy)
    }
    sourceId?.let { id -> DocumentSourceSheet(recs, id, sourcePage) { sourceId = null } }
}

@Composable
private fun DocumentWarnings(row: JsonObject) {
    (row["warnings"] as? JsonArray).orEmpty().forEach { value -> value.jsonPrimitive.contentOrNull?.let { Note(it, alarm = true) } }
}

@Composable
private fun DocumentCitations(event: JsonObject, open: (String, Int) -> Unit) {
    event.rows("citations").forEach { citation ->
        val page = citation.d("page")?.toInt() ?: 1
        DButton(stringResource(R.string.document_analysis_source, page), { citation.s("document_id")?.let { open(it, page) } }, kind = ButtonKind.Quiet)
        citation.s("quote")?.let { Note(it) }
    }
}

@Composable
private fun DocumentSourceSheet(recs: Recs, id: String, page: Int, onDone: () -> Unit) {
    var file by remember { mutableStateOf<File?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    val resources = LocalResources.current
    LaunchedEffect(id) {
        val document = recs.store.records("document", recs.id).firstOrNull { it.id == id }
        if (document == null) { error = resources.getString(R.string.document_analysis_source_gone); return@LaunchedEffect }
        try {
            file = localDoc(recs.store, document) ?: run {
                val bytes = recs.api.documentFile(id)
                withContext(Dispatchers.IO) { recs.store.docFile(id, document.s("file_name")).also { OfflineStore.writeAtomically(it, bytes) } }
            }
        } catch (e: CancellationException) { throw e } catch (e: Exception) { error = e.message }
    }
    Sheet(stringResource(R.string.document_analysis_source_title, page), onDone, full = true) {
        error?.let { Note(it, alarm = true) }
        file?.let { source -> Box(Modifier.fillMaxWidth().height(520.dp)) { if (source.extension.equals("pdf", true)) PdfPages(source, page) else ZoomImage(source) } }
        if (file == null && error == null) LinearProgressIndicator(Modifier.fillMaxWidth())
    }
}
