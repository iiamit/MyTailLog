package com.mytaillog.app

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isSelectable
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.work.testing.WorkManagerTestInitHelper
import app.cash.sqldelight.driver.jdbc.sqlite.JdbcSqliteDriver
import com.mytaillog.core.api.AccountApi
import com.mytaillog.core.api.AircraftAccess
import com.mytaillog.core.api.AircraftRole
import com.mytaillog.core.api.AircraftSummary
import com.mytaillog.core.api.SyncApi
import com.mytaillog.core.api.createHttpClient
import com.mytaillog.core.db.mirror.MirrorDatabase
import com.mytaillog.core.db.outbox.OutboxDatabase
import com.mytaillog.core.domain.Mutation
import com.mytaillog.core.domain.PullPage
import com.mytaillog.core.domain.PushResult
import com.mytaillog.core.sync.RowRef
import com.mytaillog.design.MyTailLogTheme
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.request.HttpRequestData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.TextContent
import io.ktor.http.headersOf
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonObject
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
import java.io.File

/** NAT-01 and NAT-04: M-SYS-02 reaches every row, and Delete my account runs against a stubbed server. */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w411dp-h891dp")
class SettingsScreenTest {
    // Dispose the UI and its storage work before removing the files it reads.
    @get:Rule(order = 1) val compose = createComposeRule()
    @get:Rule(order = 0) val tmp = TemporaryFolder()

    private lateinit var store: OfflineStore
    private lateinit var settings: AppSettings
    /** The page cache limit AppSettings passed on (as MyTailLogApp hands it to PrefsCacheSettings). */
    private var limit: Long? = -1L
    private val requests = mutableListOf<HttpRequestData>()
    private val opened = mutableListOf<String>()
    private var deleted = 0
    private var synced = 0
    private var signedOut = 0
    private var status = HttpStatusCode.OK
    private var body = """{"ok":true}"""
    /** The minimum the stub server's pull names; above "2.0.0" gates [store]. */
    private var minAppVersion: String? = null

    private val server = object : SyncApi {
        override suspend fun pull(cursor: Long, limit: Int) = PullPage(emptyList(), cursor, false, minAppVersion = minAppVersion)
        override suspend fun push(mutations: List<Mutation>) = mutations.map { PushResult(it.id, PushResult.Status.Ok) }
        override suspend fun resolveConflict(mutationId: String, resolution: String) {}
    }

    @Before fun prepare() {
        val app = RuntimeEnvironment.getApplication()
        WorkManagerTestInitHelper.initializeTestWorkManager(app)
        Class.forName("org.sqlite.JDBC")
        store = OfflineStore(
            "u1", tmp.root,
            JdbcSqliteDriver(JdbcSqliteDriver.IN_MEMORY).also { MirrorDatabase.Schema.create(it) },
            JdbcSqliteDriver(JdbcSqliteDriver.IN_MEMORY).also { OutboxDatabase.Schema.create(it) },
            server, object : PageUploads {
                override suspend fun target(aircraftId: String, kind: String, pageId: String, logbookId: String, bytes: Long): UploadTarget? = null
                override suspend fun put(target: UploadTarget, bytes: ByteArray) {}
            },
            appVersion = "2.0.0",
        )
        settings = AppSettings(app.getSharedPreferences("settings-test-${System.nanoTime()}", 0)) { limit = it }
    }

    private fun host(): SettingsHost {
        val api = AccountApi(createHttpClient(MockEngine { req ->
            synchronized(requests) { requests += req }
            respond(body, status, headersOf(HttpHeaders.ContentType, "application/json"))
        }), "https://api.test", { "token-1" })
        return SettingsHost(
            email = "dana@example.com", appVersion = "2.0.0 (106)", store = store, settings = settings,
            signInMethods = { listOf("email", "google") },
            deleteAccount = { api.deleteAccount() },
            onDeleted = { deleted++ }, onSignOut = { signedOut++ }, syncNow = { synced++ },
            openWeb = { opened += it },
        )
    }

    private fun show(unsent: Long = 0, h: SettingsHost = host()) {
        compose.setContent { MyTailLogTheme(dark = false) { Column(Modifier.verticalScroll(rememberScrollState())) { SettingsContent(h, unsent) } } }
    }

    private fun row(text: String) = compose.onNodeWithText(text).performScrollTo()

