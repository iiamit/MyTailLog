package com.mytaillog.app

import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertTrue
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import com.mytaillog.core.api.AircraftAccess
import com.mytaillog.core.api.AircraftRole
import com.mytaillog.core.api.AircraftSummary
import com.mytaillog.core.api.Books
import com.mytaillog.core.api.GapEvidence
import com.mytaillog.core.domain.Mutation
import com.mytaillog.core.domain.PushResult
import com.mytaillog.design.MyTailLogTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w411dp-h891dp")
class BooksScreenTest {
    @get:Rule val compose = createComposeRule()

    private val pushed = mutableListOf<Mutation>()
    private fun model(role: AircraftRole, data: Books = sampleBooks()) = BooksViewModel(
        load = { data },
        push = { ms -> pushed += ms; ms.map { PushResult(it.id, PushResult.Status.Ok) } },
        loadEvidence = { _, _ -> GapEvidence(emptyList(), verdict = "The other books show 0 entries in those years.") },
        loadImage = { _, _ -> error("offline") },
    ).apply { show(AircraftAccess(AircraftSummary("b6f4", "N734DM", "me"), role)) }

    @Test
    fun firstPageCaptureIsAvailableToEditorsAndHiddenForViewersAndDemo() {
        val b = sampleBooks().copy(entries = emptyList(), pages = emptyList())
        val access = androidx.compose.runtime.mutableStateOf(AircraftAccess(AircraftSummary("a1", "N12345", "me"), AircraftRole.Editor))
        var started = false
        compose.setContent { MyTailLogTheme(dark = false) {
            FirstPageGuide(BooksUi(aircraft = access.value, books = b, loading = false), b, BooksNav(openScan = { started = true }))
        } }
        compose.onNodeWithText("Photograph one page").performClick()
        compose.runOnIdle { assertTrue(started); access.value = access.value.copy(role = AircraftRole.Viewer) }
        compose.onNodeWithText("Start with one page").assertDoesNotExist()
        compose.runOnIdle { access.value = AircraftAccess(AircraftSummary("demo", "N734DM", "me", isDemo = true), AircraftRole.Editor) }
        compose.onNodeWithText("Start with one page").assertDoesNotExist()
        assertTrue(pushed.isEmpty())
    }

    @Test
    @Config(qualifiers = "w1280dp-h800dp-land")
    fun tabletFirstEntryReviewOpensTheExistingReviewFlow() {
        val sample = sampleBooks()
        val page = sample.pages.first { it.extractionStatus == "extracted" && entriesOn(sample, it.id).any { e -> e.trust == "ai_read" } }
        val b = sample.copy(pages = listOf(page), entries = entriesOn(sample, page.id).map { it.copy(trust = "ai_read") })
        val vm = model(AircraftRole.Owner, b)
        compose.setContent { MyTailLogTheme(dark = false) { TabletBooks(vm) } }
        compose.onNodeWithText("Review your first entry").performScrollTo().performClick()
        compose.onNode(hasText("Confirm page and next", substring = true)).assertExists()
        assertTrue(pushed.isEmpty())
    }

    @Test
    fun theMapHasItsListEquivalentAndEveryStopIsATalkBackNode() {
        compose.setContent { MyTailLogTheme(dark = false) { PhoneShell(books = model(AircraftRole.Viewer)) } }
        compose.onNodeWithText("Logbooks").performClick()
        compose.onNodeWithText("Review 2").assertExists()
        compose.onNode(hasContentDescription("Replaced landing light, Mar 2, 2026, Airframe, read by AI", substring = true)).assertExists()
        compose.onNodeWithText("Show as list").performClick()
        compose.onNode(hasText("2026  ", substring = true)).assertExists() // the year group header
        compose.onAllNodesWithText("Replaced landing light").fetchSemanticsNodes().let { assertEquals(1, it.size) }
    }

    @Test
    fun anEditorConfirmsAPageOnlyAfterEveryDoubtHasAnOutcome() {
        val vm = model(AircraftRole.Owner)
        compose.setContent { MyTailLogTheme(dark = false) { PhoneShell(books = vm) } }
        compose.onNodeWithText("Logbooks").performClick()
        compose.onNodeWithText("Review 2").performClick()
        compose.onNodeWithText("Airframe p. 6").performClick()
        compose.onNodeWithText("1 of 2 to check").assertExists()
        compose.onNodeWithText("Confirm page and next").assertIsNotEnabled()
        // The least certain field is first; tapping it opens the three outcomes.
        compose.onNode(hasContentDescription("Date, 2026-03-02, read with doubt")).performClick()
        compose.onNodeWithText("Not on this page").assertExists()
        compose.onNodeWithText("Looks right").performClick()
        // The next doubtful field (entry 2's tach) is selected for us.
        compose.onNodeWithText("Entry 2 of 2 · Annual inspection").assertExists()
        compose.onNodeWithText("Looks right").performClick()
        compose.onNodeWithText("Confirm page and next").assertIsEnabled().performClick()
        compose.waitUntil(3000) { pushed.isNotEmpty() }
        assertEquals("page.review", pushed.last().type)
        assertEquals(entriesOn(sampleBooks(), pushed.last().payload["pageId"].toString().trim('"')).count { it.trust == "ai_read" } + 1, pushed.size)
        compose.onNodeWithText("2 of 2 to check").assertExists()
        compose.onNode(hasText("confirmed", substring = true) and hasText("Airframe p. 6", substring = true)).assertExists()
    }

