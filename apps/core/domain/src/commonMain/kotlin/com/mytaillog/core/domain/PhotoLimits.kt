package com.mytaillog.core.domain

import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * What a photo must be before it leaves the phone (owner decision 2026-11-29 #5). The server refuses images over
 * 40 megapixels (apps/web/src/lib/images/sniff.ts MAX_INPUT_PIXELS) and page files over 12 MB
 * (apps/web/src/lib/writes/pages.ts MAX_PAGE_BYTES). Both apps scale every photo they upload (page scans, squawk
 * photos, document and inbox photos) so its long edge is at most [LONG_EDGE], encode it as JPEG at [QUALITY] with no
 * metadata (so no GPS survives), and step the quality down while the file is over [maxBytes].
 */
object PhotoLimits {
    /** The server's decode cap. */
    const val MAX_PIXELS: Long = 40_000_000

    /** The long edge a photo is scaled to at most; 4096 x 3072 is 12.6 MP, well inside the cap. */
    const val LONG_EDGE: Int = 4096

    /** JPEG quality, 0-100, for the first encode. */
    const val QUALITY: Int = 85

    /** Bytes a photo may be after encoding: under the server's 12 MB page limit, with room for the multipart body. */
    val maxBytes: Long = 10L * 1024 * 1024

    private val ladder = listOf(QUALITY, 75, 65, 55, 45)

    /**
     * The scale (at most 1) that fits a [width] x [height] photo inside [longEdge] and under [MAX_PIXELS]. Rounding
     * down by a pixel is allowed for; the result never scales up.
     */
    fun scaleFor(width: Int, height: Int, longEdge: Int = LONG_EDGE): Double {
        if (width <= 0 || height <= 0) return 1.0
        val byEdge = longEdge.toDouble() / max(width, height)
        val byPixels = sqrt(MAX_PIXELS.toDouble() / (width.toLong() * height))
        return minOf(1.0, byEdge, byPixels)
    }

    /** The pixel size after [scaleFor]: each side at least 1, never above the cap. */
    fun fit(width: Int, height: Int, longEdge: Int = LONG_EDGE): PhotoSize {
        val s = scaleFor(width, height, longEdge)
        if (s >= 1.0) return PhotoSize(width, height)
        var w = maxOf(1, (width * s).roundToInt())
        var h = maxOf(1, (height * s).roundToInt())
        // Rounding may land a pixel over: the long side is held to the edge, the area to the cap.
        if (width >= height) w = minOf(w, longEdge) else h = minOf(h, longEdge)
        while (w.toLong() * h > MAX_PIXELS) if (w >= h) w-- else h--
        return PhotoSize(w, h)
    }

    /** True when a photo of this size may be sent as it is (no side over the edge, under the pixel cap). */
    fun fits(width: Int, height: Int, longEdge: Int = LONG_EDGE): Boolean =
        width > 0 && height > 0 && max(width, height) <= longEdge && width.toLong() * height <= MAX_PIXELS

    /** The JPEG quality for the [step]th encode (0 first), or 0 when there is no lower step: then halve the size. */
    fun qualityAt(step: Int): Int = ladder.getOrNull(step) ?: 0
}

data class PhotoSize(val width: Int, val height: Int) {
    val pixels: Long get() = width.toLong() * height
}
