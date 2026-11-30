package com.mytaillog.app

import com.mytaillog.core.api.AircraftAccess
import com.mytaillog.core.api.AircraftRole
import com.mytaillog.core.api.AircraftSummary
import com.mytaillog.core.domain.due.StatusHold
import com.mytaillog.core.domain.due.WaitingChange
import com.mytaillog.core.domain.due.offlineStatus
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class StatusViewModelTest {
    private val demo = AircraftAccess(AircraftSummary("d", "N734DM", "x", isDemo = true), AircraftRole.Viewer)
    private val mine = AircraftAccess(AircraftSummary("m", "N12AB", "me"), AircraftRole.Owner)
    private val shared = AircraftAccess(AircraftSummary("s", "N9", "dana"), AircraftRole.Editor)
    private val sample = sampleSnapshot()
    private fun snapFor(id: String) = sample.copy(body = sample.body.copy(aircraftId = id))

    @Before fun main() = Dispatchers.setMain(UnconfinedTestDispatcher())
    @After fun reset() = Dispatchers.resetMain()

    @Test
    fun picksTheOwnAircraftBeforeSharedAndDemo() {
        assertEquals("m", defaultAircraft(listOf(demo, shared, mine)))
        assertEquals("s", defaultAircraft(listOf(demo, shared)))
        assertEquals("d", defaultAircraft(listOf(demo)))
        assertNull(defaultAircraft(emptyList()))
    }

    @Test
    fun loadsTheDefaultAircraftsSnapshot() {
        val asked = mutableListOf<String>()
        val vm = StatusViewModel({ listOf(demo, mine) }, { asked += it; snapFor(it) })
        val ui = vm.ui.value
        assertEquals(listOf("m"), asked)
        assertEquals("m", ui.currentId)
        assertEquals("m", ui.snapshot?.body?.aircraftId)
        assertFalse(ui.loading)
    }

    @Test
    fun noAircraftIsItsOwnState() {
        val vm = StatusViewModel({ emptyList() }, { error("not called") })
        assertTrue(vm.ui.value.noAircraft)
    }

    @Test
    fun aFailureWithNothingShownIsTheErrorStateAndRetryRecovers() {
        var fail = true
        val vm = StatusViewModel({ listOf(mine) }, { if (fail) throw RuntimeException("offline") else snapFor(it) })
        assertTrue(vm.ui.value.failed)
        assertNull(vm.ui.value.snapshot)
        fail = false
        vm.refresh()
        assertFalse(vm.ui.value.failed)
        assertEquals("m", vm.ui.value.snapshot?.body?.aircraftId)
    }

    @Test
    fun aFailedRefreshKeepsTheLastSnapshot() {
        var fail = false
        val vm = StatusViewModel({ listOf(mine) }, { if (fail) throw RuntimeException("offline") else snapFor(it) })
        fail = true
        vm.refresh()
        assertTrue(vm.ui.value.failed)
        assertEquals("m", vm.ui.value.snapshot?.body?.aircraftId)
    }

    @Test
    fun switchingAircraftLoadsItAndRemembersTheCurrent() {
        val vm = StatusViewModel({ listOf(mine, demo) }, ::snapFor)
        vm.select("d")
        assertEquals("d", vm.ui.value.currentId)
        assertEquals("d", vm.ui.value.snapshot?.body?.aircraftId)
        vm.refresh()
        assertEquals("d", vm.ui.value.currentId)
    }

    /** A flight logged on this phone, on the oil change's meter, [up] hours past the sample's last reading. */
    private fun flight(id: String, up: Double): WaitingChange {
        val meter = sample.body.items.single { it.label == "Oil change" }.hours!!.meter
        val face = sample.body.meters[meter]!!.face!!
        return WaitingChange(id, "reading.create", buildJsonObject { put("id", id); put("date", sample.body.today); put(meter, face + up); put("source", "manual") })
    }
    private fun oilLeft(vm: StatusViewModel) = vm.ui.value.snapshot!!.body.items.single { it.label == "Oil change" }.hours!!.remaining

    /** NAT-07: Status reads local-first, the server's snapshot with the outbox over it, through one path. */
    @Test
    fun waitingChangesShowOnThisPhoneUntilTheServerCountsThem() {
        var waiting = listOf(flight("f1", 3.0))
        var server = snapFor("m")
        val vm = StatusViewModel({ listOf(mine) }, { server }, local = { s -> offlineStatus(s.body, waiting) })
        assertTrue(vm.ui.value.onThisPhone)
        assertEquals(6.7, oilLeft(vm), 1e-9)
        assertTrue(vm.ui.value.localItems.any { it.startsWith("mx:") })

        // Another flight is queued: the outbox changed, so Status moves again without asking the server.
        waiting = waiting + flight("f2", 4.0)
        vm.outboxChanged()
        assertEquals(5.7, oilLeft(vm), 1e-9)

        // Both land: the outbox is empty and the server's next snapshot counts them. It is shown as it is.
        val counted = offlineStatus(snapFor("m").body, waiting).body
        waiting = emptyList()
        server = snapFor("m").copy(body = counted)
        vm.refresh()
        assertFalse(vm.ui.value.onThisPhone)
        assertTrue(vm.ui.value.localItems.isEmpty())
        assertEquals(server, vm.ui.value.snapshot)
    }

    @Test
    fun aFailedAdjustmentShowsTheServersSnapshot() {
        val vm = StatusViewModel({ listOf(mine) }, ::snapFor, local = { error("mirror closed") })
        assertFalse(vm.ui.value.onThisPhone)
        assertFalse(vm.ui.value.failed)
        assertEquals(snapFor("m"), vm.ui.value.snapshot)
    }

    /**
     * NAT-07 after a send: the push drains the outbox before the next snapshot. The flight stays counted, on screen and
     * so on the widget, through a failed refresh, until the server's next snapshot replaces it.
     */
    @Test
    fun aSendKeepsTheFlightCountedUntilTheServersNextSnapshot() {
        val hold = StatusHold()
        var waiting = listOf(flight("f1", 3.0))
        var fail = false
        val before = snapFor("m").copy(computedAt = "2026-11-18T08:00:00Z")
        var server = before
        val vm = StatusViewModel({ listOf(mine) }, { if (fail) throw RuntimeException("offline") else server },
            local = { s -> hold.read(s.body, s.computedAt, offlineStatus(s.body, waiting), unsettled = false) })
        assertEquals(6.7, oilLeft(vm), 1e-9)

        // The push lands and the outbox empties: the kept snapshot predates it, and the flight still counts.
        val counted = offlineStatus(before.body, waiting).body
        waiting = emptyList()
        vm.outboxChanged()
        assertTrue(vm.ui.value.onThisPhone)
        assertEquals(6.7, oilLeft(vm), 1e-9)

        // The status fetch after the push fails: still counted.
        fail = true
        vm.refresh()
        assertTrue(vm.ui.value.failed)
        assertEquals(6.7, oilLeft(vm), 1e-9)

        // The server's next snapshot counts the flight: shown as it is.
        fail = false
        server = before.copy(body = counted, computedAt = "2026-11-18T09:00:00Z")
        vm.refresh()
        assertFalse(vm.ui.value.onThisPhone)
        assertEquals(server, vm.ui.value.snapshot)
        assertEquals(6.7, oilLeft(vm), 1e-9)
    }
}
