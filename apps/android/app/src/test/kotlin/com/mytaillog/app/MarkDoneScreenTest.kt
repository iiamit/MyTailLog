package com.mytaillog.app

import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.work.testing.WorkManagerTestInitHelper
import app.cash.sqldelight.driver.jdbc.sqlite.JdbcSqliteDriver
import com.mytaillog.core.api.AircraftAccess
import com.mytaillog.core.api.AircraftRole
import com.mytaillog.core.api.AircraftSummary
import com.mytaillog.core.api.GapEvidence
import com.mytaillog.core.api.StatusSnapshot
import com.mytaillog.core.api.SyncApi
import com.mytaillog.core.db.mirror.MirrorDatabase
import com.mytaillog.core.db.outbox.OutboxDatabase
import com.mytaillog.core.domain.Mutation
import com.mytaillog.core.domain.PullPage
import com.mytaillog.core.domain.PushResult
import com.mytaillog.design.MyTailLogTheme
import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respondError
import io.ktor.http.HttpStatusCode
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.IOException
import java.time.LocalDate

/** NAT-03 Mark done (and the 91.171(d) VOR log) and NAT-16 the tappable PageCite, on the phone's Status item sheet. */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w411dp-h891dp")
class MarkDoneScreenTest {
    @get:Rule val compose = createComposeRule()
    @get:Rule val tmp = TemporaryFolder()

    private val base = sampleSnapshot()
    private val id = base.body.aircraftId
    private val annualId = "33a6d47c-7baf-4101-adb9-828b016f2c4d"
    private val owner = AircraftAccess(AircraftSummary(id, "N734QA", "u1"), AircraftRole.Owner)
    private val viewer = AircraftAccess(AircraftSummary(id, "N734QA", "u1"), AircraftRole.Viewer)
    private lateinit var store: OfflineStore

    private val offline = object : SyncApi {
        override suspend fun pull(cursor: Long, limit: Int): PullPage = throw IOException("offline")
        override suspend fun push(mutations: List<Mutation>): List<PushResult> = throw IOException("offline")
        override suspend fun resolveConflict(mutationId: String, resolution: String) {}
    }

    private fun row(table: String, vararg kv: Pair<String, Any?>) = store.mirror.upsertRow(table, JsonObject(json("aircraft_id" to id, "updated_at" to "2026-11-01T00:00:00Z", *kv)))

    @Before
    fun setUp() {
        val app = RuntimeEnvironment.getApplication()
        WorkManagerTestInitHelper.initializeTestWorkManager(app)
        Class.forName("org.sqlite.JDBC")
        store = OfflineStore(
            "u1", tmp.root,
            JdbcSqliteDriver(JdbcSqliteDriver.IN_MEMORY).also { MirrorDatabase.Schema.create(it) },
            JdbcSqliteDriver(JdbcSqliteDriver.IN_MEMORY).also { OutboxDatabase.Schema.create(it) },
            offline, object : PageUploads {
                override suspend fun target(aircraftId: String, kind: String, pageId: String, logbookId: String, bytes: Long): UploadTarget? = null
                override suspend fun put(target: UploadTarget, bytes: ByteArray) {}
            },
        )
        store.setOnline(false)
        store.mirror.upsertRow("aircraft", buildJsonObject { put("id", id); put("tail_number", "N734QA") })
        row("maintenance_item", "id" to annualId, "kind" to "annual", "label" to "Annual", "regulatory" to true, "interval_months" to 12, "last_done_date" to "2025-07-20", "last_done_hours" to 4168.3)
        row("maintenance_item", "id" to "vor1", "kind" to "vor", "label" to "VOR check", "regulatory" to true, "interval_months" to 1, "last_done_date" to "2026-09-01")
        row("logbook", "id" to "lb-av", "type" to "avionics")
    }

    /** Status refreshes asked for: Mark done asks once its change has landed on the server. */
    private var refreshes = 0

    private fun show(snap: StatusSnapshot = base, who: AircraftAccess = owner, books: BooksViewModel? = null) {
        val app = RuntimeEnvironment.getApplication()
        val http = HttpClient(MockEngine { respondError(HttpStatusCode.ServiceUnavailable) })
        val capture = CaptureHost(store, CaptureApi(http, "https://x") { "" }, app)
        val records = RecordsApi(http, "https://x", "https://s", "k") { "" }
        val status = StatusHost(StatusUi(listOf(who), id, snap, loading = false), refresh = { refreshes++ }, select = {})
        compose.setContent { MyTailLogTheme(dark = false) { Shell(status = status, books = books, capture = capture, records = records) } }
    }

    private fun open(label: String) = compose.onNode(hasContentDescription(label, substring = true)).performClick()

