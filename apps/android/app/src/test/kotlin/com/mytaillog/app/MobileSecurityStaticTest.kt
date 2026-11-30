package com.mytaillog.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

/**
 * PEN-03 static checks on the shipped manifest, resources and sources, so a regression fails here instead of in a
 * store build or a pen test. Gradle runs unit tests from the module directory (apps/android/app).
 */
class MobileSecurityStaticTest {
    private val androidNs = "http://schemas.android.com/apk/res/android"
    private val main = File("src/main")

    private fun xml(path: String): Element = DocumentBuilderFactory.newInstance().apply { isNamespaceAware = true }
        .newDocumentBuilder().parse(File(main, path)).documentElement

    private fun Element.children(tag: String): List<Element> {
        val nodes = getElementsByTagName(tag)
        return (0 until nodes.length).map { nodes.item(it) as Element }
    }

    private fun Element.attr(name: String): String? = getAttributeNS(androidNs, name).ifEmpty { null }

    private val manifest by lazy { xml("AndroidManifest.xml") }
    private val application by lazy { manifest.children("application").single() }

    @Test
    fun nothingIsBackedUpOrDebuggableOrCleartext() {
        assertEquals("false", application.attr("allowBackup"))
        assertEquals("false", application.attr("fullBackupContent"))
        assertEquals("@xml/data_extraction_rules", application.attr("dataExtractionRules"))
        assertEquals(null, application.attr("debuggable"))
        assertEquals(null, application.attr("usesCleartextTraffic"))
        // No network security config: targetSdk 28+ refuses cleartext and trusts only system CAs, which is what we want.
        assertEquals(null, application.attr("networkSecurityConfig"))
    }

    @Test
    fun cloudBackupAndDeviceTransferExcludeEveryDomain() {
        val rules = xml("res/xml/data_extraction_rules.xml")
        val domains = listOf("root", "file", "database", "sharedpref", "external", "device_root", "device_file", "device_database", "device_sharedpref")
        for (section in listOf("cloud-backup", "device-transfer")) {
            val s = rules.children(section).single()
            assertTrue("$section includes nothing", s.children("include").isEmpty())
            val excluded = s.children("exclude").filter { it.getAttribute("path") == "." }.map { it.getAttribute("domain") }.toSet()
            assertEquals(section, domains.toSet(), excluded)
        }
    }

    @Test
    fun onlyTheLauncherActivityAndTheWidgetsAreExported() {
        val components = listOf("activity", "activity-alias", "service", "receiver", "provider").flatMap { application.children(it) }
        val exported = components.filter { it.attr("exported") == "true" }.map { it.attr("name") }.toSet()
        assertEquals(setOf(".MainActivity", ".LineAheadReceiver", ".NextItemReceiver"), exported)
        // Every component states it, so a new intent filter can't export one by default.
        // (WorkManager's foreground service is only merged here; the library declares it unexported.)
        components.filter { it.getAttributeNS("http://schemas.android.com/tools", "node") != "merge" }.forEach {
            assertTrue("${it.attr("name")} says whether it is exported", it.attr("exported") != null)
        }
    }

    @Test
    fun widgetReceiverFiltersDeclareOnlyTheSystemsUpdateBroadcast() {
        // Exported receivers still take explicit broadcasts with any action; Glance's onReceive only re-renders the widget.
        // Unexported receivers (the notification actions) take only this app's own explicit intents.
        for (r in application.children("receiver").filter { it.attr("exported") == "true" }) {
            val actions = r.children("action").map { it.attr("name") }
            assertEquals(r.attr("name"), listOf("android.appwidget.action.APPWIDGET_UPDATE"), actions)
            assertTrue(r.children("data").isEmpty())
        }
    }

    @Test
    fun theCustomSchemeIsOnlyTheSignInReturnAndHttpsLinksAreVerified() {
        val activity = application.children("activity").single { it.attr("name") == ".MainActivity" }
        val views = activity.children("intent-filter").filter { f -> f.children("action").any { it.attr("name") == "android.intent.action.VIEW" } }
        for (f in views) {
            for (d in f.children("data")) {
                when (d.attr("scheme")) {
                    "com.mytaillog.app" -> {
                        assertEquals("auth", d.attr("host"))
                        assertEquals("/callback", d.attr("path"))
                    }
                    "https" -> {
                        assertEquals("mytaillog.com", d.attr("host"))
                        assertEquals("true", f.attr("autoVerify"))
                    }
                    else -> throw AssertionError("unexpected link scheme ${d.attr("scheme")}")
                }
            }
        }
    }

    @Test
    fun theFileProviderIsPrivateAndSharesOnlyTheShareCache() {
        val provider = application.children("provider").single()
        assertEquals("false", provider.attr("exported"))
        val paths = xml("res/xml/share_paths.xml")
        val entries = (0 until paths.childNodes.length).map { paths.childNodes.item(it) }.filterIsInstance<Element>()
        assertEquals(listOf("cache-path"), entries.map { it.tagName })
        assertEquals("$SHARE_CACHE_DIR/", entries.single().getAttribute("path"))
    }

    private val sources by lazy { File(main, "kotlin").walkTopDown().filter { it.extension == "kt" }.toList() }

    @Test
    fun copiesGoThroughTheClipboardHelpers() {
        val offenders = sources.filter { it.name != "Clipboard.kt" }
            .filter { f -> f.readText().let { "setPrimaryClip(" in it || "LocalClipboardManager" in it || "LocalClipboard.current" in it } }
            .map { it.name }
        assertEquals("copy with copyPlain or copySecretLink (Clipboard.kt)", emptyList<String>(), offenders)
    }

    @Test
    fun nothingWritesToLogcat() {
        // 05 §25-26: tokens and record text never reach logs. There is no logging today; add it only with redaction.
        val logCall = Regex("""\bLog\.[vdiwe]\(|\bprintln\(|printStackTrace\(""")
        val offenders = sources.filter { logCall.containsMatchIn(it.readText()) }.map { it.name }
        assertEquals(emptyList<String>(), offenders)
        assertFalse(sources.isEmpty())
    }

    @Test
    fun releaseBuildsRefuseNonHttpsBackends() {
        // preReleaseBuild is not run by debug CI, so keep its TLS check from being dropped (05 §26).
        val gradle = File("build.gradle.kts").readText()
        val task = gradle.substringAfter("tasks.matching { it.name == \"preReleaseBuild\" }", "")
        assertTrue("preReleaseBuild check exists", task.isNotEmpty())
        assertTrue(Regex("""url\.get\(\)\.startsWith\("https://"\)""").containsMatchIn(task))
        assertTrue(Regex("""api\.get\(\)\.startsWith\("https://"\)""").containsMatchIn(task))
    }
}
