package com.mytaillog.app

import com.mytaillog.core.api.AircraftAccess
import com.mytaillog.core.api.AircraftRole
import com.mytaillog.core.api.AircraftSummary
import com.mytaillog.core.domain.due.Counts
import com.mytaillog.design.BadgeTone
import com.mytaillog.design.DarkColors
import com.mytaillog.design.LightColors
import com.mytaillog.design.badgeColors
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** WEB-21: the "N to review" badge is ink; vermilion stays for overdue (00 §4.7, 01 §10.3). */
class TabBadgeTest {
    private val counts = Counts(overdue = 2, dueSoon = 1, noRecord = 0, pagesToReview = 6, pagesBeingRead = 0, openSquawks = 0)
    private fun access(role: AircraftRole, demo: Boolean = false) = AircraftAccess(AircraftSummary("b6f4", "N734DM", "me", demo), role)

    @Test
    fun logbooksReviewBadgeIsInkAndStatusOverdueStaysAlarm() {
        val owner = access(AircraftRole.Owner)
        assertEquals(TabBadge(6, BadgeTone.Ink), phoneTabBadge(Destination.Logbooks, counts, owner))
        assertEquals(TabBadge(2, BadgeTone.Alarm), phoneTabBadge(Destination.Status, counts, owner))
        assertNull(phoneTabBadge(Destination.Maintenance, counts, owner))
    }

    @Test
    fun reviewBadgeIsHiddenForViewersTheDemoAndAnEmptyQueue() {
        assertNull(phoneTabBadge(Destination.Logbooks, counts, access(AircraftRole.Viewer)))
        assertNull(phoneTabBadge(Destination.Logbooks, counts, access(AircraftRole.Owner, demo = true)))
        assertNull(phoneTabBadge(Destination.Logbooks, counts.copy(pagesToReview = 0), access(AircraftRole.Editor)))
        assertEquals(TabBadge(6, BadgeTone.Ink), phoneTabBadge(Destination.Logbooks, counts, access(AircraftRole.Editor)))
    }

    @Test
    fun inkBadgeDrawsInkWithLeafFiguresNeverAlarm() {
        for (c in listOf(LightColors, DarkColors)) {
            assertEquals(c.ink to c.leaf, badgeColors(BadgeTone.Ink, c))
            assertEquals(c.alarm to c.onAlarm, badgeColors(BadgeTone.Alarm, c))
            assert(badgeColors(BadgeTone.Ink, c).first != c.alarm)
        }
    }
}
