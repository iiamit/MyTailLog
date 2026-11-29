package com.mytaillog.core.domain

import com.mytaillog.core.domain.hangar.HEARD_ABOUT
import com.mytaillog.core.domain.hangar.annualDate
import com.mytaillog.core.domain.hangar.daysInMonth
import com.mytaillog.core.domain.hangar.isLookupTail
import com.mytaillog.core.domain.hangar.normalizeTail
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class HangarTest {
    @Test
    fun tailsAreUpperCasedAndUsMarksGetTheirN() {
        assertEquals("N734DM", normalizeTail(" 734dm "))
        assertEquals("N734DM", normalizeTail("n734dm"))
        assertEquals("N734DM", normalizeTail("N 734 DM"))
        assertEquals("C-GABC", normalizeTail("c-gabc"))
        assertEquals("", normalizeTail("   "))
    }

    @Test
    fun lookupNeedsAPlausibleMark() {
        assertTrue(isLookupTail("N734DM"))
        assertTrue(isLookupTail("C-GABC"))
        assertFalse(isLookupTail("N"))
        assertFalse(isLookupTail("-ABC"))
        assertFalse(isLookupTail("N734DM!"))
        assertFalse(isLookupTail("N12345678901"))
    }

    @Test
    fun leapYears() {
        assertEquals(29, daysInMonth(2024, 2))
        assertEquals(28, daysInMonth(2100, 2))
        assertEquals(29, daysInMonth(2000, 2))
        assertEquals(30, daysInMonth(2026, 4))
    }

    @Test
    fun annualDateUsesTheEndOfTheMonthWithoutADay() {
        val today = "2026-11-29"
        assertEquals("2026-03-14", annualDate(2026, 3, 14, today))
        assertEquals("2026-02-28", annualDate(2026, 2, null, today))
        assertEquals("2024-02-29", annualDate(2024, 2, null, today))
        // This month without a day: today, never a future end of month.
        assertEquals("2026-11-29", annualDate(2026, 11, null, today))
    }

    @Test
    fun annualDateRefusesFutureAndImpossibleDates() {
        val today = "2026-11-29"
        assertNull(annualDate(2026, 11, 30, today))
        assertNull(annualDate(2026, 12, null, today))
        assertNull(annualDate(2027, 1, 1, today))
        assertNull(annualDate(2026, 4, 31, today))
        assertNull(annualDate(2026, 13, null, today))
        assertNull(annualDate(2026, 0, null, today))
        assertNull(annualDate(1899, 6, null, today))
    }

    @Test
    fun heardAboutMatchesTheWebsAnswers() {
        assertEquals(9, HEARD_ABOUT.size)
        assertEquals("reddit", HEARD_ABOUT.first())
        assertEquals("other", HEARD_ABOUT.last())
    }
}
