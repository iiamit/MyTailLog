package com.mytaillog.app

import android.content.Intent
import android.content.pm.ActivityInfo
import android.graphics.Rect
import android.view.InputDevice
import android.view.MotionEvent
import android.graphics.Bitmap
import android.os.Bundle
import android.os.SystemClock
import android.view.KeyEvent
import android.view.accessibility.AccessibilityNodeInfo
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

/** Real app clock and accessibility actions, including Activity recreation; no account or hosted traffic. */
@RunWith(AndroidJUnit4::class)
class Form337SmokeTest {
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private fun open(viewer: Boolean = false): ActivityScenario<OwnerWorkspacePreviewActivity> {
        val context = instrumentation.targetContext
        return ActivityScenario.launch(Intent(context, OwnerWorkspacePreviewActivity::class.java)
            .putExtra("screen", "form337").putExtra("viewer", viewer).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    private fun find(text: String, editable: Boolean = false): AccessibilityNodeInfo? {
        fun search(node: AccessibilityNodeInfo): AccessibilityNodeInfo? {
            if ((node.text?.toString() == text || node.contentDescription?.toString() == text) && (!editable || node.isEditable)) return node
            for (i in 0 until node.childCount) node.getChild(i)?.let { search(it)?.let { found -> return found } }
            return null
        }
        return instrumentation.uiAutomation.rootInActiveWindow?.let(::search)
    }

    private var scrollX: Float? = null
    private fun scroll(forward: Boolean): Boolean {
        val root = instrumentation.uiAutomation.rootInActiveWindow ?: return false
        val bounds = Rect().also(root::getBoundsInScreen)
        find("Read Form 337")?.let { title -> scrollX = Rect().also(title::getBoundsInScreen).left.toFloat().plus(8) }
        val x = scrollX ?: bounds.exactCenterX()
        val startY = bounds.top + bounds.height() * if (forward) .8f else .3f
        val endY = bounds.top + bounds.height() * if (forward) .3f else .8f
        val down = SystemClock.uptimeMillis()
        fun touch(action: Int, y: Float) { MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, x, y, 0).also { it.source = InputDevice.SOURCE_TOUCHSCREEN; instrumentation.uiAutomation.injectInputEvent(it, true); it.recycle() } }
        touch(MotionEvent.ACTION_DOWN, startY)
        for (i in 1..10) { SystemClock.sleep(18); touch(MotionEvent.ACTION_MOVE, startY + (endY - startY) * i / 10) }
        touch(MotionEvent.ACTION_UP, endY)
        return true
    }

    private fun await(text: String, editable: Boolean = false): AccessibilityNodeInfo {
        val end = SystemClock.uptimeMillis() + 10000
        while (SystemClock.uptimeMillis() < end) {
            find(text, editable)?.let { return it }
            SystemClock.sleep(100)
        }
        error("Did not find $text")
    }

    private fun reach(text: String): AccessibilityNodeInfo {
        repeat(16) { find(text)?.let { return it }; scroll(true); SystemClock.sleep(160) }
        repeat(16) { find(text)?.let { return it }; scroll(false); SystemClock.sleep(160) }
        return await(text)
    }

    private fun click(text: String) {
        var node: AccessibilityNodeInfo? = reach(text)
        while (node != null) {
            if (node.isClickable && node.performAction(AccessibilityNodeInfo.ACTION_CLICK)) { SystemClock.sleep(250); return }
            node = node.parent
        }
        error("$text is not clickable")
    }

    private fun capture(name: String) {
        SystemClock.sleep(300)
        val context = instrumentation.targetContext
        val kind = if (context.resources.configuration.smallestScreenWidthDp >= 600) "tablet" else "phone"
        val file = File(context.getExternalFilesDir("qa"), "form337-$kind-$name.png")
        file.parentFile?.mkdirs()
        instrumentation.uiAutomation.takeScreenshot().also { bitmap -> file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }; bitmap.recycle() }
    }

    @Test fun groupedFormCanBeReviewedAndSourceOpenedAcrossOrientations() {
        open().use { scenario ->
            scenario.onActivity { it.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT }
            click("Read or review Form 337")
            await("Read Form 337").let { title -> scrollX = Rect().also(title::getBoundsInScreen).left.toFloat().plus(8) }
            for ((orientation, name) in listOf(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT to "portrait", ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE to "landscape", ActivityInfo.SCREEN_ORIENTATION_REVERSE_LANDSCAPE to "landscape-reverse")) {
                scenario.onActivity { it.requestedOrientation = orientation }
                SystemClock.sleep(600)
                reach("Review finding")
                capture(name)
            }
            scenario.onActivity { it.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT }
            SystemClock.sleep(600)
            click("Review finding")
            await("Review historical finding")
            val title = await("Vacuum pump installation", editable = true)
            assertTrue(title.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, "Reviewed vacuum pump installation") }))
            scenario.onActivity { it.getSystemService(android.view.inputmethod.InputMethodManager::class.java).hideSoftInputFromWindow(it.window.decorView.windowToken, 0) }
            capture("review")
            click("Open source · page 2")
            await("Source · page 2")
            await("2 / 2")
            capture("source-page2")
            instrumentation.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
            await("Read Form 337")
            assertNotNull("Source Back must retain the review draft", reach("Reviewed vacuum pump installation"))
            scenario.onActivity { it.getSystemService(android.view.inputmethod.InputMethodManager::class.java).hideSoftInputFromWindow(it.window.decorView.windowToken, 0) }
            capture("after-source-back")
            reach("Accept historical finding")
            click("Accept historical finding")
            reach("Accepted history  1")
            assertNull(find("Review finding"))
            capture("accepted")
        }
    }

    @Test fun viewerSeesEvidenceWithoutEditingActions() {
        open(viewer = true).use {
            click("Read or review Form 337")
            await("Read Form 337")
            reach("Open source · page 2")
            assertNull(find("Review finding"))
            assertNull(find("Read again"))
        }
    }
}
