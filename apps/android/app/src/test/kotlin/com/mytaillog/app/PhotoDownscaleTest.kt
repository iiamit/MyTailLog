package com.mytaillog.app

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import androidx.exifinterface.media.ExifInterface
import com.mytaillog.core.domain.PhotoLimits
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.GraphicsMode
import java.io.File

/** Owner decision #5: every photo leaves the phone under the server's 40 MP and byte caps, upright, with no GPS. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PhotoDownscaleTest {
    @get:Rule val tmp = TemporaryFolder()

    /** A synthetic camera JPEG of [w] x [h] (RGB_565 keeps the test's memory near 100 MB at 50 MP). */
    private fun cameraJpeg(w: Int, h: Int, exif: (ExifInterface) -> Unit = {}): File {
        val b = Bitmap.createBitmap(w, h, Bitmap.Config.RGB_565)
        b.eraseColor(Color.rgb(200, 190, 170))
        val f = tmp.newFile("camera.jpg")
        f.outputStream().use { b.compress(Bitmap.CompressFormat.JPEG, 60, it) }
        b.recycle()
        ExifInterface(f.path).apply { exif(this); saveAttributes() }
        return f
    }

    private fun size(bytes: ByteArray) = BitmapFactory.Options().apply { inJustDecodeBounds = true }.also {
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, it)
    }

    @Test
    fun aFortyEightMegapixelPhotoComesOutUnderTheCaps() {
        val f = cameraJpeg(8000, 6000)
        val out = PhotoDownscale.prepare({ f.inputStream() })!!
        val o = size(out)
        assertTrue("long edge ${o.outWidth}", maxOf(o.outWidth, o.outHeight) <= PhotoLimits.LONG_EDGE)
        assertTrue(o.outWidth.toLong() * o.outHeight <= PhotoLimits.MAX_PIXELS)
        assertTrue(out.size <= PhotoLimits.maxBytes)
        assertEquals("image/jpeg", o.outMimeType)
        assertTrue("kept most of the detail: ${o.outWidth}", o.outWidth >= 3000)
    }

    @Test
    fun aFiftyMegapixelPortraitTakenSidewaysIsTurnedUpright() {
        // Stored landscape (8165 x 6124) with "rotate 90": the photo is portrait.
        val f = cameraJpeg(8165, 6124) { it.setAttribute(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_ROTATE_90.toString()) }
        val out = PhotoDownscale.prepare({ f.inputStream() })!!
        val o = size(out)
        assertTrue("portrait after rotation: ${o.outWidth} x ${o.outHeight}", o.outHeight > o.outWidth)
        assertTrue(maxOf(o.outWidth, o.outHeight) <= PhotoLimits.LONG_EDGE)
        assertTrue(o.outWidth.toLong() * o.outHeight <= PhotoLimits.MAX_PIXELS)
        // Upright pixels need no orientation tag: the output has none (or "normal").
        val tag = ExifInterface(out.inputStream()).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
        assertTrue(tag == ExifInterface.ORIENTATION_NORMAL || tag == ExifInterface.ORIENTATION_UNDEFINED)
    }

    @Test
    fun locationIsNeverSent() {
        val f = cameraJpeg(1200, 900) { it.setLatLong(39.7392, -104.9903); it.setAttribute(ExifInterface.TAG_MAKE, "Phone") }
        assertTrue("the fixture carries GPS", ExifInterface(f.path).latLong != null)
        val out = PhotoDownscale.prepare({ f.inputStream() })!!
        val exif = ExifInterface(out.inputStream())
        assertNull(exif.latLong)
        assertNull(exif.getAttribute(ExifInterface.TAG_GPS_LATITUDE))
        assertNull(exif.getAttribute(ExifInterface.TAG_MAKE))
        // A small photo is not scaled up.
        assertEquals(1200, size(out).outWidth)
    }

    @Test
    fun pagesAndSquawkPhotosUseTheSameRules() {
        val b = Bitmap.createBitmap(6000, 4000, Bitmap.Config.RGB_565).apply { eraseColor(Color.WHITE) }
        val squawk = size(PageImages.photo(b))
        assertEquals(2048, maxOf(squawk.outWidth, squawk.outHeight))
        val page = PageImages.prepare(b)
        assertTrue(page.jpeg.size <= PhotoLimits.maxBytes)
        assertEquals(PageImages.PAGE_EDGE, maxOf(size(page.jpeg).outWidth, size(page.jpeg).outHeight))
    }

    @Test
    fun theDecodeSampleKeepsEnoughPixels() {
        assertEquals(2, PhotoDownscale.sampleFor(8165, 6124))
        assertEquals(1, PhotoDownscale.sampleFor(4000, 3000))
        assertEquals(4, PhotoDownscale.sampleFor(16000, 12000))
    }

    @Test
    fun onlyPhotosAreReencoded() {
        assertTrue(PhotoDownscale.isPhoto("image/HEIC"))
        assertTrue(PhotoDownscale.isPhoto("image/jpeg"))
        assertTrue(!PhotoDownscale.isPhoto("application/pdf"))
        assertTrue(!PhotoDownscale.isPhoto(null))
        assertEquals("IMG_2041.jpg", PhotoDownscale.jpegName("IMG_2041.HEIC"))
        assertEquals("scan.jpg", PhotoDownscale.jpegName("scan"))
    }

}
