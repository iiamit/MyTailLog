package com.mytaillog.app

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.DpRect
import androidx.compose.ui.unit.dp
import com.mytaillog.design.AdaptiveRow
import com.mytaillog.design.MarkKind
import com.mytaillog.design.MyTailLogTheme
import com.mytaillog.design.StatusMark
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * NAT-15 (05 §19): at 150% font scale and up, a row's right column (the value and status word) moves under the title
 * instead of squeezing it; at 100% it stays on the right. Small right-hand controls (a chevron) stay put at any size.
 * Checked at 100%, 130% and 200%, the sizes 05 §19 names for Android.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(qualifiers = "w390dp-h844dp-port")
class FontScaleRowsTest {
    @get:Rule val compose = createComposeRule()

    private fun at(fontScale: Float, content: @Composable () -> Unit) = compose.setContent {
        val density = LocalDensity.current
        CompositionLocalProvider(LocalDensity provides Density(density.density, fontScale)) {
            MyTailLogTheme(dark = false) { Box(Modifier.width(360.dp)) { content() } }
        }
    }

    private fun bounds(tag: String): DpRect = compose.onNodeWithTag(tag, useUnmergedTree = true).getUnclippedBoundsInRoot()

    @Composable
    private fun dueLikeRow() = AdaptiveRow(leading = { Text("Pitot-static check", Modifier.testTag("title")) }) { stacked ->
        Box(Modifier.testTag("side")) { Text(if (stacked) "12 days  Due soon" else "12 days Due soon") }
    }

    private fun sideIsUnderTheTitle(): Boolean {
        val title = bounds("title")
        val side = bounds("side")
        return side.top >= title.bottom - 0.5.dp && side.left <= title.left + 0.5.dp
    }

    private fun sideIsBesideTheTitle(): Boolean {
        val title = bounds("title")
        val side = bounds("side")
        return side.top < title.bottom && side.left >= title.right - 0.5.dp
    }

    @Test
    fun atDefaultTextTheValueStaysOnTheRight() {
        at(1f) { dueLikeRow() }
        assertTrue("the value moved under the title at 100%", sideIsBesideTheTitle())
    }

    @Test
    fun at130PercentTheValueStaysOnTheRight() {
        at(1.3f) { dueLikeRow() }
        assertTrue("the value moved under the title at 130%", sideIsBesideTheTitle())
    }

    @Test
    fun at200PercentTheValueMovesUnderTheTitle() {
        at(2f) { dueLikeRow() }
        assertTrue("the value still squeezes the title at 200%", sideIsUnderTheTitle())
    }

    @Test
    fun aChevronStaysOnTheRightAt200Percent() {
        at(2f) {
            AdaptiveRow(leading = { Text("Hours and readings", Modifier.testTag("title")) }) {
                Box(Modifier.size(20.dp).testTag("side"))
            }
        }
        assertTrue("a small control left the right edge", sideIsBesideTheTitle())
    }

    @Test
    fun recRowStacksItsStatusAt200Percent() {
        at(2f) {
            Column { RecRow("Nav light out", listOf("Reported Nov 2"), trailing = { Box(Modifier.testTag("side")) { StatusMark(MarkKind.DueSoon, "Due soon", compact = true) } }) }
        }
        val title = compose.onNodeWithText("Nav light out", useUnmergedTree = true).getUnclippedBoundsInRoot()
        val lines = compose.onNodeWithText("Reported Nov 2", useUnmergedTree = true).getUnclippedBoundsInRoot()
        val side = bounds("side")
        assertTrue("the status is beside the title at 200%", side.top >= lines.bottom - 0.5.dp)
        assertTrue("the status isn't start-aligned at 200%", side.left <= title.left + 0.5.dp)
    }

    @Test
    fun recRowKeepsItsStatusOnTheRightAt100Percent() {
        at(1f) {
            Column { RecRow("Nav light out", listOf("Reported Nov 2"), trailing = { Box(Modifier.testTag("side")) { StatusMark(MarkKind.DueSoon, "Due soon", compact = true) } }) }
        }
        val title = compose.onNodeWithText("Nav light out", useUnmergedTree = true).getUnclippedBoundsInRoot()
        val side = bounds("side")
        assertTrue("the status moved under the title at 100%", side.left >= title.right - 0.5.dp && side.top < title.bottom)
    }

    private val snap = sampleSnapshot().body
    private val slipped = snap.items.first { overdueText(it) != null }
    private val dueSoon = snap.items.first { it.status == "due_soon" }

    /** The real Status DueRow, for an overdue slip ([row] 0) and a due-soon item ([row] 1). */
    private fun dueRows(fontScale: Float) = at(fontScale) {
        Column {
            DueRow(slipped, snap.today, onClick = {})
            DueRow(dueSoon, snap.today, onClick = {})
        }
    }

    private fun dueBounds(tag: String, row: Int): DpRect =
        compose.onAllNodesWithTag(tag, useUnmergedTree = true)[row].getUnclippedBoundsInRoot()

    @Test
    fun theStatusDueRowPutsItsStatusUnderTheLabelAt200Percent() {
        dueRows(2f)
        for (row in 0..1) {
            val label = dueBounds(DUE_ROW_LABEL, row)
            val status = dueBounds(DUE_ROW_STATUS, row)
            assertTrue("row $row: the status is beside the label at 200%", status.top >= label.bottom - 0.5.dp)
            assertTrue("row $row: the status isn't start-aligned at 200%", status.left <= label.left + 0.5.dp)
        }
    }

    @Test
    fun theStatusDueRowKeepsItsStatusOnTheRightAt100Percent() {
        dueRows(1f)
        for (row in 0..1) {
            val label = dueBounds(DUE_ROW_LABEL, row)
            val status = dueBounds(DUE_ROW_STATUS, row)
            assertTrue("row $row: the status moved under the label at 100%", status.left >= label.right - 0.5.dp && status.top < label.bottom)
        }
    }
}
