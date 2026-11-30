package com.mytaillog.app

import android.os.Build
import androidx.compose.ui.test.junit4.accessibility.enableAccessibilityChecks
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.tryPerformAccessibilityChecks
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * REL-02: Google's Accessibility Test Framework (05 §28 `AccessibilityChecks`) on the first screen a new owner sees.
 * Compose runs ATF on API 34 and later only, so the API 29 emulator skips this class.
 */
@RunWith(AndroidJUnit4::class)
@SdkSuppress(minSdkVersion = 34)
class AccessibilitySmokeTest {
    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun signInPassesTheAccessibilityChecks() {
        if (Build.VERSION.SDK_INT < 34) return
        compose.enableAccessibilityChecks()
        compose.waitForIdle()
        compose.onRoot().tryPerformAccessibilityChecks()
    }
}
