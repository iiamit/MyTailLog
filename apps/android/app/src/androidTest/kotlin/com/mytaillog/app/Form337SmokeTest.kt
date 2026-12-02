package com.mytaillog.app

import android.content.Intent
import android.content.pm.ActivityInfo
import android.graphics.Bitmap
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/** Real-device rendering and interaction over the debug-only fixture; no account or hosted traffic. */
@RunWith(AndroidJUnit4::class)
class Form337SmokeTest {
    @get:Rule val compose = createEmptyComposeRule()

    private fun open(viewer: Boolean = false): ActivityScenario<OwnerWorkspacePreviewActivity> {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        return ActivityScenario.launch(Intent(context, OwnerWorkspacePreviewActivity::class.java)
            .putExtra("screen", "form337").putExtra("viewer", viewer).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    private fun awaitText(text: String) {
        compose.waitUntil(10000) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun capture(name: String) {
        compose.waitForIdle()
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val kind = if (context.resources.configuration.smallestScreenWidthDp >= 600) "tablet" else "phone"
        val file = File(context.getExternalFilesDir("qa"), "form337-$kind-$name.png")
        file.parentFile?.mkdirs()
        instrumentation.uiAutomation.takeScreenshot().also { bitmap -> file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }; bitmap.recycle() }
    }

    @Test fun groupedFormCanBeReviewedAndSourceOpenedAcrossOrientations() {
        open().use { scenario ->
            awaitText("Read or review Form 337")
            compose.onNodeWithText("Read or review Form 337").performClick()
            awaitText("Review finding")
            for ((orientation, name) in listOf(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT to "portrait", ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE to "landscape", ActivityInfo.SCREEN_ORIENTATION_REVERSE_LANDSCAPE to "landscape-reverse")) {
                scenario.onActivity { it.requestedOrientation = orientation }
                awaitText("Review finding")
                compose.onNodeWithText("Review finding").performScrollTo().assertIsDisplayed()
                capture(name)
            }
            scenario.onActivity { it.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT }
            awaitText("Review finding")
            compose.onNodeWithText("Review finding").performScrollTo().performClick()
            compose.onNodeWithText("Title").performScrollTo().performTextReplacement("Vacuum pump installation")
            capture("review")
            compose.onNodeWithText("Open source · page 2").performScrollTo().performClick()
            awaitText("Source · page 2")
            compose.waitUntil(10000) { compose.onAllNodesWithText("2 / 2").fetchSemanticsNodes().isNotEmpty() }
            capture("source-page2")
            InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK)
            capture("after-source-back")
            awaitText("Accept historical finding")
            compose.onNodeWithText("Accept historical finding").performScrollTo().performClick()
            awaitText("Accepted history")
            compose.onNodeWithText("Review finding").assertDoesNotExist()
            compose.onNodeWithText("Accepted history").performScrollTo().assertIsDisplayed()
            capture("accepted")
        }
    }

    @Test fun viewerSeesEvidenceWithoutEditingActions() {
        open(viewer = true).use {
            awaitText("Read or review Form 337")
            compose.onNodeWithText("Read or review Form 337").performClick()
            awaitText("Open source · page 2")
            compose.onNodeWithText("Review finding").assertDoesNotExist()
            compose.onNodeWithText("Read again").assertDoesNotExist()
            compose.onNodeWithText("Open source · page 2").performScrollTo().assertIsDisplayed()
        }
    }
}
