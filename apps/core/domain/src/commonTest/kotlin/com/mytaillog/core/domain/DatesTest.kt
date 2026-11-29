package com.mytaillog.core.domain
import com.mytaillog.core.domain.due.Dates
import kotlin.test.Test
import kotlin.test.assertEquals

// Same fixtures as apps/web/test/compliance.test.ts and the SQL record_ad_compliance
// checks: a month-end day clamps to the end of the target month (09 §3.2).
class DatesTest {
    @Test fun aug31PlusSixMonthsIsEndOfFebruary() {
        assertEquals("2027-02-28", Dates.addMonths("2026-08-31", 6))
        assertEquals("2028-02-29", Dates.addMonths("2027-08-31", 6))
    }

    @Test fun monthEndClampsInBothDirections() {
        assertEquals("2025-02-28", Dates.addMonths("2025-01-31", 1))
        assertEquals("2026-11-30", Dates.addMonths("2026-10-31", 1))
        assertEquals("2026-02-28", Dates.addMonths("2026-03-31", -1))
        assertEquals("2026-07-15", Dates.addMonths("2026-06-15", 1))
    }
}
