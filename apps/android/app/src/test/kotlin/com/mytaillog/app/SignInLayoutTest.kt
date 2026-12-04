package com.mytaillog.app

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import com.mytaillog.design.MyTailLogTheme
import io.ktor.http.HttpStatusCode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SignInLayoutTest {
    @get:Rule val compose = createComposeRule()

    @Test @Config(qualifiers = "w390dp-h844dp-port")
    fun phonePortraitShowsTheCompleteIntroduction() = checkLayout()

    @Test @Config(qualifiers = "w891dp-h411dp-land")
    fun phoneLandscapeKeepsTheIntroductionAndFormSeparate() = checkLayout(compact = true)

    @Test @Config(qualifiers = "w800dp-h1280dp-port")
    fun tabletPortraitKeepsPasswordSignInReachable() = checkLayout()

    @Test @Config(qualifiers = "w1280dp-h800dp-land")
    fun tabletLandscapeKeepsPasswordSignInReachable() = checkLayout()

    @Test @Config(qualifiers = "w390dp-h844dp-port")
    fun largerTextDoesNotTruncateTheIntroduction() = checkLayout(fontScale = 1.3f)

    @Test fun emailSignupRequiresAnAffirmativePermissionChoice() {
        val account = Account(authApi(HttpStatusCode.OK), SessionStore(RuntimeEnvironment.getApplication()))
        val model = SignInModel(account)
        model.email = "new@example.test"
        model.name = "New pilot"
        model.password = "long-enough-password"
        org.junit.Assert.assertFalse(model.canSignUp)
        model.aiAgreed = true
        assertTrue(model.canSignUp)
        model.aiAgreed = false
        org.junit.Assert.assertFalse(model.canSignUp)
    }

    private fun checkLayout(fontScale: Float = 1f, compact: Boolean = false) {
        val context = RuntimeEnvironment.getApplication()
        val account = Account(authApi(HttpStatusCode.OK), SessionStore(context))
        compose.setContent {
            val density = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density.density, fontScale)) {
                MyTailLogTheme(dark = false) { SignInScreen(account) }
            }
        }
        val intro = compose.onNodeWithText(context.getString(R.string.auth_lede))
        val layouts = mutableListOf<TextLayoutResult>()
        intro.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layouts) }
        val layout = layouts.single()
        assertEquals("The introduction is truncated", layout.layoutInput.text.length, layout.getLineEnd(layout.lineCount - 1, visibleEnd = true))
        // Paragraphs can reserve more width than Text needs; check the visible lines instead.
        assertTrue("The introduction is clipped", (0 until layout.lineCount).all {
            layout.getLineBottom(it) <= layout.size.height + 1f && layout.getLineRight(it) <= layout.size.width + 1f
        })
        val firstButton = compose.onNodeWithText(context.getString(R.string.auth_apple)).getUnclippedBoundsInRoot()
        assertTrue("The form covers the introduction", intro.getUnclippedBoundsInRoot().bottom <= firstButton.top)
        val viewport = compose.onRoot().getUnclippedBoundsInRoot()
        if (compact) assertTrue("The header crowds out landscape sign-in", firstButton.top < (viewport.bottom - viewport.top) / 2f)
        compose.onNodeWithText(context.getString(R.string.auth_use_password)).performScrollTo().performClick()
        compose.onNodeWithText(context.getString(R.string.auth_password_label)).performScrollTo().assertIsDisplayed()
    }
}
