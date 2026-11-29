package com.mytaillog.core.domain.hangar

// Add an aircraft and first setup on the phones (06 M-HANGAR-02, M-HANGAR-03): the rules both apps share. The server
// re-checks everything (apps/web/src/lib/writes/aircraft.ts pickEnrollFields, lib/writes/setup.ts validPastDate).

/**
 * The tail number as the owner means it: trimmed, upper-cased, spaces gone, and "N" added to a US mark typed without
 * it ("734dm" → "N734DM"). A foreign mark keeps its form ("c-gabc" → "C-GABC"). Blank stays blank.
 */
fun normalizeTail(input: String): String {
    val t = input.trim().uppercase().filterNot { it.isWhitespace() }
    return if (t.firstOrNull()?.isDigit() == true) "N$t" else t
}

/** A tail worth looking up: 2 to 10 letters, digits or dashes, starting with a letter or digit. */
fun isLookupTail(tail: String): Boolean =
    tail.length in 2..10 && tail.first().isLetterOrDigit() && tail.all { it in 'A'..'Z' || it in '0'..'9' || it == '-' }

/** Days in [month] (1–12) of [year], leap years included. */
fun daysInMonth(year: Int, month: Int): Int = when (month) {
    2 -> if ((year % 4 == 0 && year % 100 != 0) || year % 400 == 0) 29 else 28
    4, 6, 9, 11 -> 30
    else -> 31
}

/**
 * The last annual's date from setup's "Type the date" (M-HANGAR-03): month and year required, the day optional.
 * Without a day the end of the month is used, or today when that month is this one. Null when the date isn't real
 * or is after [today] (ISO yyyy-MM-dd): the server refuses future dates, so the phone never sends one.
 */
fun annualDate(year: Int, month: Int, day: Int?, today: String): String? {
    if (year !in 1900..9999 || month !in 1..12) return null
    val last = daysInMonth(year, month)
    if (day != null && day !in 1..last) return null
    val date = iso(year, month, day ?: last)
    return when {
        date <= today -> date
        day == null && date.take(7) == today.take(7) -> today
        else -> null
    }
}

private fun iso(y: Int, m: Int, d: Int) = "${y.toString().padStart(4, '0')}-${m.toString().padStart(2, '0')}-${d.toString().padStart(2, '0')}"

/** The answers "How did you hear about MyTailLog?" accepts, in the web's order (apps/web/src/lib/signupSource.ts). */
val HEARD_ABOUT: List<String> = listOf(
    "reddit", "facebook_group", "forum", "type_club", "search", "app_store", "friend_or_mechanic", "myflightbook", "other",
)

/** The answer that records "don't ask again" without a source. */
const val HEARD_ABOUT_DISMISSED = "dismissed"
