package com.mytaillog.app

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.doubleClick
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.pinch
import androidx.compose.ui.unit.Dp
import com.mytaillog.core.api.AircraftAccess
import com.mytaillog.core.api.AircraftRole
import com.mytaillog.core.api.AircraftSummary
import com.mytaillog.core.domain.PushResult
import com.mytaillog.core.domain.map.MapZoom
import com.mytaillog.design.MyTailLogTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** NAT-19 (05 §21): the phone map zooms in time by double-tap and pinch, and re-lays itself out after the pinch rests. */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w411dp-h891dp")
class MapZoomScreenTest {
    @get:Rule val compose = createComposeRule()

    private fun open() {
        val vm = BooksViewModel(
            load = { sampleBooks() },
            push = { ms -> ms.map { PushResult(it.id, PushResult.Status.Ok) } },
            loadEvidence = { _, _ -> error("not used") },
            loadImage = { _, _ -> error("offline") },
        ).apply { show(AircraftAccess(AircraftSummary("b6f4", "N734DM", "me"), AircraftRole.Owner)) }
        compose.setContent { MyTailLogTheme(dark = false) { PhoneShell(books = vm) } }
        compose.onNodeWithText("Logbooks").performClick()
        compose.waitForIdle()
    }

    private fun map(): SemanticsNodeInteraction = compose.onNode(hasContentDescription("Route map of the logbooks", substring = true))
    private fun height(): Dp = map().getUnclippedBoundsInRoot().let { it.bottom - it.top }
    private fun actions(): List<String> = map().fetchSemanticsNode().config.getOrNull(SemanticsActions.CustomActions).orEmpty().map { it.label }

    @Test
    fun doubleTapZoomsOneStepAndBackToTheWholeLife() {
        open()
        val whole = height()
        assertEquals(listOf("Zoom in"), actions())
        map().performTouchInput { doubleClick(Offset(centerX, 40f)) }
        compose.waitForIdle()
        assertEquals(whole.value * MapZoom.STEP.toFloat(), height().value, 1f)
        assertEquals(listOf("Zoom in", "Zoom out"), actions())
        // Two more steps reach the closest zoom; one more goes back to the whole life.
        repeat(2) { map().performTouchInput { doubleClick(Offset(centerX, 40f)) }; compose.waitForIdle() }
        assertEquals(whole.value * MapZoom.MAX.toFloat(), height().value, 1f)
        assertEquals(listOf("Zoom out"), actions())
        map().performTouchInput { doubleClick(Offset(centerX, 40f)) }
        compose.waitForIdle()
        assertEquals(whole.value, height().value, 1f)
    }

    @Test
    fun aPinchRelaysTheMapOutOnceTheFingersRest() {
        open()
        val whole = height()
        compose.mainClock.autoAdvance = false
        map().performTouchInput {
            pinch(Offset(centerX, 200f), Offset(centerX, 100f), Offset(centerX, 260f), Offset(centerX, 360f), durationMillis = 200)
        }
        compose.mainClock.advanceTimeBy(MapZoom.RELAYOUT_DEBOUNCE_MS / 2)
        assertEquals("the layout re-ran before the pinch rested", whole.value, height().value, 1f)
        compose.mainClock.advanceTimeBy(MapZoom.RELAYOUT_DEBOUNCE_MS * 3)
        compose.mainClock.autoAdvance = true
        compose.waitForIdle()
        assertTrue("the pinch didn't zoom the map: ${height()} vs $whole", height().value > whole.value * 2.5f)
        assertTrue(height().value <= whole.value * MapZoom.MAX.toFloat() + 1f)
    }

    @Test
    fun talkBackCanZoomTheMap() {
        open()
        val whole = height()
        val zoomIn = map().fetchSemanticsNode().config.getOrNull(SemanticsActions.CustomActions)!!.single { it.label == "Zoom in" }
        compose.runOnIdle { zoomIn.action() }
        compose.waitForIdle()
        assertEquals(whole.value * MapZoom.STEP.toFloat(), height().value, 1f)
    }
}