    @Test
    fun everyRowIsReachable() {
        show()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Sign in with: Email, Google").fetchSemanticsNodes().isNotEmpty() }
        listOf(
            "Account", "Signed in as dana@example.com", "Appearance", "Match system", "Light", "Dark",
            "On this phone", "Clear cached pages", "Page cache limit", "Sync", "Sync now", "Rebuild from the server",
            "Help", "Help and docs", "What's new", "Privacy policy", "Licences", "About this app", "MyTailLog 2.0.0 (106)",
            "Copy diagnostics", "Sign out", "Delete my account",
        ).forEach { row(it).assertExists() }

        row("Help and docs").performClick()
        row("What's new").performClick()
        row("Privacy policy").performClick()
        assertEquals(listOf("/help", "/whats-new", "/privacy"), opened)
        row("Licences").performClick()
        row("Lucide icons: ISC License").assertExists()
        row("Copy diagnostics").performClick()
        row("Copied. Paste it into your email to MyTailLog support. It holds no records or email address.").assertExists()
        row("Sync now").performClick()
        assertEquals(1, synced)
    }

    @Test
    fun appearanceAndTheCacheLimitAreKept() {
        show()
        compose.onNode(hasText("Dark") and isSelectable()).performScrollTo().performClick()
        assertEquals(Appearance.Dark, settings.appearance.value)
        row("Page cache limit").performClick()
        compose.onNodeWithText("2 GB").performClick()
        assertEquals(CacheCeiling.GB2, settings.cacheCeiling.value)
        assertEquals("the page image cache trims to the new limit", 2_000_000_000L, limit)
    }

    @Test
    fun clearingTheCacheFreesUnpinnedPagesAndSaysHowMuch() {
        val v = "2026-11-01T10:00:00Z"
        var clock = 1_000_000L
        val images = PageImageCache(File(tmp.root, "cache"), object : com.mytaillog.core.db.CacheSettings {
            override val ceilingBytes: Long? = null
            override fun fullOfflineCopy(aircraftId: String) = false
        }, pinned = { setOf("cited") }, now = { clock++ })
        store.pageImages = images
        images.store("p1", thumb = false, version = v, bytes = ByteArray(250_000), trimNow = false)
        images.store("p1", thumb = true, version = v, bytes = ByteArray(50_000), trimNow = false)
        images.store("cited", thumb = false, version = v, bytes = ByteArray(100_000), trimNow = false)
        val snapshot = File(tmp.root, "cache/snapshots").apply { mkdirs() }.resolve("status-a1.json").apply { writeBytes(ByteArray(90_000)) }
        show()
        row("Clear cached pages").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Cleared 250 KB. Pages download again when you open them.").fetchSemanticsNodes().isNotEmpty() }
        assertEquals("the thumbnail and the cited page stay", 150_000L, store.cache.bytes())
        assertTrue(images.has("cited", thumb = false, version = v))
        assertTrue("offline Status keeps its last snapshot", snapshot.exists())
    }

    @Test
    fun rebuildWaitsForTheUpdateWhileGated() {
        minAppVersion = "2.1.0"
        runBlocking { store.syncNow() }
        assertEquals("2.1.0", store.sync.value.updateRequired)
        show()
        row("Rebuild from the server").assertIsNotEnabled()
        row("Update MyTailLog to rebuild this phone's copy. Everything on this phone is kept until then.").assertExists()
    }

