package com.mytaillog.app

import android.view.KeyEvent
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import app.cash.sqldelight.driver.jdbc.sqlite.JdbcSqliteDriver
import com.mytaillog.core.api.AskAllowance
import com.mytaillog.core.api.AskAnswer
import com.mytaillog.core.api.AskCitation
import com.mytaillog.core.api.AskException
import com.mytaillog.core.db.MirrorStore
import com.mytaillog.core.db.mirror.MirrorDatabase
import com.mytaillog.core.domain.PullPage
import com.mytaillog.core.domain.SyncChange
import com.mytaillog.design.MyTailLogTheme
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** NAT-08: Search finds an entry on the phone with no signal; Ask (stubbed server) cites pages and spends the allowance. */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w411dp-h891dp")
class SearchAskScreenTest {
    @get:Rule val compose = createComposeRule()

    private val mirror = MirrorStore(JdbcSqliteDriver(JdbcSqliteDriver.IN_MEMORY).also { MirrorDatabase.Schema.create(it) }).apply {
        fun entry(id: String, text: String, date: String) = SyncChange("log_entry", id, SyncChange.Op.Upsert, 1, JsonObject(mapOf(
            "id" to JsonPrimitive(id), "aircraft_id" to JsonPrimitive("a1"), "logbook_id" to JsonPrimitive("lb"),
            "page_id" to JsonPrimitive("page-$id"), "entry_date" to JsonPrimitive(date), "description" to JsonPrimitive(text),
            "owner_confirmed" to JsonPrimitive(true), "trust" to JsonPrimitive("confirmed"),
        )))
        apply(PullPage(changes = listOf(
            entry("e1", "Engine overhauled to new limits. 0 SMOH.", "2005-09-14"),
            entry("e2", "Annual inspection completed.", "2024-03-02"),
        ), nextCursor = 1, hasMore = false))
    }

    private var left = 12
    private val asked = mutableListOf<String>()
    private fun model(failAsk: Boolean = false) = SearchAskViewModel(
        search = { id, text -> mirror.search(id, text) },
        ask = { _, q ->
            asked += q
            if (failAsk) throw AskException(429, "30 of 30 questions asked in the last 24 hours. Search still works.", AskAllowance(30, 30, 0))
            left -= 1
            AskAnswer("On Sep 14, 2005, at tach 2803.0.", listOf(AskCitation("e1", "2005-09-14", "Engine", "Engine overhauled to new limits.", "page-e1")), AskAllowance(30 - left, 30, left))
        },
        allowance = { AskAllowance(30 - left, 30, left) },
    ).apply { show("a1") }

    @Test
    fun offlineSearchFindsAnEntryByAWordAndOpensIt() {
        val opened = mutableListOf<SearchTarget>()
        val vm = model()
        compose.setContent { MyTailLogTheme(dark = false) { SearchAskScreen(vm, "N734DM", online = false, onOpen = { opened += it }, onClose = {}) } }
        compose.onNodeWithTag("ask-allowance").assertTextContains("Asking needs signal. Search still works on this phone.")
        compose.onNodeWithTag("search-field").performTextInput("overhauled")
        compose.waitUntil(3_000) { vm.ui.value.hits.isNotEmpty() }
        compose.onNodeWithTag("search-count").assertTextContains("1 match on this phone")
        compose.onNodeWithText("Entries", substring = true).assertIsDisplayed()
        compose.onNodeWithText("Engine overhauled to new limits").performClick()
        assertEquals("e1", ((opened.single() as SearchTarget.Hit).hit.id))
        assertEquals(Landing(Destination.Logbooks, "$BOOKS_ENTRY/e1"), searchLanding(opened.single()))
    }

    @Test
    fun askShowsCitationsThatOpenTheirPageAndTheAllowanceGoesDown() {
        val opened = mutableListOf<SearchTarget>()
        val vm = model()
        compose.setContent { MyTailLogTheme(dark = false) { SearchAskScreen(vm, "N734DM", online = true, onOpen = { opened += it }, onClose = {}) } }
        compose.waitUntil(3_000) { vm.ui.value.allowance != null }
        compose.onNodeWithTag("ask-allowance").assertTextContains("12 of 30 questions left today.")
        compose.onNodeWithTag("search-field").performTextInput("When was the engine overhauled?")
        compose.onNodeWithText("Ask: When was the engine overhauled?").performClick()
        compose.waitUntil(3_000) { vm.ui.value.answer != null }
        compose.onNodeWithText("Answer from 1 confirmed entry").assertIsDisplayed()
        compose.onNodeWithText("On Sep 14, 2005, at tach 2803.0.").assertIsDisplayed()
        compose.onNodeWithTag("ask-allowance").assertTextContains("11 of 30 questions left today.")
        compose.onNodeWithTag("cite-e1").performClick()
        assertEquals(SearchTarget.Page("page-e1"), opened.single())
        assertEquals(Landing(Destination.Logbooks, "$BOOKS_PAGE/page-e1"), searchLanding(opened.single()))
        assertEquals(listOf("When was the engine overhauled?"), asked)
    }

    @Test
    fun theCapIsSaidInWordsWithWhatIsLeft() {
        val vm = model(failAsk = true)
        compose.setContent { MyTailLogTheme(dark = false) { SearchAskScreen(vm, "N734DM", online = true, onOpen = {}, onClose = {}) } }
        compose.onNodeWithTag("search-field").performTextInput("Last annual?")
        compose.onNodeWithTag("ask-row").performClick()
        compose.waitUntil(3_000) { vm.ui.value.error != null }
        compose.onNodeWithText("30 of 30 questions asked in the last 24 hours. Search still works.").assertIsDisplayed()
        compose.onNodeWithTag("ask-allowance").assertTextContains("0 of 30 questions left today.")
    }

    @Test
    fun whenSignalComesBackTheAllowanceShowsWithoutReopening() {
        val vm = model()
        val online = androidx.compose.runtime.mutableStateOf(false)
        compose.setContent { MyTailLogTheme(dark = false) { SearchAskScreen(vm, "N734DM", online = online.value, onOpen = {}, onClose = {}) } }
        compose.onNodeWithTag("ask-allowance").assertTextContains("Asking needs signal. Search still works on this phone.")
        assertEquals(null, vm.ui.value.allowance)
        online.value = true
        compose.waitUntil(3_000) { vm.ui.value.allowance != null }
        compose.onNodeWithTag("ask-allowance").assertTextContains("12 of 30 questions left today.")
    }

    @Test
    fun ctrlKOpensSearch() {
        assertEquals(KeyCommand.Search, keyCommand(KeyEvent.KEYCODE_K, ctrl = true, shift = false))
        assertEquals(null, keyCommand(KeyEvent.KEYCODE_K, ctrl = false, shift = false)) // typing k is just k
    }
}