    @Test
    fun aViewerSeesTheDrawerWithoutOutcomes() {
        compose.setContent { MyTailLogTheme(dark = false) { ReviewScreen(model(AircraftRole.Viewer), null, BooksNav()) } }
        compose.onNodeWithText("You can view this page. The owner confirms entries.").assertExists()
        compose.onNodeWithText("Confirm page and next").assertDoesNotExist()
    }
    @Test
    @Config(qualifiers = "w891dp-h411dp-land")
    fun landscapeScanFitsTheAvailableHeight() {
        val b = sampleBooks()
        val page = b.pages.first()
        compose.setContent { MyTailLogTheme(dark = false) { PageScreen(model(AircraftRole.Owner), page.id, BooksNav()) } }
        val bounds = compose.onNodeWithContentDescription(pageLabel(b, page.id)!!).getUnclippedBoundsInRoot()
        assertTrue("The page image is taller than the landscape viewport", bounds.bottom - bounds.top < 411.dp)
    }

    @Test
    @Config(qualifiers = "w891dp-h411dp-land")
    fun landscapeEntryScanFitsTheAvailableHeight() {
        val b = sampleBooks()
        val entry = b.entries.first { it.pageId != null }
        compose.setContent { MyTailLogTheme(dark = false) { EntryScreen(model(AircraftRole.Owner), entry.id, BooksNav()) } }
        val bounds = compose.onNodeWithContentDescription(pageLabel(b, entry.pageId)!!).getUnclippedBoundsInRoot()
        assertTrue("The entry scan is taller than the landscape viewport", bounds.bottom - bounds.top < 411.dp)
    }

    @Test
    @Config(qualifiers = "w891dp-h411dp-land")
    fun entryWithoutAPageShowsItsTextWithoutABlankPreview() {
        val b = sampleBooks()
        val entry = b.entries.first().copy(pageId = null)
        val vm = model(AircraftRole.Owner, b.copy(entries = listOf(entry)))
        compose.setContent { MyTailLogTheme(dark = false) { EntryScreen(vm, entry.id, BooksNav()) } }
        compose.onNodeWithText(transcription(entry)).assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w891dp-h411dp-land")
    fun landscapeMapUsesTheHorizontalTimeline() {
        val vm = model(AircraftRole.Owner)
        compose.setContent { MyTailLogTheme(dark = false) { PhoneShell(books = vm, compactHeight = true) } }
        compose.onNodeWithContentDescription("Logbooks").performClick()
        val bounds = compose.onNode(hasContentDescription("Route map of the logbooks", substring = true)).getUnclippedBoundsInRoot()
        assertTrue("The vertical phone map was stretched across landscape", bounds.bottom - bounds.top < 500.dp)
    }

    @Test
    @Config(qualifiers = "w891dp-h411dp-land")
    fun landscapeMapSelectionKeepsTheEntryActionReachable() {
        val vm = model(AircraftRole.Owner)
        compose.setContent { MyTailLogTheme(dark = false) { PhoneShell(books = vm, compactHeight = true) } }
        compose.onNodeWithContentDescription("Logbooks").performClick()
        compose.onNode(hasContentDescription("Replaced landing light, Mar 2, 2026, Airframe", substring = true)).performClick()
        compose.onNodeWithText("Replaced landing light").assertIsDisplayed()
        compose.onNodeWithText("Review this page").performScrollTo().assertIsDisplayed()
    }

    @Test
    fun identityReferencePageHasReviewableDetailsWithoutMaintenanceEntries() {
        val original = sampleBooks()
        val page = original.pages.first().copy(contentKinds = listOf("identity"), identitySuggestions = listOf(
            com.mytaillog.core.api.IdentitySuggestion("a".repeat(24), "aircraft", "Aircraft identification", mapOf("serial_number" to "000123"), "Serial number: 000123", 0.9)))
        val vm = model(AircraftRole.Owner, original.copy(entries = emptyList(), pages = listOf(page)))
        compose.setContent { MyTailLogTheme(dark = false) { ReviewScreen(vm, page.id, BooksNav()) } }
        compose.onNodeWithText("Mark page reviewed and next").assertIsNotEnabled()
        compose.onNodeWithText("Accept details").performScrollTo().performClick()
        compose.waitUntil(3000) { pushed.any { it.type == "page.details" } }
        val write = pushed.first { it.type == "page.details" }
        assertTrue(write.payload.toString().contains("000123"))
        assertEquals(page.updatedAt, write.base)
        assertTrue(pushed.none { it.type == "entry.create" })
    }

    @Test
    @Config(qualifiers = "w891dp-h411dp-land")
    fun landscapeReferenceDetailsRemainScrollableAndCanBeAccepted() {
        identityReferencePageHasReviewableDetailsWithoutMaintenanceEntries()
    }

}
