package com.mytaillog.core.domain.map

// Time zoom on the phone's vertical route map (05 §21: pinch vertically, double-tap one step at the tap, re-run layout
// debounced 100 ms so labels stay at their size). The phone layout from layoutMap is the whole life at zoom 1; a zoom
// stretches its time axis (y) by a factor and keeps every mark's size, label size and the scale break where they
// are in time. Stretching only adds space between marks, so no label placed at zoom 1 can collide at a larger zoom.
// Both phones draw the zoomed layout, hit-test it and build their accessibility nodes from it.

object MapZoom {
    /** The whole life, as layoutMap lays it out. */
    const val MIN = 1.0
    /** The closest zoom: deep history at 8 units a year becomes 64, so about two years fill a phone screen. */
    const val MAX = 8.0
    /** One double-tap step. */
    const val STEP = 2.0
    /** How long a pinch must rest before the layout is re-run at the new zoom (05 §21). */
    const val RELAYOUT_DEBOUNCE_MS = 100L

    fun clamp(zoom: Double): Double = if (zoom.isNaN()) MIN else zoom.coerceIn(MIN, MAX)

    /** Double-tap: one step closer, and from the closest zoom back to the whole life. */
    fun step(zoom: Double): Double = if (zoom >= MAX - 1e-9) MIN else clamp(zoom * STEP)

    /**
     * [layout] (size "phone") with its time axis stretched by [zoom]. Positions in time move; radii, capsule heights,
     * stroke-related sizes and the label offsets from their marks don't. Any other size comes back unchanged.
     */
    fun zoomed(layout: Layout, zoom: Double): Layout {
        val z = clamp(zoom)
        if (layout.size != "phone" || z == MIN) return layout
        fun y(v: Double) = v * z
        // A mark with a fixed height (a capsule, a visit pill) keeps it; its centre moves in time.
        fun top(yTop: Double, h: Double) = (yTop + h / 2) * z - h / 2
        val labelLift = 0.35 * layout.fontSize
        return layout.copy(
            height = layout.height * z,
            segments = layout.segments.map { it.copy(y1 = y(it.y1), y2 = y(it.y2)) },
            stops = layout.stops.map { it.copy(y = y(it.y)) },
            interchanges = layout.interchanges.map { c ->
                val dy = top(c.y, c.h) - c.y
                c.copy(y = c.y + dy, dots = c.dots.map { it.copy(y = it.y + dy) })
            },
            rings = layout.rings.map { it.copy(y = y(it.y)) },
            visits = layout.visits.map { it.copy(y = top(it.y, it.h)) },
            eras = layout.eras.map { it.copy(y = y(it.y), h = it.h * z) },
            squawks = layout.squawks.map { it.copy(y = y(it.y)) },
            today = layout.today?.let { it.copy(y1 = y(it.y1), y2 = y(it.y2)) },
            scaleBreak = layout.scaleBreak?.let { it.copy(y1 = y(it.y1), y2 = y(it.y2)) },
            window = layout.window?.let { it.copy(y = y(it.y), h = it.h * z) },
            // Year ticks sit 4 units under their date; labels 0.35 em under the mark they name (layoutMap).
            ticks = layout.ticks.map { it.copy(y = (it.y - 4) * z + 4) },
            labels = layout.labels.map { it.copy(y = (it.y - labelLift) * z + labelLift) },
        )
    }

    /**
     * The scroll offset that keeps the point [focus] (px from the map's top) under the finger when the zoom goes from
     * [from] to [to]: the point moves to focus × to / from, so the list scrolls by the difference.
     */
    fun scrollBy(focus: Float, from: Double, to: Double): Float = (focus * (to / from - 1)).toFloat()
}
