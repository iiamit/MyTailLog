package com.mytaillog.app

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import androidx.test.core.app.ApplicationProvider
import com.google.firebase.messaging.RemoteMessage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class PushServiceTest {
    @Test
    fun dataMessageOpensItsAircraftReviewWhenTapped() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        val link = "mytaillog://aircraft/test-aircraft/review"
        val service = Robolectric.buildService(PushService::class.java).create().get()
        service.onMessageReceived(RemoteMessage.Builder("test-sender")
            .addData("title", "Pages ready")
            .addData("body", "Review your logbook pages")
            .addData(EXTRA_DEEP_LINK, link).build())

        val notes = app.getSystemService(NotificationManager::class.java).activeNotifications
        val note = notes.single { it.notification.extras.getString(Notification.EXTRA_TITLE) == "Pages ready" }.notification
        assertEquals("Review your logbook pages", note.extras.getString(Notification.EXTRA_TEXT))
        val intent = shadowOf(note.contentIntent).savedIntent
        assertEquals(MainActivity::class.java.name, intent.component!!.className)
        assertEquals(link, intent.dataString)
    }

    @Test
    fun deniedNotificationPermissionDoesNotPostOrCrash() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        shadowOf(app).denyPermissions(Manifest.permission.POST_NOTIFICATIONS)
        val service = Robolectric.buildService(PushService::class.java).create().get()
        service.onMessageReceived(RemoteMessage.Builder("test-sender").addData("title", "Pages ready").build())
        assertTrue(app.getSystemService(NotificationManager::class.java).activeNotifications.isEmpty())
    }
}
