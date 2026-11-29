package com.mytaillog.core.domain

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class PhotoLimitsTest {
    @Test
    fun aFortyEightMegapixelPhotoFitsTheLongEdge() {
        val s = PhotoLimits.fit(8000, 6000)
        assertEquals(PhotoSize(4096, 3072), s)
        assertTrue(s.pixels <= PhotoLimits.MAX_PIXELS)
        assertFalse(PhotoLimits.fits(8000, 6000), "48 MP is over the long edge, so it must be scaled")
        assertTrue(PhotoLimits.fits(s.width, s.height))
    }

    @Test
    fun aFiftyMegapixelPortraitKeepsItsShape() {
        val s = PhotoLimits.fit(6124, 8165)
        assertEquals(4096, s.height)
        assertEquals(3072, s.width)
        assertTrue(PhotoLimits.fits(s.width, s.height))
    }

    @Test
    fun aPanoramaIsCappedByTheEdge() {
        val s = PhotoLimits.fit(30000, 2000)
        assertEquals(4096, s.width)
        assertEquals(273, s.height)
    }

    @Test
    fun aLargerEdgeIsStillHeldUnderFortyMegapixels() {
        // Only a caller asking for a bigger edge than ours could reach the pixel cap; it still holds.
        val s = PhotoLimits.fit(9000, 9000, longEdge = 9000)
        assertTrue(s.pixels <= PhotoLimits.MAX_PIXELS, "${s.pixels}")
        assertTrue(s.width <= 6325)
    }

    @Test
    fun smallPhotosAreNeverScaledUp() {
        assertEquals(PhotoSize(2000, 1500), PhotoLimits.fit(2000, 1500))
        assertEquals(1.0, PhotoLimits.scaleFor(4096, 3072))
        assertEquals(1.0, PhotoLimits.scaleFor(0, 10))
    }

    @Test
    fun theQualityLadderStepsDownThenEnds() {
        assertEquals(85, PhotoLimits.qualityAt(0))
        assertTrue(PhotoLimits.qualityAt(1) < PhotoLimits.qualityAt(0))
        assertEquals(0, PhotoLimits.qualityAt(5))
        assertTrue(PhotoLimits.maxBytes < 12L * 1024 * 1024, "under the server's page limit")
    }
}
