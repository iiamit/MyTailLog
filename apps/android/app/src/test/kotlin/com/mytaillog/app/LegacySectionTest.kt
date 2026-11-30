package com.mytaillog.app

import androidx.compose.foundation.layout.Column
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.mytaillog.core.sync.LegacyOwner
import com.mytaillog.design.MyTailLogTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** 05 §29.3 step 2: upload is offered only for the account whose session the previous version kept. */
@RunWith(RobolectricTestRunner::class)
@Config(qualifiers = "w411dp-h891dp")
class LegacySectionTest {
    @get:Rule val compose = createComposeRule()

    private val calls = mutableListOf<String>()

    private fun show(owner: LegacyOwner) = compose.setContent {
        MyTailLogTheme(dark = false) {
            Column {
                LegacySection("3 changes from the previous version are on this phone.", owner, canImport = true, busy = false,
                    onKeep = { calls += "keep" }, onUpload = { calls += "upload" }, onDelete = { calls += "delete" })
            }
        }
    }

    @Test
    fun anotherAccountsWorkOffersOnlyKeepAndDelete() {
        show(LegacyOwner.Other)
        compose.onNodeWithText("Upload them").assertDoesNotExist()
        compose.onNodeWithText("a different account was signed in", substring = true).assertExists()
        compose.onNodeWithText("Keep them for now").performClick()
        compose.onNodeWithText("Delete them").performClick()
        assertEquals(listOf("keep", "delete"), calls)
    }

    @Test
    fun anUnknownAccountOffersOnlyKeepAndDelete() {
        show(LegacyOwner.Unknown)
        compose.onNodeWithText("Upload them").assertDoesNotExist()
        compose.onNodeWithText("can't tell which account", substring = true).assertExists()
        compose.onNodeWithText("Keep them for now").assertExists()
    }

    @Test
    fun theSameAccountMayUpload() {
        show(LegacyOwner.Same)
        compose.onNodeWithText("Keep them for now").assertDoesNotExist()
        compose.onNodeWithText("Upload them").performClick()
        assertEquals(listOf("upload"), calls)
    }
}
