package com.mytaillog.app

import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.work.testing.WorkManagerTestInitHelper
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
import io.ktor.client.engine.mock.respondError
import io.ktor.http.HttpStatusCode
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.IOException

/**
 * NAT-14 through the real Shell: the editors-only rule lives in the Shell's wiring (a records host that can edit), and
 * the tap queues exactly one mx.seedStandard in the outbox, the same change Maintenance's empty list queues.
 */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w411dp-h891dp")
class StatusSeedShellTest {
    @get:Rule val compose = createComposeRule()
    @get:Rule val tmp = TemporaryFolder()

    private val id = "a1"
    private lateinit var store: OfflineStore

    private val offline = object : SyncApi {
        override suspend fun pull(cursor: Long, limit: Int): PullPage = throw IOException("offline")
        override suspend fun push(mutations: List<Mutation>): List<PushResult> = throw IOException("offline")
        override suspend fun resolveConflict(mutationId: String, resolution: String) {}
    }

    @Before
    fun setUp() {
        WorkManagerTestInitHelper.initializeTestWorkManager(RuntimeEnvironment.getApplication())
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
    }

    private fun show(role: AircraftRole) {
        val app = RuntimeEnvironment.getApplication()
        val http = HttpClient(MockEngine { respondError(HttpStatusCode.ServiceUnavailable) })
        val capture = CaptureHost(store, CaptureApi(http, "https://x") { "" }, app)
        val records = RecordsApi(http, "https://x", "https://s", "k") { "" }
        val empty = sampleSnapshot().let { s -> s.copy(body = s.body.copy(aircraftId = id, items = emptyList(), situation = "attention")) }
        val access = AircraftAccess(AircraftSummary(id, "N1234X", "u1"), role)
        val status = StatusHost(StatusUi(listOf(access), id, empty, loading = false), refresh = {}, select = {})
        compose.setContent { MyTailLogTheme(dark = false) { Shell(status = status, capture = capture, records = records) } }
        compose.onNodeWithText("Nothing is tracked yet. Set up the standard inspections to see what's due.").assertExists()
    }

    @Test
    fun aViewerGetsNoSeedButton() {
        show(AircraftRole.Viewer)
        compose.onNodeWithText("Add the standard inspections").assertDoesNotExist()
        assertEquals(emptyList<String>(), store.queued().map { it.type })
    }

    @Test
    fun anOwnersTapQueuesOneSeedAndWaitsOnTheOutbox() {
        show(AircraftRole.Owner)
        compose.onNodeWithText("Add the standard inspections").performScrollTo().performClick()
        compose.waitForIdle()
        assertEquals(listOf("mx.seedStandard"), store.queued().map { it.type })
        assertEquals(id, store.queued().single().aircraft_id)
        // While the change waits on this phone the button says so and can't queue a second one.
        compose.onNodeWithText("Adding the standard inspections").performClick()
        compose.waitForIdle()
        assertEquals(1, store.queued().size)
    }
}
