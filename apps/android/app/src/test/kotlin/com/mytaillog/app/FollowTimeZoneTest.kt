package com.mytaillog.app

import android.content.Intent
import android.os.Looper
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf

/**
 * COR-09 wiring, as AppRoot uses it: a signed-in user's zone goes to [TimeZoneSync] at sign-in, on each return to the
 * foreground and when the system zone changes, and stops once the user is signed out.
 */
@RunWith(RobolectricTestRunner::class)
class FollowTimeZoneTest {
    @get:Rule val compose = createComposeRule()
    private val user = "33333333-3333-4333-a333-333333333333"

    private class Owner : LifecycleOwner {
        val registry = LifecycleRegistry.createUnsafe(this)
        override val lifecycle: Lifecycle get() = registry
    }

    private fun zoneChanged(zone: String?) {
        val app = RuntimeEnvironment.getApplication()
        val intent = Intent(Intent.ACTION_TIMEZONE_CHANGED).setPackage(app.packageName)
        if (zone != null) intent.putExtra("time-zone", zone)
        compose.runOnIdle { app.sendBroadcast(intent) }
        shadowOf(Looper.getMainLooper()).idle()
        compose.waitForIdle()
    }

    @Test fun sendsAtSignInOnEachForegroundAndWhenTheSystemZoneChanges() {
        val calls = mutableListOf<Pair<String, String?>>()
        val owner = Owner().apply { registry.currentState = Lifecycle.State.RESUMED }
        var device = "America/New_York"
        compose.setContent {
            CompositionLocalProvider(LocalLifecycleOwner provides owner) {
                FollowTimeZone(user, { u, z -> calls += u to z }, deviceZone = { device })
            }
        }
        compose.waitForIdle()
        assertEquals(listOf(user to "America/New_York"), calls) // sign-in / launch

        device = "America/Denver"
        compose.runOnIdle { owner.registry.currentState = Lifecycle.State.STARTED } // to the background
        compose.runOnIdle { owner.registry.currentState = Lifecycle.State.RESUMED } // and back
        compose.waitForIdle()
        assertEquals(user to "America/Denver", calls.last())
        assertEquals(2, calls.size)

        zoneChanged("Asia/Tokyo") // the system's own extra wins
        assertEquals(user to "Asia/Tokyo", calls.last())
        device = "Europe/Oslo"
        zoneChanged(null) // no extra: the device zone, read now
        assertEquals(user to "Europe/Oslo", calls.last())
        assertEquals(4, calls.size)
    }

    @Test fun nothingIsSentAfterSignOut() {
        val calls = mutableListOf<Pair<String, String?>>()
        var signedIn by mutableStateOf(true)
        compose.setContent { if (signedIn) FollowTimeZone(user, { u, z -> calls += u to z }, deviceZone = { "Asia/Tokyo" }) }
        compose.waitForIdle()
        assertEquals(1, calls.size)

        compose.runOnIdle { signedIn = false }
        compose.waitForIdle()
        zoneChanged("Europe/London") // the receiver went with the signed-in screen
        assertEquals(listOf(user to "Asia/Tokyo"), calls)
    }
}
