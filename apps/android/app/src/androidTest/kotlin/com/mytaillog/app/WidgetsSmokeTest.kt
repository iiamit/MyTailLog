package com.mytaillog.app

import android.appwidget.AppWidgetManager
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** REL-02: the two home-screen widgets (05 §11) as the launcher's widget picker sees them on a device. */
@RunWith(AndroidJUnit4::class)
class WidgetsSmokeTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val providers get() = AppWidgetManager.getInstance(context).getInstalledProvidersForPackage(context.packageName, null)

    @Test
    fun bothWidgetsAreOfferedToTheLauncher() {
        assertEquals(setOf(LineAheadReceiver::class.java.name, NextItemReceiver::class.java.name),
            providers.map { it.provider.className }.toSet())
    }

    @Test
    fun eachWidgetHasANameAndASize() {
        for (info in providers) {
            val name = info.loadLabel(context.packageManager)
            assertTrue("${info.provider.className} has no name", !name.isNullOrBlank())
            assertTrue("${info.provider.className} has no minimum size", info.minWidth > 0 && info.minHeight > 0)
        }
    }

    @Test
    fun refreshingWithNoWidgetPlacedIsHarmless() = runBlocking { refreshWidgets(context) }
}
