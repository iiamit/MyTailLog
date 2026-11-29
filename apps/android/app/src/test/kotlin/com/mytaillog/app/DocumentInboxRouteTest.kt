package com.mytaillog.app

import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isSelectable
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.navigation.NavHostController
import androidx.navigation.compose.rememberNavController
import app.cash.sqldelight.driver.jdbc.sqlite.JdbcSqliteDriver
import com.mytaillog.core.api.AircraftAccess
import com.mytaillog.core.api.AircraftRole
import com.mytaillog.core.api.AircraftSummary
import com.mytaillog.core.api.SyncApi
import com.mytaillog.core.db.mirror.MirrorDatabase
import com.mytaillog.core.db.outbox.OutboxDatabase
import com.mytaillog.core.domain.Mutation
import com.mytaillog.core.domain.PullPage
import com.mytaillog.core.domain.PushResult
import com.mytaillog.design.MyTailLogTheme
import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.headersOf
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * COR-01: with `notify` set, as production always passes it (MainActivity), "Document inbox" and "Import oil report"
 * open the Document inbox, not the Notifications inbox registered in the same Aircraft graph.
 */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w411dp-h891dp")
class DocumentInboxRouteTest {
    @get:Rule val compose = createComposeRule()
    @get:Rule val tmp = TemporaryFolder()
    private val calls = mutableListOf<String>()
    private lateinit var recs: Recs
    private lateinit var notify: NotifyApi

    /** DocumentInboxScreen's first line; the Notifications inbox never says it. */
    private val documentInbox = "Upload once, then review where each document belongs. Originals are retained. Nothing updates maintenance or expenses until you approve it."

    @Before fun prepare() {
        Class.forName("org.sqlite.JDBC")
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
            val path = request.url.encodedPath
            synchronized(calls) { calls += path }
            val answer = when {
                path.endsWith("/api/me/notifications") -> """{"items":[]}"""
                path.endsWith("/inbox") -> """{"items":[],"canEdit":true,"logbooks":[]}"""
                path.endsWith("/time-checks") -> "[]"
                else -> "{}"
            }
            respond(answer, headers = headersOf(HttpHeaders.ContentType, "application/json"))
        })
        val access = AircraftAccess(AircraftSummary("11111111-1111-4111-a111-111111111111", "N734QA", "test"), AircraftRole.Owner)
        recs = Recs(store, RecordsApi(client, "https://test.example", "https://test.supabase.co", "public") { "test-token" }, access, null, {}, { "" })
        notify = NotifyApi(client, "https://test.example") { "test-token" }
    }

    private fun tab(label: String) = compose.onNode(hasText(label) and isSelectable())

    private fun awaitText(text: String) {
        compose.waitUntil(5000) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun assertDocumentInbox() {
        awaitText(documentInbox)
        compose.onAllNodesWithText("Notifications").fetchSemanticsNodes().let { assertTrue("the Notifications inbox opened", it.isEmpty()) }
        assertTrue("the Notifications inbox was fetched", synchronized(calls) { calls.none { it.endsWith("/api/me/notifications") } })
    }

    @Test fun phoneAircraftRowOpensTheDocumentInbox() {
        compose.setContent { MyTailLogTheme(dark = false) { PhoneShell(recs = recs, notify = notify) } }
        tab("Aircraft").performClick()
        compose.onNodeWithText("Document inbox").performScrollTo().performClick()
        assertDocumentInbox()
    }

    @Test fun phoneImportOilReportOpensTheDocumentInbox() {
        lateinit var nav: NavHostController
        compose.setContent { MyTailLogTheme(dark = false) { nav = rememberNavController(); PhoneShell(nav = nav, recs = recs, notify = notify) } }
        tab("Aircraft").performClick()
        compose.runOnIdle { nav.navigate(Routes.OIL) }
        compose.onNodeWithText("Import oil report").performScrollTo().performClick()
        assertDocumentInbox()
    }

    @Test fun phoneSettingsStillOpensTheNotificationsInbox() {
        lateinit var nav: NavHostController
        compose.setContent { MyTailLogTheme(dark = false) { nav = rememberNavController(); PhoneShell(nav = nav, recs = recs, notify = notify) } }
        tab("Aircraft").performClick()
        compose.runOnIdle { nav.navigate(SETTINGS_ON_PHONE) }
        compose.onNodeWithText("Notifications").performClick()
        compose.waitUntil(5000) { synchronized(calls) { calls.any { it.endsWith("/api/me/notifications") } } }
        compose.onAllNodesWithText(documentInbox).fetchSemanticsNodes().let { assertTrue("the Document inbox opened", it.isEmpty()) }
    }

    @Test @Config(qualifiers = "w1280dp-h800dp-land")
    fun tabletLinkToTheDocumentInboxOpensItInTheRightLeaf() {
        compose.setContent { MyTailLogTheme(dark = false) { TabletShell(recs = recs, notify = notify, go = Landing(Destination.Aircraft, Routes.DOCUMENT_INBOX)) } }
        assertDocumentInbox()
    }

    @Test @Config(qualifiers = "w1280dp-h800dp-land")
    fun tabletImportOilReportOpensTheDocumentInbox() {
        compose.setContent { MyTailLogTheme(dark = false) { TabletShell(recs = recs, notify = notify, go = Landing(Destination.Aircraft, Routes.OIL)) } }
        compose.onNodeWithText("Import oil report").performScrollTo().performClick()
        assertDocumentInbox()
    }
}