    @Test
    fun markDoneQueuesOnThisPhoneWithItsBaseAndUndoTakesItBack() {
        show()
        open("Annual, overdue, lapsed")
        compose.onNodeWithText("Mark done").performScrollTo().performClick()
        compose.onNodeWithText("Done on").assertExists()
        compose.onNodeWithText("Save").performScrollTo().performClick()
        compose.waitForIdle()
        val m = store.queued().single()
        assertEquals("mx.complete", m.type)
        assertEquals("maintenance_item", m.target_table)
        assertEquals(annualId, m.target_id)
        assertEquals("2026-11-01T00:00:00Z", m.base)
        val p = kotlinx.serialization.json.Json.parseToJsonElement(m.payload) as JsonObject
        assertEquals(m.id, p["entryId"]!!.jsonPrimitive.content)
        assertEquals(m.id, p["completionId"]!!.jsonPrimitive.content)
        assertEquals(LocalDate.now().toString(), p["date"]!!.jsonPrimitive.content)
        assertEquals("Annual marked done", m.label)
        compose.onNodeWithText("On this phone. It uploads when you have signal, then Status moves.").assertExists()
        compose.onNodeWithText("Undo").performClick()
        compose.waitForIdle()
        assertTrue("Undo leaves nothing to send", store.queued().isEmpty())
        assertEquals("an Undo isn't a landing, so Status doesn't refresh", 0, refreshes)
    }

    @Test
    fun markDoneCanLinkTheEntryAlreadyInTheLogbooks() {
        val entry = "5e7a1c2b-3d4f-4a6b-8c9d-0e1f2a3b4c5d"
        row("log_entry", "id" to entry, "logbook_id" to "lb-av", "entry_date" to "2026-11-14", "description" to "Annual inspection completed", "owner_confirmed" to true)
        show()
        open("Annual, overdue, lapsed")
        compose.onNodeWithText("Mark done").performScrollTo().performClick()
        compose.onNodeWithText("None linked").performScrollTo().performClick()
        compose.onNodeWithText("Annual inspection completed", substring = true).performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Save").performScrollTo().performClick()
        compose.waitForIdle()
        val p = kotlinx.serialization.json.Json.parseToJsonElement(store.queued().single().payload) as JsonObject
        assertEquals(entry, p["linkEntryId"]!!.jsonPrimitive.content)
    }

    @Test
    fun aVorCheckNeedsThePlaceTheErrorAndATypedName() {
        val transponder = base.body.items.first { it.label == "Transponder check" }
        val vor = transponder.copy(key = "mx:vor1", kind = "vor", label = "VOR check")
        show(base.copy(body = base.body.copy(items = listOf(vor) + base.body.items)))
        open("VOR check, overdue")
        compose.onNodeWithText("Mark done").performScrollTo().performClick()
        compose.onNodeWithText("Save the VOR check").performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNodeWithText("A VOR check needs the place, the bearing error, the logbook and your name (14 CFR 91.171(d)).").assertExists()
        assertTrue(store.queued().isEmpty())
        compose.onNode(hasSetTextAction() and hasText("Place")).performScrollTo().performTextInput("KBED VOT")
        compose.onNode(hasSetTextAction() and hasText("Bearing error")).performScrollTo().performTextInput("+2")
        compose.onNode(hasSetTextAction() and hasText("Your name")).performScrollTo().performTextInput("Pat Owner")
        compose.onNodeWithText("Save the VOR check").performScrollTo().performClick()
        compose.waitForIdle()
        val p = kotlinx.serialization.json.Json.parseToJsonElement(store.queued().single().payload) as JsonObject
        assertEquals("lb-av", p["logbookId"]!!.jsonPrimitive.content)
        assertEquals("Pat Owner", p["signature"]!!.jsonPrimitive.content)
        assertEquals("VOR accuracy check — KBED VOT, bearing error +2", p["description"]!!.jsonPrimitive.content)
        // Offline, the record is on this phone only: the screen says so rather than claiming the 91.171(d) record exists.
        compose.onNodeWithText("The log entry with the place, the bearing error and your name is saved on this phone. It becomes your 91.171(d) record once it reaches the server.").assertExists()
        compose.onNodeWithText("A log entry was saved with the place, the bearing error and your name, as 91.171(d) requires.").assertDoesNotExist()
    }

    @Test
    fun aViewerCannotMarkDone() {
        show(who = viewer)
        open("Annual, overdue, lapsed")
        compose.onNodeWithText("The page that says so").assertExists()
        compose.onNodeWithText("Mark done").assertDoesNotExist()
    }

    @Test
    fun thePageCiteOpensTheCitedEntryOnItsPage() {
        val books = sampleBooks()
        val e = books.entries.first { it.pageId != null && it.trust != "ai_read" }
        val vm = BooksViewModel(
            load = { books },
            push = { ms -> ms.map { PushResult(it.id, PushResult.Status.Ok) } },
            loadEvidence = { _, _ -> GapEvidence(emptyList(), verdict = "") },
            loadImage = { _, _ -> error("offline") },
        ).apply { show(owner) }
        val annual = base.body.items.first { it.label == "Annual" }
        val cited = annual.copy(lastDone = annual.lastDone!!.copy(entryId = e.id, pageId = e.pageId, pageLabel = pageLabel(books, e.pageId)))
        show(base.copy(body = base.body.copy(items = base.body.items.map { if (it.key == annual.key) cited else it })), books = vm)
        open("Annual, overdue, lapsed")
        compose.waitUntil(5000) { compose.onAllNodes(hasClickAction() and hasContentDescription("logbook, page", substring = true)).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(hasClickAction() and hasContentDescription("logbook, page", substring = true)).performScrollTo().performClick()
        compose.waitForIdle()
        assertTrue("the entry opens on its page", compose.onAllNodesWithText(entryTitle(e)).fetchSemanticsNodes().isNotEmpty())
    }
}