    @Test
    fun signedEntriesSendTheOwnerToSupport() {
        status = HttpStatusCode.Conflict
        body = """{"error":"This account has logbook entries signed in MyTailLog.","code":"signed_entries"}"""
        show()
        row("Delete my account").performClick()
        compose.onNode(hasSetTextAction()).performTextInput("delete")
        compose.onAllNodesWithText("Delete my account").let { it[it.fetchSemanticsNodes().size - 1] }.performScrollTo().performClick()
        val copy = "Your account has logbook entries signed in MyTailLog, so it can't be deleted from the app. Email support@mytaillog.com and we'll remove it. Nothing was deleted."
        compose.waitUntil(5_000) { compose.onAllNodesWithText(copy).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Email support").performScrollTo().assertIsEnabled()
        assertEquals(0, deleted)
    }

    @Test
    fun deletingTheAccountNeedsTheWordAndCallsTheServerThenWipes() {
        show()
        row("Delete my account").performClick()
        compose.onNodeWithText("Delete your account?").assertExists()
        // The sheet's button, not the row behind it: the last match.
        fun deleteButton() = compose.onAllNodesWithText("Delete my account").fetchSemanticsNodes().size.let { compose.onAllNodesWithText("Delete my account")[it - 1] }
        deleteButton().performScrollTo().assertIsNotEnabled()
        compose.onNode(hasSetTextAction()).performTextInput("delet")
        deleteButton().assertIsNotEnabled()
        compose.onNode(hasSetTextAction()).performTextInput("E ")
        deleteButton().assertIsEnabled().performClick()
        compose.waitUntil(5_000) { deleted == 1 }

        val r = synchronized(requests) { requests.single() }
        assertEquals("https://api.test/api/account/delete", r.url.toString())
        assertEquals("""{"confirm":"delete"}""", (r.body as TextContent).text)
        assertEquals("Bearer token-1", r.headers[HttpHeaders.Authorization])
        assertEquals(0, signedOut)
    }

    @Test
    fun aFailedDeletionSaysNothingWasDeletedAndWipesNothing() {
        status = HttpStatusCode.InternalServerError
        show()
        row("Delete my account").performClick()
        compose.onNode(hasSetTextAction()).performTextInput("delete")
        compose.onAllNodesWithText("Delete my account").let { it[it.fetchSemanticsNodes().size - 1] }.performScrollTo().performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Your account wasn't deleted. Try again in a minute.").fetchSemanticsNodes().isNotEmpty() }
        assertEquals(0, deleted)
    }

    @Test
    fun deletionIsOnlineOnly() {
        store.setOnline(false)
        show()
        row("Delete my account").performClick()
        compose.onNodeWithText("Deleting your account needs signal.").performScrollTo().assertExists()
        compose.onNode(hasSetTextAction()).performTextInput("delete")
        compose.onAllNodesWithText("Delete my account").let { it[it.fetchSemanticsNodes().size - 1] }.performScrollTo().assertIsNotEnabled()
        assertTrue(requests.isEmpty())
    }

    @Test
    fun unsentWorkIsNamedAndMustBeSyncedOrAccepted() {
        store.enqueue(Mutation("m1", "squawk.create", "a1", buildJsonObject { put("id", "s1"); put("title", "Left brake") }), "Squawk: Left brake", RowRef("squawk", "s1"))
        show(unsent = 1)
        row("Delete my account").performClick()
        compose.onNodeWithText("1 change hasn't reached the server. Sync it first, or it is deleted with your account.").performScrollTo().assertExists()
        compose.onNode(hasSetTextAction()).performTextInput("delete")
        fun deleteButton() = compose.onAllNodesWithText("Delete my account").let { it[it.fetchSemanticsNodes().size - 1] }
        deleteButton().performScrollTo().assertIsNotEnabled()
        compose.onAllNodesWithText("Sync now").let { it[it.fetchSemanticsNodes().size - 1] }.performScrollTo().performClick()
        assertEquals(1, synced)
        compose.onNodeWithText("Delete them with my account").performScrollTo().performClick()
        deleteButton().performScrollTo().assertIsEnabled()
    }

    @Test
    fun theSwitcherOpensSettings() {
        val app = RuntimeEnvironment.getApplication()
        val client = createHttpClient(MockEngine { respond("{}", HttpStatusCode.OK, headersOf(HttpHeaders.ContentType, "application/json")) })
        val capture = CaptureHost(store, CaptureApi(client, "https://api.test") { "t" }, app)
        val access = AircraftAccess(AircraftSummary("11111111-1111-4111-a111-111111111111", "N734QA", "test"), AircraftRole.Owner)
        val status = StatusHost(StatusUi(listOf(access), access.aircraft.id, loading = false), {}, {})
        val h = host()
        compose.setContent {
            MyTailLogTheme(dark = false) {
                Shell(status = status, capture = capture, records = RecordsApi(client, "https://api.test", "https://x.supabase.co", "k") { "t" }, settings = h)
            }
        }
        compose.onNode(hasContentDescription("Switch aircraft", substring = true)).performClick()
        compose.onNodeWithText("Settings").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Copy diagnostics").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Copy diagnostics").performScrollTo().assertExists()
    }

    @Test @Config(qualifiers = "w1280dp-h800dp-land")
    fun theTabletRailOpensSettings() {
        val h = host()
        compose.setContent { MyTailLogTheme(dark = false) { TabletShell(account = { SettingsContent(h, 0) }) } }
        compose.onNodeWithText("Settings").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("on this phone ·", substring = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Copy diagnostics").assertExists()
    }

    @Test
    fun theUpdateGateBlocksUntilTheOwnerChoosesToWorkOffline() {
        var kept = false
        var store = 0
        compose.setContent { MyTailLogTheme(dark = false) { UpdateGate(onUpdate = { store++ }, onKeepOffline = { kept = true }) } }
        compose.onNodeWithText("Update MyTailLog to keep syncing").assertExists()
        compose.onNodeWithText("Update MyTailLog").performClick()
        assertEquals(1, store)
        compose.onNodeWithText("Keep working offline").performClick()
        assertTrue(kept)
    }
}
