package com.mytaillog.design

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp

/** 05 §19: from 150% font scale rows may move their right column under the title (Android supports 85% to 200%). */
const val STACK_FONT_SCALE = 1.5f

/**
 * At large text a right column wider than this share of the row moves under the title. A chevron, a check or a
 * checkbox stays on the right; a value with its status word, which grows with the text, goes under.
 */
const val STACK_TRAILING_SHARE = 0.25f

/** Whether the current font scale is one where rows stack (05 §19 "large sizes": Android ≥ 150%). */
@Composable
fun stacksRows(): Boolean = LocalDensity.current.fontScale >= STACK_FONT_SCALE

/**
 * A row's two columns (02 §5.8 DueRow, RecRow): [leading] takes the width, [trailing] holds the value and status on
 * the right. At large text ([largeText], 05 §19) a right column wider than [STACK_TRAILING_SHARE] of the row is moved
 * under the leading one, start-aligned, so the title is never squeezed into a sliver beside it. [trailing] is told
 * whether the row is at large text, so it can lay its parts out in a line (which reads right under the title, and on
 * the right when it is small) instead of stacked and right-aligned.
 */
@Composable
fun AdaptiveRow(
    leading: @Composable ColumnScope.() -> Unit,
    modifier: Modifier = Modifier,
    spacing: Dp = Tokens.Space.s3,
    largeText: Boolean = stacksRows(),
    verticalAlignment: Alignment.Vertical = Alignment.Top,
    trailing: @Composable (largeText: Boolean) -> Unit,
) {
    Layout(
        contents = listOf({ Column { leading() } }, { trailing(largeText) }),
        modifier = modifier,
    ) { (leadM, sideM), constraints ->
        val width = if (constraints.hasBoundedWidth) constraints.maxWidth else constraints.minWidth
        val loose = Constraints(maxWidth = width)
        val side = sideM.map { it.measure(loose) }
        val sideW = side.maxOfOrNull { it.width } ?: 0
        val gap = spacing.roundToPx()
        if (largeText && sideW > width * STACK_TRAILING_SHARE) {
            val lead = leadM.map { it.measure(loose) }
            val leadH = lead.sumOf { it.height }
            val sideH = side.sumOf { it.height }
            val inner = if (sideH > 0) Tokens.Space.s1.roundToPx() else 0
            val height = (leadH + inner + sideH).coerceIn(constraints.minHeight, constraints.maxHeight)
            layout(width, height) {
                var y = 0
                lead.forEach { it.placeRelative(0, y); y += it.height }
                y += inner
                side.forEach { it.placeRelative(0, y); y += it.height }
            }
        } else {
            val leadW = (width - if (sideW > 0) sideW + gap else 0).coerceAtLeast(0)
            val lead = leadM.map { it.measure(Constraints(minWidth = leadW, maxWidth = leadW)) }
            val leadH = lead.sumOf { it.height }
            val sideH = side.maxOfOrNull { it.height } ?: 0
            val height = maxOf(leadH, sideH).coerceIn(constraints.minHeight, constraints.maxHeight)
            layout(width, height) {
                var y = 0
                lead.forEach { it.placeRelative(0, y); y += it.height }
                side.forEach { p -> p.placeRelative(width - p.width, verticalAlignment.align(p.height, height)) }
            }
        }
    }
}
