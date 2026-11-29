package com.mytaillog.app

import com.mytaillog.core.api.AircraftAccess
import com.mytaillog.core.domain.due.Counts
import com.mytaillog.design.BadgeTone

/** A phone tab's badge: the count and its tone. */
data class TabBadge(val count: Int, val tone: BadgeTone)

/**
 * The badge a phone tab carries (02 §9.4, 06 §1.3), or null. Status: the overdue count, in alarm.
 * Logbooks: pages waiting for review, in ink (WEB-21: unconfirmed pages change nothing, so they are
 * not vermilion), hidden for viewers and the demo.
 */
fun phoneTabBadge(tab: Destination, counts: Counts?, access: AircraftAccess?): TabBadge? {
    counts ?: return null
    return when (tab) {
        Destination.Status -> counts.overdue.takeIf { it > 0 }?.let { TabBadge(it, BadgeTone.Alarm) }
        Destination.Logbooks -> counts.pagesToReview
            .takeIf { it > 0 && access != null && access.canEdit && !access.aircraft.isDemo }
            ?.let { TabBadge(it, BadgeTone.Ink) }
        else -> null
    }
}
