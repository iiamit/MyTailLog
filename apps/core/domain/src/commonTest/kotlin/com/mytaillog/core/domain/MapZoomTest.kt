package com.mytaillog.core.domain

import com.mytaillog.core.domain.map.Layout
import com.mytaillog.core.domain.map.LayoutOptions
import com.mytaillog.core.domain.map.MapModel
import com.mytaillog.core.domain.map.MapZoom
import com.mytaillog.core.domain.map.layoutMap
import kotlinx.io.buffered
import kotlinx.io.files.Path
import kotlinx.io.files.SystemFileSystem
import kotlinx.io.readString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.math.abs
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertSame
import kotlin.test.assertTrue

/** NAT-19 (05 §21): the phone map's time zoom stretches time and keeps every mark and label at its size and place. */
class MapZoomTest {
    private val json = Json { ignoreUnknownKeys = true; explicitNulls = true; encodeDefaults = true }

    /** The N734DM model from map-layout.json, laid out as the phone map. */
    private fun phone(size: String = "phone"): Layout {
        val cases = Json.parseToJsonElement(SystemFileSystem.source(Path(FIXTURES_DIR, "map-layout.json")).buffered().use { it.readString() })
            .jsonObject["cases"]!!.jsonArray
        val c = cases.first { it.jsonObject["name"]!!.jsonPrimitive.content == "N734DM: phone map at 375" }.jsonObject
        val model = json.decodeFromJsonElement(MapModel.serializer(), c["input"]!!.jsonObject["model"]!!)
        return layoutMap(model, LayoutOptions(size, renderedWidth = 375.0))
    }

    private fun near(a: Double, b: Double) = abs(a - b) < 1e-6

    @Test
    fun zoomOneAndOtherSizesAreUnchanged() {
        val l = phone()
        assertSame(l, MapZoom.zoomed(l, 1.0))
        val tablet = phone("routemap")
        assertSame(tablet, MapZoom.zoomed(tablet, 4.0))
    }

    @Test
    fun timeStretchesAndMarksKeepTheirSize() {
        val l = phone()
        assertTrue(l.stops.size > 10 && l.labels.isNotEmpty() && l.scaleBreak != null && l.interchanges.isNotEmpty())
        val z = MapZoom.zoomed(l, 4.0)
        assertTrue(near(l.height * 4, z.height))
        assertEquals(l.width, z.width)
        l.stops.zip(z.stops).forEach { (a, b) ->
            assertTrue(near(a.y * 4, b.y), "stop ${a.id} moves in time")
            assertEquals(a.x, b.x); assertEquals(a.r, b.r)
        }
        // Order in time is kept, and marks only move apart.
        val ys = z.stops.map { it.y }
        l.stops.indices.forEach { i -> l.stops.indices.forEach { j -> if (l.stops[i].y < l.stops[j].y) assertTrue(ys[i] < ys[j]) } }
        // The scale break and today stay at their dates.
        assertTrue(near(l.scaleBreak!!.y1 * 4, z.scaleBreak!!.y1))
        assertTrue(near(l.today!!.y1 * 4, z.today!!.y1))
        // A capsule keeps its height; its centre moves with its date, its dots with it.
        l.interchanges.zip(z.interchanges).forEach { (a, b) ->
            assertEquals(a.h, b.h)
            assertTrue(near((a.y + a.h / 2) * 4, b.y + b.h / 2))
            a.dots.zip(b.dots).forEach { (p, q) -> assertTrue(near(q.y - p.y, b.y - a.y)) }
        }
    }

    @Test
    fun labelsStayBesideTheirMarks() {
        val l = phone()
        val z = MapZoom.zoomed(l, 8.0)
        val lift = 0.35 * l.fontSize
        for ((a, b) in l.labels.zip(z.labels)) {
            assertEquals(a.text, b.text)
            assertTrue(near((a.y - lift) * 8 + lift, b.y), "label ${a.text}")
            val stopId = a.forKey.removePrefix("stop:")
            val stop = z.stops.firstOrNull { it.id == stopId }
            if (a.forKey.startsWith("stop:") && stop != null) assertTrue(abs(b.y - stop.y) < l.fontSize, "label ${a.text} beside its stop")
        }
        l.ticks.zip(z.ticks).forEach { (a, b) -> assertTrue(near((a.y - 4) * 8 + 4, b.y)) }
    }

    @Test
    fun doubleTapStepsAndPinchIsBounded() {
        assertEquals(2.0, MapZoom.step(1.0))
        assertEquals(8.0, MapZoom.step(4.0))
        assertEquals(8.0, MapZoom.step(6.0))
        assertEquals(1.0, MapZoom.step(8.0), "from the closest zoom, back to the whole life")
        assertEquals(1.0, MapZoom.clamp(0.3))
        assertEquals(8.0, MapZoom.clamp(40.0))
        assertEquals(1.0, MapZoom.clamp(Double.NaN))
        // Zooming 1 → 2 about a point 300 px down scrolls 300 px so the point stays under the finger.
        assertEquals(300f, MapZoom.scrollBy(300f, 1.0, 2.0))
        assertEquals(-150f, MapZoom.scrollBy(300f, 2.0, 1.0))
    }
}
