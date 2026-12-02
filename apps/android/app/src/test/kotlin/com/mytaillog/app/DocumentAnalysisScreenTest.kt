package com.mytaillog.app

import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import app.cash.sqldelight.driver.jdbc.sqlite.JdbcSqliteDriver
import com.mytaillog.core.api.*
import com.mytaillog.core.db.mirror.MirrorDatabase
import com.mytaillog.core.db.outbox.OutboxDatabase
import com.mytaillog.core.domain.*
import com.mytaillog.design.MyTailLogTheme
import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.*
import io.ktor.http.content.TextContent
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w411dp-h891dp")
class DocumentAnalysisScreenTest {
    @get:Rule val compose = createComposeRule()
    @get:Rule val tmp = TemporaryFolder()
    private var accepted = false
    private var stale = false
    @Volatile private var revision = 4
    private val loads = java.util.concurrent.atomic.AtomicInteger(0)
    private val reviews = mutableListOf<JsonObject>()

    @Before fun prepare() { Class.forName("org.sqlite.JDBC") }

    private fun open(role: AircraftRole = AircraftRole.Owner) {
        val store = OfflineStore("test", tmp.root,
            JdbcSqliteDriver(JdbcSqliteDriver.IN_MEMORY).also { MirrorDatabase.Schema.create(it) },
            JdbcSqliteDriver(JdbcSqliteDriver.IN_MEMORY).also { OutboxDatabase.Schema.create(it) },
            object : SyncApi {
                override suspend fun pull(cursor: Long, limit: Int) = PullPage(emptyList(), cursor, false)
                override suspend fun push(mutations: List<Mutation>) = emptyList<PushResult>()
                override suspend fun resolveConflict(mutationId: String, resolution: String) {}
            }, object : PageUploads {
                override suspend fun target(aircraftId: String, kind: String, pageId: String, logbookId: String, bytes: Long): UploadTarget? = null
                override suspend fun put(target: UploadTarget, bytes: ByteArray) {}
            })
        val client = HttpClient(MockEngine { request ->
            val headers = headersOf(HttpHeaders.ContentType, "application/json")
            if (request.url.encodedPath.endsWith("/analysis/review")) {
                synchronized(reviews) { reviews += Json.parseToJsonElement((request.body as TextContent).text).jsonObject }
                if (stale || synchronized(reviews) { reviews.last().d("revision")?.toInt() } != revision) respond("{\"error\":\"Review changed; reload it\"}", HttpStatusCode.Conflict, headers)
                else { accepted = true; respond("{}", headers = headers) }
            } else {
                loads.incrementAndGet()
                val reviewed = if (accepted) "\"f1\":{\"decision\":\"accept\"}" else ""
                respond("""{"canEdit":${role == AircraftRole.Owner},"analysis":{"id":"read","revision":$revision,"state":"ready","reviewed_findings":{$reviewed},"result":{"forms":[{"id":"form1","pages":[1,2],"tail_number":"N734QA","aircraft_serial":"123","unit":"Airframe","completion_date":"2008-11-28","approval_status":"rejected","summary":"Repaired vacuum system","findings":[{"id":"f1","kind":"installation","name":"Vacuum pump","date":"2008-11-28","evidence":[{"page":2,"quote":"Installed pump"}]}]}]}},"events":[],"entries":[{"id":"entry-1","entry_date":"2008-11-28","title":"Pump replacement"}],"components":[{"id":"pump-1","name":"Vacuum pump","updated_at":"2026-12-01T12:00:00Z","is_installed":true}]}""", headers = headers)
            }
        })
        val recs = Recs(store, RecordsApi(client, "https://test.example", "https://test.supabase.co", "public") { "token" },
            AircraftAccess(AircraftSummary("aircraft", "N734QA", "test"), role), null, {}, { "" })
        compose.setContent { MyTailLogTheme(dark = false) { DocumentAnalysisSheet(recs, Rec(json("id" to "front", "title" to "Test Form 337"))) {} } }
        compose.waitUntil(5000) { compose.onAllNodesWithText("Vacuum pump").fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun correctingAndAcceptingFindingSubmitsReviewRatherThanInstallingEquipment() {
        open()
        compose.onNodeWithText("Return-to-service decision: rejected").assertExists()
        compose.onNodeWithText("Review finding").performScrollTo().performClick()
        compose.onNodeWithText("Title").performScrollTo().performTextReplacement("Corrected pump installation")
        compose.onNodeWithText("Matching logbook entry").performScrollTo().performClick()
        compose.onNodeWithText("2008-11-28 · Pump replacement").performClick()
        compose.onNodeWithText("Accept historical finding").performScrollTo().performClick()
        compose.waitUntil(5000) { synchronized(reviews) { reviews.isNotEmpty() } }
        val sent = synchronized(reviews) { reviews.single() }
        assertEquals(4.0, sent.d("revision")!!, 0.0)
        val review = sent.rows("reviews").single()
        assertEquals("accept", review.s("decision"))
        val event = review["event"]!!.jsonObject
        assertEquals("Corrected pump installation", event.s("title"))
        assertEquals("entry-1", event.s("log_entry_id"))
        assertEquals("equipment_install", event.s("kind"))
        assertEquals("2008-11-28", event.s("event_date"))
        assertFalse(event.containsKey("is_installed"))
        assertEquals("front", event.rows("citations").single().s("document_id"))
        assertEquals(2.0, event.rows("citations").single().d("page")!!, 0.0)
    }

    @Test fun staleReviewKeepsCorrectionsAvailableForRecovery() {
        stale = true
        open()
        compose.onNodeWithText("Review finding").performScrollTo().performClick()
        compose.onNodeWithText("Title").performScrollTo().performTextReplacement("Keep this correction")
        compose.onNodeWithText("Accept historical finding").performScrollTo().performClick()
        compose.waitUntil(5000) { compose.onAllNodesWithText("Review changed; reload it").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Keep this correction").assertExists()
        assertFalse(accepted)
    }

    @Test fun refreshingAnOpenDraftDoesNotRebaseItsRevision() {
        open()
        compose.onNodeWithText("Review finding").performScrollTo().performClick()
        compose.onNodeWithText("Title").performScrollTo().performTextReplacement("Keep old evidence visible")
        revision = 5
        compose.onNodeWithText("Refresh reading status").performScrollTo().performClick()
        compose.waitUntil(5000) { loads.get() >= 2 }
        compose.onNodeWithText("Accept historical finding").performScrollTo().performClick()
        compose.waitUntil(5000) { compose.onAllNodesWithText("Review changed; reload it").fetchSemanticsNodes().isNotEmpty() }
        assertEquals(4.0, synchronized(reviews) { reviews.single().d("revision")!! }, 0.0)
        compose.onNodeWithText("Keep old evidence visible").assertExists()
        assertFalse(accepted)
    }

    @Test fun changingFindingKindClearsExplicitEquipmentOptIn() {
        open()
        compose.onNodeWithText("Review finding").performScrollTo().performClick()
        compose.onNode(isToggleable()).performScrollTo().assertIsOff().performClick()
        compose.onNode(isToggleable()).assertIsOn()
        compose.onNodeWithText("What happened?").performScrollTo().performClick()
        compose.onNodeWithText("Reference").performClick()
        compose.onNodeWithText("Also update equipment").assertDoesNotExist()
        compose.onNodeWithText("What happened?").performScrollTo().performClick()
        compose.onNodeWithText("Equipment installation / replacement").performClick()
        compose.onNode(isToggleable()).performScrollTo().assertIsOff()
        compose.onNodeWithText("Accept historical finding").performScrollTo().performClick()
        compose.waitUntil(5000) { synchronized(reviews) { reviews.isNotEmpty() } }
        val review = synchronized(reviews) { reviews.single() }.rows("reviews").single()
        assertFalse(review.containsKey("component_effect"))
    }

    @Test fun viewerCanInspectEvidenceButCannotQueueOrAccept() {
        open(AircraftRole.Viewer)
        compose.onNodeWithText("Review finding").assertDoesNotExist()
        compose.onNodeWithText("Read again").assertDoesNotExist()
        compose.onNodeWithText("Open source · page 2").assertExists()
    }
}
