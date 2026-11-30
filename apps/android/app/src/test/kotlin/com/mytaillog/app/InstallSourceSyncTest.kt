package com.mytaillog.app

import com.mytaillog.core.api.ApiHttpException
import com.mytaillog.core.api.StoreCampaign
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

/** GRO-12: a Play campaign reaches the server once per install, and nothing is sent for an organic install. */
class InstallSourceSyncTest {
    private class Marker : InstallSourceMarker {
        override var done = false
        override fun markDone() { done = true }
    }

    private val sent = mutableListOf<StoreCampaign>()

    @Test fun sendsTheCampaignOnceAndNeverAgain() = runTest {
        val marker = Marker()
        var reads = 0
        val sync = InstallSourceSync(marker, { reads++; Referrer.Found("utm_source=reddit&utm_medium=social&utm_campaign=launch") }) { sent += it }
        assertTrue(sync.sendOnce())
        assertFalse(sync.sendOnce())
        assertEquals(listOf(StoreCampaign("reddit", "social", "launch")), sent)
        assertEquals(1, reads)
        assertTrue(marker.done)
    }

    @Test fun anOrganicOrEmptyReferrerSendsNothingAndIsDone() = runTest {
        for (text in listOf("utm_source=google-play&utm_medium=organic", "", null)) {
            val marker = Marker()
            assertTrue(InstallSourceSync(marker, { Referrer.Found(text) }) { sent += it }.sendOnce())
            assertTrue(marker.done)
        }
        assertEquals(emptyList<StoreCampaign>(), sent)
    }

    @Test fun noPlayStoreIsDoneButAMomentaryServiceErrorTriesAgain() = runTest {
        val gone = Marker()
        InstallSourceSync(gone, { Referrer.Unavailable }) { sent += it }.sendOnce()
        assertTrue(gone.done)
        val busy = Marker()
        assertFalse(InstallSourceSync(busy, { Referrer.Retry }) { sent += it }.sendOnce())
        assertFalse(busy.done)
        assertFalse(InstallSourceSync(busy, { throw IllegalStateException("bind failed") }) { sent += it }.sendOnce())
        assertFalse("a failed read tries again", busy.done)
    }

    @Test fun offlineTriesAgainButARefusalIsFinal() = runTest {
        val marker = Marker()
        var fail: Exception? = IOException("offline")
        val sync = InstallSourceSync(marker, { Referrer.Found("utm_source=aso") }) { fail?.let { throw it }; sent += it }
        assertFalse(sync.sendOnce())
        assertFalse("offline is not done", marker.done)
        fail = ApiHttpException(401, "signed out")
        assertFalse(sync.sendOnce())
        assertFalse("a lapsed session tries again", marker.done)
        fail = ApiHttpException(400, "bad")
        assertFalse(sync.sendOnce())
        assertTrue("a refusal is final", marker.done)
        assertEquals(emptyList<StoreCampaign>(), sent)
    }
}
