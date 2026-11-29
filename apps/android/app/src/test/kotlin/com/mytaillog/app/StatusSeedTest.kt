package com.mytaillog.app

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.hasScrollToNodeAction
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import com.mytaillog.core.api.AircraftAccess
import com.mytaillog.core.api.AircraftRole
import com.mytaillog.core.api.AircraftSummary
import com.mytaillog.design.MyTailLogTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** NAT-14: an empty Status carries the one action that fills it (12 §9), the same seeding Maintenance and the web use. */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w411dp-h891dp")
class StatusSeedTest {
    @get:Rule val compose = createComposeRule()

    private val own = AircraftAccess(AircraftSummary("a1", "N1234X", "me"), AircraftRole.Owner)
    private fun empty() = sampleSnapshot().let { s -> s.copy(body = s.body.copy(aircraftId = "a1", items = emptyList(), situation = "attention")) }

    @Test
    fun theEmptyStatusButtonSeedsTheItems() {
        var seeded = 0
        val host = StatusHost(StatusUi(listOf(own), "a1", empty(), loading = false), refresh = {}, select = {}, seedStandard = { seeded++ })
        compose.setContent { MyTailLogTheme(dark = false) { StatusPhone(host, onSeeAll = {}, onReview = {}) } }
        compose.onNodeWithText("Nothing is tracked yet. Set up the standard inspections to see what's due.").assertExists()
        compose.onNode(hasScrollToNodeAction()).performScrollToNode(hasText("Add the standard inspections"))
        compose.onNodeWithText("Add the standard inspections").performClick()
        compose.runOnIdle { assertEquals(1, seeded) }
        // It says it is working and can't be pressed twice.
        compose.onNodeWithText("Adding the standard inspections").performClick()
        compose.runOnIdle { assertEquals(1, seeded) }
    }

    @Test
    fun aViewerGetsNoSeedButton() {
        val host = StatusHost(StatusUi(listOf(own.copy(role = AircraftRole.Viewer)), "a1", empty(), loading = false), refresh = {}, select = {})
        compose.setContent { MyTailLogTheme(dark = false) { StatusPhone(host, onSeeAll = {}, onReview = {}) } }
        compose.onNodeWithText("Nothing is tracked yet. Set up the standard inspections to see what's due.").assertExists()
        compose.onNodeWithText("Add the standard inspections").assertDoesNotExist()
    }

    @Test
    fun theButtonComesBackWhenTheQueuedChangeLeavesTheOutbox() {
        var waiting by mutableStateOf(false)
        compose.setContent {
            val host = StatusHost(StatusUi(listOf(own), "a1", empty(), loading = false), refresh = {}, select = {}, seedStandard = { waiting = true }, seedWaiting = waiting)
            MyTailLogTheme(dark = false) { StatusPhone(host, onSeeAll = {}, onReview = {}) }
        }
        compose.onNode(hasScrollToNodeAction()).performScrollToNode(hasText("Add the standard inspections"))
        compose.onNodeWithText("Add the standard inspections").performClick()
        compose.onNodeWithText("Adding the standard inspections").assertExists()
        // Refused or dropped: it is no longer waiting, and Status is still empty, so the owner can try again.
        compose.runOnIdle { waiting = false }
        compose.onNodeWithText("Add the standard inspections").assertExists()
    }

    @Test
    fun theShellWiresTheSeedForEditorsOnly() {
        val host = StatusHost(StatusUi(listOf(own), "a1", empty(), loading = false), refresh = {}, select = {})
        // Without a records host (no offline store) there is nothing to queue the change on, so no button.
        compose.setContent { MyTailLogTheme(dark = false) { Shell(status = host) } }
        compose.onNodeWithText("Add the standard inspections").assertDoesNotExist()
    }
}
