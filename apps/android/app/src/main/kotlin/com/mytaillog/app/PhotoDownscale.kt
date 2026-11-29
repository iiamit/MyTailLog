package com.mytaillog.app

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.net.Uri
import androidx.exifinterface.media.ExifInterface
import com.mytaillog.core.domain.PhotoLimits
import java.io.ByteArrayOutputStream
import java.io.InputStream
import kotlin.math.max

/**
 * The one place a photo is made ready to upload (owner decision 2026-11-29 #5): page scans, squawk photos, and photos
 * added as documents or to the document inbox. Decoded no larger than needed, turned upright by its EXIF orientation,
 * scaled inside [PhotoLimits] (long edge 4096, under 40 MP), and re-encoded as JPEG. Bitmap.compress writes no EXIF,
 * so GPS and every other tag are dropped. The quality steps down, then the size halves, until the file is under
 * [PhotoLimits.maxBytes].
 */
object PhotoDownscale {
    /** Picked files the phone re-encodes; PDFs and anything else go as they are. */
    private val PHOTO_TYPES = setOf("image/jpeg", "image/jpg", "image/png", "image/webp", "image/heic", "image/heif")

    fun isPhoto(mime: String?): Boolean = mime?.lowercase() in PHOTO_TYPES

    /** A photo from [open] (called up to three times: bounds, EXIF, pixels), upright and ready to send, or null. */
    fun prepare(open: () -> InputStream?, longEdge: Int = PhotoLimits.LONG_EDGE): ByteArray? =
        decode(open, longEdge)?.let { b -> try { encode(b, longEdge) } finally { b.recycle() } }

    fun prepare(bytes: ByteArray, longEdge: Int = PhotoLimits.LONG_EDGE): ByteArray? = prepare({ bytes.inputStream() }, longEdge)

    /**
     * Decodes with the largest power-of-two sample that still leaves the long side at least three quarters of
     * [longEdge] (a 50 MP photo decodes at about 12 MP, not 200 MB of pixels), then applies the EXIF orientation.
     */
    fun decode(open: () -> InputStream?, longEdge: Int = PhotoLimits.LONG_EDGE): Bitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        // A bounds-only decode always returns null; the sizes land in [bounds].
        (open() ?: return null).use { BitmapFactory.decodeStream(it, null, bounds) }
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        val sample = sampleFor(bounds.outWidth, bounds.outHeight, longEdge)
        val raw = open()?.use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample }) } ?: return null
        val exif = runCatching { open()?.use { ExifInterface(it) } }.getOrNull()
        return upright(raw, exif?.rotationDegrees ?: 0, exif?.isFlipped == true)
    }

    /** [b] scaled inside the limits and encoded, under [PhotoLimits.maxBytes]. */
    fun encode(b: Bitmap, longEdge: Int = PhotoLimits.LONG_EDGE): ByteArray {
        var edge = minOf(longEdge, PhotoLimits.LONG_EDGE)
        while (true) {
            val size = PhotoLimits.fit(b.width, b.height, edge)
            val scaled = if (size.width == b.width && size.height == b.height) b else Bitmap.createScaledBitmap(b, size.width, size.height, true)
            try {
                var step = 0
                while (true) {
                    val q = PhotoLimits.qualityAt(step++)
                    if (q == 0) break
                    val out = jpeg(scaled, q)
                    if (out.size <= PhotoLimits.maxBytes) return out
                }
            } finally {
                if (scaled !== b) scaled.recycle()
            }
            // Even the lowest quality is too big (a very noisy photo): halve the size and start again.
            edge = max(256, max(size.width, size.height) / 2)
        }
    }

    /** Rotated (and mirrored) as the camera recorded it. */
    fun upright(b: Bitmap, degrees: Int, flipped: Boolean): Bitmap {
        if (degrees % 360 == 0 && !flipped) return b
        val m = Matrix().apply { setRotate(degrees.toFloat()); if (flipped) postScale(-1f, 1f) }
        return Bitmap.createBitmap(b, 0, 0, b.width, b.height, m, true).also { if (it !== b) b.recycle() }
    }

    /** "IMG_2041.HEIC" becomes "IMG_2041.jpg": the re-encoded file is a JPEG. */
    fun jpegName(name: String): String = name.substringBeforeLast('.', name).ifBlank { "photo" } + ".jpg"

    private fun jpeg(b: Bitmap, quality: Int) = ByteArrayOutputStream().also { b.compress(Bitmap.CompressFormat.JPEG, quality, it) }.toByteArray()

    /** The power-of-two decode sample for a photo of this size. */
    internal fun sampleFor(width: Int, height: Int, longEdge: Int = PhotoLimits.LONG_EDGE): Int {
        var sample = 1
        while (max(width, height) / (sample * 2) >= longEdge * 3 / 4) sample *= 2
        return sample
    }
}

/**
 * A picked file made ready for a document or inbox upload: a photo is read from its URI at any size and re-encoded by
 * [PhotoDownscale]; anything else is read as it is (the 25 MB document limit applies).
 */
fun readPickedForUpload(context: Context, uri: Uri): Picked? {
    val cr = context.contentResolver
    val mime = cr.getType(uri)
    if (!PhotoDownscale.isPhoto(mime)) return readPicked(context, uri)
    val name = cr.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null }
        ?: uri.lastPathSegment ?: "photo"
    val bytes = PhotoDownscale.prepare({ cr.openInputStream(uri) }) ?: return readPicked(context, uri)
    return Picked(PhotoDownscale.jpegName(name), "image/jpeg", bytes)
}
