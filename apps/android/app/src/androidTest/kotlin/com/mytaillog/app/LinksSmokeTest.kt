package com.mytaillog.app

import android.content.Intent
import android.net.Uri
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * REL-02: the manifest's link filters on a real device (05 §5.5, §8.4). The route table itself is unit-tested
 * (AppLinksTest); this checks that Android hands those links to MainActivity and that a link cold-starts it.
 */
@RunWith(AndroidJUnit4::class)
class LinksSmokeTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    private fun handlers(uri: String): List<String> {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(uri)).addCategory(Intent.CATEGORY_BROWSABLE).setPackage(context.packageName)
        return context.packageManager.queryIntentActivities(intent, 0).map { it.activityInfo.name }
    }

    @Test
    fun appLinksEmailLinksAndTheOAuthReturnOpenMainActivity() {
        for (uri in listOf(
            appLink("demo", "plan"),
            "https://mytaillog.com/app/a/demo/squawk/new",
            "https://mytaillog.com/app/auth/callback?code=fixture",
            "com.mytaillog.app://auth/callback?code=fixture",
        )) {
            assertEquals(uri, listOf(MainActivity::class.java.name), handlers(uri))
        }
    }

    @Test
    fun theWebsiteAndOtherHostsStayInTheBrowser() {
        for (uri in listOf("https://mytaillog.com/pricing", "https://mytaillog.com/aircraft/demo", "https://example.com/app/a/demo")) {
            assertTrue(uri, handlers(uri).isEmpty())
        }
    }

    @Test
    fun aWidgetLinkColdStartsTheApp() {
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(appLink("demo", "plan")), context, MainActivity::class.java)
        ActivityScenario.launch<MainActivity>(intent).use { scenario ->
            scenario.moveToState(Lifecycle.State.RESUMED)
            scenario.onActivity { assertFalse(it.isFinishing) }
        }
    }
}
