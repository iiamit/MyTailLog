package com.mytaillog.app

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.isToggleable
import androidx.compose.material3.Text
import com.mytaillog.core.api.AircraftAccess
import com.mytaillog.core.api.AircraftRole
import com.mytaillog.core.api.AircraftSummary
import com.mytaillog.core.api.EnrolledAircraft
import com.mytaillog.core.api.ApiHttpException
import com.mytaillog.core.api.HangarService
import com.mytaillog.core.api.HangarStatusRow
import com.mytaillog.core.api.HangarSummary
import com.mytaillog.core.api.ManualDetails
import com.mytaillog.core.api.RegistryRecord
import com.mytaillog.design.MyTailLogTheme
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** A stub of the online hangar calls: records what the phone sent, answers like the server would. */
class FakeHangar(private val found: RegistryRecord? = RegistryRecord("N734DM", "CESSNA", "172N", "17269841", 1978, "LYCOMING", "O-320-H2AD", "DANA MORGAN")) : HangarService {
    val calls = mutableListOf<String>()
    var remindersOn = true
    override suspend fun lookup(tail: String): RegistryRecord? { calls += "lookup $tail"; return found?.takeIf { it.tailNumber == tail } }
    override suspend fun enroll(id: String, tail: String, record: RegistryRecord?, manual: ManualDetails?): EnrolledAircraft {
        calls += "enroll $id $tail ${record?.model ?: manual?.make}"
        return EnrolledAircraft(id, tail)
    }
    override suspend fun saveMeters(aircraftId: String, tach: Double?, hobbs: Double?) { calls += "meters $aircraftId $tach $hobbs" }
    override suspend fun saveItemDate(aircraftId: String, kind: String, date: String) { calls += "item $aircraftId $kind $date" }
    override suspend fun reminders(): Boolean = remindersOn
    override suspend fun setReminders(on: Boolean) { calls += "reminders $on"; remindersOn = on }
    override suspend fun heardAbout(answer: String) { calls += "heard $answer" }
}

