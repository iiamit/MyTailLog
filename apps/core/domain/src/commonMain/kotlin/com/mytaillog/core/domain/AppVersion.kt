package com.mytaillog.core.domain

/**
 * The minAppVersion gate (05 §6.8): the pull response names the oldest build that may keep syncing. Versions are
 * dotted numbers ("2.0.1"); a suffix after a number ("2.1.0-beta", "2.0.0 (106)") is ignored, and missing parts count
 * as zero ("2.1" == "2.1.0").
 */
object AppVersion {
    /** Negative when [a] is older than [b], zero when equal, positive when newer. */
    fun compare(a: String, b: String): Int {
        val x = parts(a)
        val y = parts(b)
        for (i in 0 until maxOf(x.size, y.size)) {
            val d = (x.getOrElse(i) { 0 }).compareTo(y.getOrElse(i) { 0 })
            if (d != 0) return d
        }
        return 0
    }

    /**
     * True when this build ([app]) is older than [minimum] and must stop syncing. A blank or unreadable minimum never
     * blocks (a server misconfiguration must not lock every phone out), and neither does an unknown app version.
     */
    fun isBelow(app: String?, minimum: String?): Boolean {
        if (app.isNullOrBlank() || minimum.isNullOrBlank() || parts(minimum).isEmpty()) return false
        return compare(app, minimum) < 0
    }

    private fun parts(v: String): List<Int> =
        v.trim().split('.').map { p -> p.takeWhile(Char::isDigit) }.takeWhile { it.isNotEmpty() }.map { it.toIntOrNull() ?: Int.MAX_VALUE }
}
