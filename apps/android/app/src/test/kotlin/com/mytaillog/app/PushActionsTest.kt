package com.mytaillog.app

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.Intent
import android.service.notification.StatusBarNotification
import androidx.test.core.app.ApplicationProvider
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.testing.WorkManagerTestInitHelper
import app.cash.sqldelight.driver.jdbc.sqlite.JdbcSqliteDriver
import com.mytaillog.core.api.SyncApi
import com.mytaillog.core.db.mirror.MirrorDatabase
import com.mytaillog.core.db.outbox.OutboxDatabase
import com.mytaillog.core.domain.Mutation
import com.mytaillog.core.domain.PullPage
import com.mytaillog.core.domain.PushResult
import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.request.HttpRequestData
import io.ktor.http.HttpHeaders
import io.ktor.http.content.TextContent
import io.ktor.http.headersOf
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.IOException
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime

/**
 * NAT-12 / NAT-13 on Android: data pushes drawn on their own channel with their category's actions, "Remind me" queued
 * in the outbox without signal, one notification per reading batch, and the full device record.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class PushActionsTest {
    @get:Rule val tmp = TemporaryFolder()
    private lateinit var app: Application
    private val ny = ZoneId.of("America/New_York")
    /** Wed Nov 18, 2026, 10:00 in New York. */
    private val wednesday = ZonedDateTime.of(2026, 11, 18, 10, 0, 0, 0, ny)

    @Before fun grant() {
        app = ApplicationProvider.getApplicationContext()
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        devicePrefs(app).edit().clear().apply()
    }

    private fun active(): List<StatusBarNotification> = app.getSystemService(NotificationManager::class.java).activeNotifications.toList()

    /** An offline phone's store: every push and pull fails like airplane mode. */
    private fun offlineStore(): OfflineStore {
        Class.forName("org.sqlite.JDBC")
        return OfflineStore("u1", tmp.root,
            JdbcSqliteDriver(JdbcSqliteDriver.IN_MEMORY).also { MirrorDatabase.Schema.create(it) },
            JdbcSqliteDriver(JdbcSqliteDriver.IN_MEMORY).also { OutboxDatabase.Schema.create(it) },
            object : SyncApi {
                override suspend fun pull(cursor: Long, limit: Int): PullPage = throw IOException("offline")
                override suspend fun push(mutations: List<Mutation>): List<PushResult> = throw IOException("offline")
                override suspend fun resolveConflict(mutationId: String, resolution: String) = throw IOException("offline")
            }, object : PageUploads {
                override suspend fun target(aircraftId: String, kind: String, pageId: String, logbookId: String, bytes: Long): UploadTarget? = throw IOException("offline")
                override suspend fun put(target: UploadTarget, bytes: ByteArray) = throw IOException("offline")
            })
    }

    private val due = mapOf(
        "kind" to "due", "channel_id" to "due", "category" to "DUE",
        "title" to "N734DM: Annual due Dec 31", "body" to "43 days left.",
        EXTRA_DEEP_LINK to "mytaillog://aircraft/ac1/status/item/mx:annual",
        "aircraftId" to "ac1", "items" to """[{"itemKey":"mx:annual","dueSignature":"2026-12-31"}]""",
    )

    private fun Notification.actionTitles() = actions.orEmpty().map { it.title.toString() }

    @Test fun snoozeEndsAt0900AWeekOutOrTheComingFriday() {
        assertEquals(Instant.parse("2026-11-25T14:00:00Z"), snoozeUntil(SnoozeFor.Week, wednesday))
        assertEquals(Instant.parse("2026-11-20T14:00:00Z"), snoozeUntil(SnoozeFor.Friday, wednesday))
        // On a Friday it is next week's, as the server's "Remind me Friday".
        assertEquals(Instant.parse("2026-11-27T14:00:00Z"), snoozeUntil(SnoozeFor.Friday, ZonedDateTime.of(2026, 11, 20, 8, 0, 0, 0, ny)))
        // Across the end of daylight time (Nov 1): 09:00 local stays 09:00.
        assertEquals(Instant.parse("2026-11-04T14:00:00Z"), snoozeUntil(SnoozeFor.Week, ZonedDateTime.of(2026, 10, 28, 12, 0, 0, 0, ny)))
        assertEquals("Reminder moved to Nov 25.", snoozedText(Instant.parse("2026-11-25T14:00:00Z"), ny, 1))
    }

    @Test fun pushDataIsParsedWithSafeDefaults() {
        val n = parsePushData(due)
        assertEquals(listOf(SnoozeItem("mx:annual", "2026-12-31")), n.items)
        assertEquals("ac1", n.aircraftId)
        val old = parsePushData(mapOf("title" to "Pages ready", EXTRA_DEEP_LINK to "mytaillog://aircraft/a9/review", "channel_id" to "nonsense"))
        assertEquals("due", old.kind)
        assertEquals(Channels.DUE, old.channelId)
        assertEquals("a9", old.aircraftId)
        assertTrue(parseSnoozeItems("not json").isEmpty())
        assertTrue(parseSnoozeItems("""[{"itemKey":"mx:a"}]""").isEmpty())
    }

    @Test fun aDueReminderOffersMarkDoneRemindMeInAWeekAndOpenThePageOnComingDue() {
        assertTrue(PushNotifier.show(app, due))
        val sbn = active().single { it.notification.extras.getString(Notification.EXTRA_TITLE) == "N734DM: Annual due Dec 31" }
        assertEquals(Channels.DUE, sbn.notification.channelId)
        assertEquals(listOf("Mark done", "Remind me in a week", "Open the page"), sbn.notification.actionTitles())
        // Mark done opens the item: a completion needs a date, a meter and an entry.
        assertEquals(due[EXTRA_DEEP_LINK], shadowOf(sbn.notification.actions[0].actionIntent).savedIntent.dataString)
        // Open the page opens the push's link in the app.
        val page = shadowOf(sbn.notification.actions[2].actionIntent).savedIntent
        assertEquals(due[EXTRA_DEEP_LINK], page.dataString)
        assertEquals(MainActivity::class.java.name, page.component!!.className)
    }

    @Test fun visitAndSeveralItemsGetTheirOwnActions() {
        PushNotifier.show(app, due + mapOf("kind" to "visit", "category" to "VISIT", "title" to "N734DM: three items fit one visit", EXTRA_DEEP_LINK to "mytaillog://aircraft/ac1/status/visit/v1"))
        PushNotifier.show(app, due + mapOf("category" to "DUE_MANY", "title" to "N734DM: 3 items coming due", EXTRA_DEEP_LINK to "mytaillog://aircraft/ac1/status"))
        fun titled(t: String) = active().single { it.notification.extras.getString(Notification.EXTRA_TITLE) == t }.notification
        assertEquals(listOf("Plan the visit", "Remind me Friday"), titled("N734DM: three items fit one visit").actionTitles())
        assertEquals(listOf("Remind me in a week", "Review"), titled("N734DM: 3 items coming due").actionTitles())
    }

    @Test fun remindMeInAWeekQueuesTheSnoozeOfflineAndSaysWhere() {
        PushNotifier.show(app, due)
        val sbn = active().single { it.notification.extras.getString(Notification.EXTRA_TITLE) == "N734DM: Annual due Dec 31" }
        val action = sbn.notification.actions.single { it.title.toString() == "Remind me in a week" }
        val intent: Intent = shadowOf(action.actionIntent).savedIntent
        assertEquals(PushActionReceiver::class.java.name, intent.component!!.className)

        val store = offlineStore()
        var kicked = 0
        assertTrue(PushActionReceiver.handle(app, intent, store, wednesday) { kicked++ })
        val queued = store.queued().single()
        assertEquals("reminder.snooze", queued.type)
        assertEquals("ac1", queued.aircraft_id)
        val payload = Json.parseToJsonElement(queued.payload).jsonObject
        assertEquals("mx:annual", payload["itemKey"]!!.jsonPrimitive.content)
        assertEquals("2026-12-31", payload["dueSignature"]!!.jsonPrimitive.content)
        assertEquals("2026-11-25T14:00:00Z", payload["until"]!!.jsonPrimitive.content)
        assertEquals(1, kicked)
        // The same notification now says where the reminder went, with no actions left.
        val moved = active().single { it.id == sbn.id && it.tag == sbn.tag }.notification
        assertEquals("Reminder moved to Nov 25.", moved.extras.getString(Notification.EXTRA_TITLE))
        assertTrue(moved.actions.isNullOrEmpty())
    }

    @Test fun aStoreThatRefusesTheSnoozeLeavesTheReminderAsItWas() = runTest {
        PushNotifier.show(app, due)
        val sbn = active().single { it.notification.extras.getString(Notification.EXTRA_TITLE) == "N734DM: Annual due Dec 31" }
        val intent = shadowOf(sbn.notification.actions.single { it.title.toString() == "Remind me in a week" }.actionIntent).savedIntent
        val store = offlineStore()
        store.close() // every enqueue now fails
        var kicked = 0
        assertFalse(PushActionReceiver.handle(app, intent, store, wednesday) { kicked++ })
        assertEquals(0, kicked)
        // Nothing was queued, so the note doesn't claim the reminder moved.
        val still = active().single { it.id == sbn.id && it.tag == sbn.tag }.notification
        assertEquals("N734DM: Annual due Dec 31", still.extras.getString(Notification.EXTRA_TITLE))
    }

    @Test fun signedOutSnoozeQueuesNothingAndClearsTheNote() {
        PushNotifier.show(app, due)
        val sbn = active().single { it.notification.extras.getString(Notification.EXTRA_TITLE) == "N734DM: Annual due Dec 31" }
        val intent = shadowOf(sbn.notification.actions.single { it.title.toString() == "Remind me in a week" }.actionIntent).savedIntent
        assertFalse(PushActionReceiver.handle(app, intent, null, wednesday))
        assertTrue(active().none { it.id == sbn.id })
    }

    @Test fun readingProgressAndPagesReadShareOneNotificationPerBatch() {
        val progress = mapOf("kind" to "reading_progress", "channel_id" to "reading", "batchId" to "b1", "aircraftId" to "ac1",
            "read" to "2", "total" to "6", "active" to "4", "waiting" to "0")
        assertTrue(PushNotifier.show(app, progress))
        assertTrue(PushNotifier.show(app, progress + ("read" to "4")))
        var mine = active().filter { it.tag == PushNotifier.readingTag("b1") }
        assertEquals(1, mine.size)
        assertEquals(Channels.READING, mine.single().notification.channelId)
        assertEquals("Reading 6 pages · 4 of 6 read", mine.single().notification.extras.getString(Notification.EXTRA_TITLE))

        val done = mapOf("kind" to "reading_done", "channel_id" to "pages", "category" to "PAGES_READ", "batchId" to "b1",
            "aircraftId" to "ac1", "needsLook" to "2", "title" to "6 pages are read. 2 need a look.", "body" to "Airframe p. 14 to 19.",
            EXTRA_DEEP_LINK to "mytaillog://aircraft/ac1/review")
        assertTrue(PushNotifier.show(app, done))
        assertTrue(PushNotifier.show(app, done)) // a second delivery replaces, never stacks
        mine = active().filter { it.tag == PushNotifier.readingTag("b1") }
        assertEquals(1, mine.size)
        val note = mine.single().notification
        assertEquals(Channels.PAGES, note.channelId)
        assertEquals(listOf("Review the 2", "Later"), note.actionTitles())
        // A late progress push can't turn it back into progress.
        assertFalse(PushNotifier.show(app, progress))
        assertEquals(Channels.PAGES, active().single { it.tag == PushNotifier.readingTag("b1") }.notification.channelId)
        // Once dismissed it stays gone, even if the push is delivered again.
        app.getSystemService(NotificationManager::class.java).cancel(PushNotifier.readingTag("b1"), PushNotifier.READING_ID)
        assertFalse(PushNotifier.show(app, done))
        assertTrue(active().none { it.tag == PushNotifier.readingTag("b1") })
    }

    @Test fun laterDismissesThePagesReadNote() {
        PushNotifier.show(app, mapOf("kind" to "reading_done", "batchId" to "b2", "title" to "3 pages are read.", "category" to "PAGES_READ"))
        val sbn = active().single { it.tag == PushNotifier.readingTag("b2") }
        val later = shadowOf(sbn.notification.actions.single { it.title.toString() == "Later" }.actionIntent).savedIntent
        assertFalse(PushActionReceiver.handle(app, later, null))
        assertTrue(active().none { it.tag == PushNotifier.readingTag("b2") })
    }

    @Test fun theDoneListKeepsTheNewestBatchesInOrder() {
        val ids = (0..PushNotifier.DONE_KEPT).map { "batch-$it" } // one more than are kept
        ids.forEach { PushNotifier.markDone(app, it) }
        assertFalse(PushNotifier.isDone(app, "batch-0")) // only the oldest goes
        assertTrue(ids.drop(1).all { PushNotifier.isDone(app, it) })
        // Marking an old batch again makes it the newest, so the next one to go is batch-2.
        PushNotifier.markDone(app, "batch-1")
        PushNotifier.markDone(app, "batch-new")
        assertTrue(PushNotifier.isDone(app, "batch-1"))
        assertFalse(PushNotifier.isDone(app, "batch-2"))
        assertTrue(PushNotifier.isDone(app, "batch-3"))
    }

    @Test fun theReadingWorkerNeverRunsInTheBackgroundOrAsExpeditedWork() {
        WorkManagerTestInitHelper.initializeTestWorkManager(app)
        val wm = WorkManager.getInstance(app)
        fun jobs(): List<WorkInfo> = wm.getWorkInfosForUniqueWork(ReadingWorker.uniqueName("ac1")).get()
        // Backgrounded (no activity started): nothing is enqueued; the server's FCM pushes carry the progress.
        assertFalse(AppForeground.visible)
        ReadingWorker.start(app, "ac1", listOf("b1"), "N734DM")
        assertTrue(jobs().isEmpty())

        val activity = Robolectric.buildActivity(android.app.Activity::class.java).get()
        AppForeground.onActivityStarted(activity)
        try {
            ReadingWorker.start(app, "ac1", listOf("b1"), "N734DM")
            assertEquals(1, jobs().size)
            // Plain work: an expedited request is what would need a foreground service.
            assertFalse(ReadingWorker.request("ac1", listOf("b1"), null).workSpec.expedited)
        } finally {
            AppForeground.onActivityStopped(activity)
        }
        assertFalse(AppForeground.visible)
    }

    @Test fun theReadingWorkerUsesTheSameSlotAsThePush() {
        fun batch(read: Int, queued: Int) = BatchProgress("b3", "Airframe", 4, 4, queued, 0, 0, read, 0, 1, 0)
        assertTrue(showReadingRound(app, "ac1", "N734DM", listOf(batch(1, 3))))
        assertFalse(showReadingRound(app, "ac1", "N734DM", listOf(batch(4, 0))))
        val mine = active().filter { it.tag == PushNotifier.readingTag("b3") }
        assertEquals(1, mine.size)
        assertEquals(Channels.PAGES, mine.single().notification.channelId)
        assertEquals("4 pages are read. 1 needs a look.", mine.single().notification.extras.getString(Notification.EXTRA_TITLE))
        // The server's push for the same batch replaces it rather than adding a second note.
        PushNotifier.show(app, mapOf("kind" to "reading_done", "batchId" to "b3", "title" to "4 pages are read. 1 needs a look.", "category" to "PAGES_READ"))
        assertEquals(1, active().count { it.tag == PushNotifier.readingTag("b3") })
    }

    @Test fun progressIsSilentWhenTurnedOffAndASyncPushOnlyPulls() {
        devicePrefs(app).edit().putBoolean(ReadingWorker.PREF_READING, false).apply()
        assertFalse(PushNotifier.show(app, mapOf("kind" to "reading_progress", "batchId" to "b4", "read" to "1", "total" to "2", "active" to "1")))
        var pulls = 0
        assertFalse(PushNotifier.show(app, mapOf("kind" to "sync", "channel_id" to "sync")) { pulls++ })
        assertEquals(1, pulls)
        assertTrue(active().isEmpty())
        assertNull(progressText(3, 3, 0, 0))
    }

    @Test fun theDeviceRecordCarriesVersionLocaleAndZone() = runTest {
        val calls = mutableListOf<HttpRequestData>()
        val client = HttpClient(MockEngine { request -> calls += request; respond("{\"ok\":true}", headers = headersOf(HttpHeaders.ContentType, "application/json")) })
        NotifyApi(client, "https://test.example") { "token" }.registerDevice("fcm-token", "2.0.0", "en-US", "America/New_York")
        val body = Json.parseToJsonElement((calls.single().body as TextContent).text).jsonObject
        assertEquals("https://test.example/api/push", calls.single().url.toString())
        assertEquals(listOf("fcm-token", "android", "2.0.0", "en-US", "America/New_York"),
            listOf("token", "platform", "appVersion", "locale", "timeZone").map { body[it]!!.jsonPrimitive.content })
        client.close()
    }
}
