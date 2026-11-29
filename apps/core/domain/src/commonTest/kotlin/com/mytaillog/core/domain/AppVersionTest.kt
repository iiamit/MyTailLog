package com.mytaillog.core.domain

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class AppVersionTest {
    @Test
    fun comparesDottedNumbersNotText() {
        assertTrue(AppVersion.compare("2.0.9", "2.0.10") < 0)
        assertTrue(AppVersion.compare("2.10.0", "2.9.9") > 0)
        assertEquals(0, AppVersion.compare("2.1", "2.1.0"))
        assertEquals(0, AppVersion.compare("2.1.0-beta", "2.1.0"))
        assertTrue(AppVersion.compare("1.7.2", "2.0.0") < 0)
    }

    @Test
    fun onlyAnOlderBuildIsBelowTheMinimum() {
        assertTrue(AppVersion.isBelow("2.0.0", "2.0.1"))
        assertFalse(AppVersion.isBelow("2.0.1", "2.0.1"))
        assertFalse(AppVersion.isBelow("2.1.0", "2.0.1"))
    }

    @Test
    fun aMissingOrUnreadableValueNeverBlocks() {
        assertFalse(AppVersion.isBelow("2.0.0", null))
        assertFalse(AppVersion.isBelow("2.0.0", ""))
        assertFalse(AppVersion.isBelow("2.0.0", "soon"))
        assertFalse(AppVersion.isBelow(null, "9.0.0"))
    }
}