@OptIn(ExperimentalTestApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w411dp-h891dp")
class HangarFlowTest {
    @get:Rule val compose = createComposeRule()

    private val demo = AircraftAccess(AircraftSummary("d", "N734DM", "x", isDemo = true), AircraftRole.Viewer)

    @Test
    fun aNewAccountGetsTheEmptyHangarAndAddIsDisabledOffline() {
        compose.setContent {
            MyTailLogTheme(dark = false) {
                HangarGate(StatusUi(listOf(demo), "d", loading = false), FakeHangar(), online = false, { sampleSnapshot() }, {}, {}) { Text("Shell") }
            }
        }
        compose.onNodeWithText("No aircraft yet.").assertExists()
        compose.onNodeWithText("The demo aircraft N734DM is here to look around.").assertExists()
        compose.onNodeWithText("Add an aircraft").assertIsNotEnabled()
        compose.onNodeWithText("Adding an aircraft needs signal.").assertExists()
        compose.onNodeWithText("Shell").assertDoesNotExist()
        // The demo is a choice, not a trap.
        compose.onNodeWithText("Look around the demo").performClick()
        compose.onNodeWithText("Shell").assertExists()
    }

    @Test
    fun anOwnerWithAnAircraftGoesStraightToTheShell() {
        val own = AircraftAccess(AircraftSummary("a1", "N1234X", "me"), AircraftRole.Owner)
        compose.setContent {
            MyTailLogTheme(dark = false) {
                HangarGate(StatusUi(listOf(own, demo), "a1", loading = false), FakeHangar(), online = true, { sampleSnapshot() }, {}, {}) { open ->
                    androidx.compose.material3.TextButton(open) { Text("All aircraft") }
                }
            }
        }
        compose.onNodeWithText("No aircraft yet.").assertDoesNotExist()
        compose.onNodeWithText("All aircraft").performClick()
        compose.onNodeWithText("Hangar").assertExists()
        compose.onNodeWithContentDescription("N1234X, Yours. Open its Status.").assertExists()
        compose.onNodeWithContentDescription("N734DM, Demo aircraft, read only. Open its Status.").assertExists()
    }

    @Test
    fun theSwitchersHangarCoversTheShellAndKeepsItsState() {
        val own = AircraftAccess(AircraftSummary("a1", "N1234X", "me"), AircraftRole.Owner)
        compose.setContent {
            MyTailLogTheme(dark = false) {
                HangarGate(StatusUi(listOf(own, demo), "a1", loading = false), FakeHangar(), online = true, { sampleSnapshot() }, {}, {}) { open ->
                    // Stands in for a tab's stack and scroll: state that only survives if the shell stays composed.
                    var taps by remember { mutableStateOf(0) }
                    androidx.compose.foundation.layout.Column {
                        androidx.compose.material3.TextButton({ taps++ }) { Text("Tapped $taps") }
                        androidx.compose.material3.TextButton(open) { Text("All aircraft") }
                    }
                }
            }
        }
        compose.onNodeWithText("Tapped 0").performClick()
        compose.onNodeWithText("All aircraft").performClick()
        compose.onNodeWithText("Hangar").assertExists()
        // Under the cover the shell is out of the accessibility tree.
        compose.onNodeWithText("Tapped 1").assertDoesNotExist()
        compose.onNodeWithContentDescription("Back to N1234X").performClick()
        compose.onNodeWithText("Hangar").assertDoesNotExist()
        compose.onNodeWithText("Tapped 1").assertExists()
    }

    @Test
    fun aFreshSignUpAddsAnAircraftAndReachesAVerdict() {
        val service = FakeHangar()
        var ui by mutableStateOf(StatusUi(emptyList(), null, loading = false))
        val selected = mutableListOf<String>()
        var refreshed = 0
        compose.setContent {
            MyTailLogTheme(dark = false) {
                HangarGate(
                    ui, service, online = true, loadStatus = { sampleSnapshot() },
                    select = { id -> selected += id; ui = StatusUi(listOf(AircraftAccess(AircraftSummary(id, "N734DM", "me"), AircraftRole.Owner)), id, loading = false) },
                    refresh = { refreshed++ }, today = "2026-11-29", newId = { "new-1" },
                ) { Text("Shell") }
            }
        }
        // M-HANGAR-01 empty → M-HANGAR-02
        compose.onNodeWithText("Add an aircraft").performClick()
        compose.onNode(hasSetTextAction() and hasText("Tail number")).performTextInput("734dm")
        compose.onNodeWithText("Look it up").performClick()
        compose.waitUntilExactlyOneExists(hasText("Found in the FAA registry"))
        compose.onNodeWithText("1978 CESSNA 172N").assertExists()
        compose.onNodeWithText("DANA MORGAN").assertExists()
        assertEquals(listOf("lookup N734DM"), service.calls) // nothing created yet
        compose.onNodeWithText("That's my aircraft").performScrollTo().performClick()

        // M-HANGAR-03 step 1: meters
        compose.waitUntilExactlyOneExists(hasText("Step 1 of 3"))
        compose.onNodeWithText("Set up N734DM").assertExists()
        compose.onNode(hasSetTextAction() and hasText("Tach")).performTextInput("4214.8")
        compose.onNodeWithText("Next").performClick()

        // Step 2: the last annual, month and year, no day → the end of the month
        compose.waitUntilExactlyOneExists(hasText("Step 2 of 3"))
        compose.onNodeWithContentDescription("March").performClick()
        compose.onNodeWithText("Next").performScrollTo().performClick()

        // Step 3: the first Verdict, reminders on, how did you hear
        compose.waitUntilExactlyOneExists(hasText("Step 3 of 3"))
        compose.waitUntilExactlyOneExists(hasText("3 items are overdue."))
        // Reminders are on by default (enrolment turns them on for a first aircraft).
        compose.waitUntilExactlyOneExists(hasText("Email me before anything comes due") and isToggleable())
        compose.onNode(hasText("Email me before anything comes due") and isToggleable()).assertIsOn()
        compose.onNodeWithText("App Store / Play").performScrollTo().performClick()
        compose.waitUntilExactlyOneExists(hasText("Thanks."))
        compose.onNodeWithText("Open Status").performScrollTo().performClick()
        compose.waitUntilExactlyOneExists(hasText("Shell"))

        assertEquals(
            listOf(
                "lookup N734DM",
                "enroll new-1 N734DM 172N",
                "meters new-1 4214.8 null",
                "item new-1 annual 2026-03-31",
                "heard app_store",
            ),
            service.calls,
        )
        assertEquals(listOf("new-1"), selected)
        assertTrue(refreshed >= 1)
    }

    @Test
    fun aRegistryMissCanStillBeAddedByHand() {
        val service = FakeHangar(found = null)
        compose.setContent {
            MyTailLogTheme(dark = false) {
                AddAircraftSheet(service, emptyList(), online = true, onDismiss = {}, onOpen = {}, onAdded = {}, newId = { "new-2" })
            }
        }
        compose.onNode(hasSetTextAction() and hasText("Tail number")).performTextInput("n12345")
        compose.onNodeWithText("Look it up").performClick()
        compose.waitUntilExactlyOneExists(hasText("The FAA registry has no match for N12345 right now. You can add it anyway and fill in the details."))
        compose.onNode(hasSetTextAction() and hasText("Make")).performTextInput("Piper")
        compose.onNodeWithText("Add N12345 anyway").performScrollTo().performClick()
        compose.waitUntil { service.calls.size == 2 }
        assertEquals("enroll new-2 N12345 Piper", service.calls.last())
    }

    @Test
    fun anAircraftAlreadyInTheHangarOpensInsteadOfEnrollingAgain() {
        val service = FakeHangar()
        var opened: String? = null
        val own = AircraftAccess(AircraftSummary("a1", "N734DM", "me"), AircraftRole.Owner)
        compose.setContent {
            MyTailLogTheme(dark = false) {
                AddAircraftSheet(service, listOf(own), online = true, onDismiss = {}, onOpen = { opened = it }, onAdded = {})
            }
        }
        compose.onNode(hasSetTextAction() and hasText("Tail number")).performTextInput("734DM")
        compose.onNodeWithText("Look it up").performClick()
        compose.onNodeWithText("N734DM is already in your hangar.").assertExists()
        compose.onNodeWithText("Open it").performClick()
        compose.runOnIdle { assertEquals("a1", opened) }
        assertTrue(service.calls.isEmpty())
    }

    @Test
    fun aNewOwnerCanPhotographOnePageWithoutSavingMetersOrAnnual() {
        val service = FakeHangar()
        var started = false
        compose.setContent {
            MyTailLogTheme(dark = false) {
                FirstSetupScreen(service, "a1", "N734DM", { sampleSnapshot() }, askHeard = false,
                    onStartPage = { started = true }) {}
            }
        }
        compose.onNodeWithText("Photograph one page").performScrollTo().performClick()
        compose.runOnIdle { assertTrue(started) }
        assertTrue(service.calls.isEmpty())
    }

    @Test
    fun aFutureAnnualIsRefusedOnThePhone() {
        val service = FakeHangar()
        compose.setContent {
            MyTailLogTheme(dark = false) {
                FirstSetupScreen(service, "a1", "N734DM", { sampleSnapshot() }, askHeard = false, today = "2026-11-29") {}
            }
        }
        compose.onNodeWithText("Skip for now").performClick()
        compose.onNodeWithContentDescription("December").performClick()
        compose.onNodeWithText("Next").performScrollTo().performClick()
        compose.onNodeWithText("Pick a real date on or before today.").assertExists()
        assertTrue(service.calls.isEmpty())
    }

    // Owner decision 8: the Hangar sorts by worst status and marks each row (stubbed GET /api/hangar/summary).
    private fun fleet() = listOf(
        AircraftAccess(AircraftSummary("ok", "N100OK", "me"), AircraftRole.Owner),
        AircraftAccess(AircraftSummary("soon", "N300DS", "x"), AircraftRole.Viewer),
        AircraftAccess(AircraftSummary("od", "N900OD", "x"), AircraftRole.Editor),
        AircraftAccess(AircraftSummary("none", "N050NA", "me"), AircraftRole.Owner),
        demo,
    )

    private fun summary(stale: Boolean = false) = HangarSummary(
        "2026-11-29T15:00:00Z",
        listOf(
            HangarStatusRow("ok", "ok", "Everything tracked is current."),
            HangarStatusRow("soon", "due_soon", "The annual is due Dec 31, 2026."),
            HangarStatusRow("od", "overdue", "2 items are overdue.", "Transponder check"),
            HangarStatusRow("d", "ok", "Everything tracked is current."),
        ),
        stale = stale,
    )

    private fun rowsInOrder(): List<String> = compose
        .onAllNodes(hasClickAction() and hasContentDescription("Open its Status.", substring = true))
        .fetchSemanticsNodes().map { it.config[SemanticsProperties.ContentDescription].single() }

    @Test
    fun theHangarSortsByWorstStatusAndMarksEachRow() {
        compose.setContent {
            MyTailLogTheme(dark = false) {
                HangarGate(StatusUi(fleet(), "ok", loading = false), FakeHangar(), online = true, { sampleSnapshot() }, {}, {},
                    loadSummary = { summary() }) { open -> androidx.compose.material3.TextButton(open) { Text("All aircraft") } }
            }
        }
        compose.onNodeWithText("All aircraft").performClick()
        compose.waitUntil(5_000) { rowsInOrder().firstOrNull()?.startsWith("N900OD") == true }
        assertEquals(
            listOf(
                "N900OD, Overdue. 2 items are overdue. Overdue longest: Transponder check. Shared with you as an editor. Open its Status.",
                "N300DS, Due soon. The annual is due Dec 31, 2026. Shared with you as a viewer. Open its Status.",
                "N100OK, Current. Everything tracked is current. Yours. Open its Status.",
                // Not in the summary: unknown, never shown as fine.
                "N050NA, No status yet. Yours. Open its Status.",
                "N734DM, Current. Everything tracked is current. Demo aircraft, read only. Open its Status.",
            ),
            rowsInOrder(),
        )
        // The mark carries its word on screen too (never colour alone).
        compose.onNodeWithText("Overdue", useUnmergedTree = true).assertExists()
        compose.onNodeWithText("Due soon", useUnmergedTree = true).assertExists()
        compose.onNodeWithText("No status yet", useUnmergedTree = true).assertExists()
        compose.onNodeWithText("Last known statuses", substring = true).assertDoesNotExist()
    }

    @Test
    fun offlineTheHangarShowsTheKeptStatusesMarkedStale() {
        compose.setContent {
            MyTailLogTheme(dark = false) {
                HangarGate(StatusUi(fleet(), "ok", loading = false), FakeHangar(), online = false, { sampleSnapshot() }, {}, {},
                    loadSummary = { summary(stale = true) }) { open -> androidx.compose.material3.TextButton(open) { Text("All aircraft") } }
            }
        }
        compose.onNodeWithText("All aircraft").performClick()
        compose.waitUntil(5_000) { rowsInOrder().firstOrNull()?.startsWith("N900OD") == true }
        compose.onNodeWithText("Last known statuses, from", substring = true).assertExists()
    }

    @Test
    fun withoutASummaryTheHangarKeepsTheRoleOrderAndNoMarks() {
        compose.setContent {
            MyTailLogTheme(dark = false) {
                HangarGate(StatusUi(fleet(), "ok", loading = false), FakeHangar(), online = true, { sampleSnapshot() }, {}, {},
                    loadSummary = { error("no signal, nothing kept") }) { open -> androidx.compose.material3.TextButton(open) { Text("All aircraft") } }
            }
        }
        compose.onNodeWithText("All aircraft").performClick()
        compose.waitForIdle()
        assertEquals(
            listOf("N050NA, Yours. Open its Status.", "N100OK, Yours. Open its Status.", "N900OD, Shared with you as an editor. Open its Status.",
                "N300DS, Shared with you as a viewer. Open its Status.", "N734DM, Demo aircraft, read only. Open its Status."),
            rowsInOrder(),
        )
    }

    @Test
    fun theKeptSummaryIsUsedOnlyWhenTheServerCantBeReached() = runBlocking {
        val file = kotlin.io.path.createTempDirectory("hangar").toFile().resolve("hangar-summary.json")
        // Online: the server's answer, kept.
        assertEquals(summary(), keptHangarSummary(file) { summary() })
        assertTrue(file.exists())
        // No signal: the kept copy, marked stale.
        val offline = keptHangarSummary(file) { throw java.io.IOException("no route") }!!
        assertTrue(offline.stale)
        assertEquals(summary().aircraft, offline.aircraft)
        // An outage reads the same as no signal; a refusal (signed out, an older server) gives no summary.
        assertTrue(keptHangarSummary(file) { throw ApiHttpException(503, "down") }!!.stale)
        assertNull(keptHangarSummary(file) { throw ApiHttpException(401, "Not signed in.") })
        assertNull(keptHangarSummary(file) { throw ApiHttpException(404, "") })
    }
}
