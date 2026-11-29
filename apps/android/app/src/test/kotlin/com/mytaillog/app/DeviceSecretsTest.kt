package com.mytaillog.app

import android.app.Application
import android.content.ClipboardManager
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

/** PEN-03 fixes: link URLs on the clipboard are marked sensitive; sign-out deletes share-sheet copies. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class DeviceSecretsTest {
    @get:Rule val tmp = TemporaryFolder()

    private val app get() = ApplicationProvider.getApplicationContext<Application>()
    private val clipboard get() = app.getSystemService(ClipboardManager::class.java)

    @Test
    fun aRecordRoomLinkIsCopiedAsSensitive() {
        copySecretLink(app, "Record room", "https://mytaillog.com/r/abc")
        val clip = clipboard.primaryClip!!
        assertEquals("https://mytaillog.com/r/abc", clip.getItemAt(0).text.toString())
        assertTrue(clip.description.extras.getBoolean(EXTRA_CLIP_IS_SENSITIVE))
    }

    @Test
    fun plainTextIsNotMarkedSensitive() {
        copyPlain(app, "AD number", "2024-02-11")
        val clip = clipboard.primaryClip!!
        assertEquals("2024-02-11", clip.getItemAt(0).text.toString())
        assertFalse(clip.description.extras?.getBoolean(EXTRA_CLIP_IS_SENSITIVE) ?: false)
    }

    @Test
    fun signOutDeletesTheUsersFilesAndShareCopiesButNotOtherUsers() {
        val files = tmp.newFolder("files")
        val cache = tmp.newFolder("cache")
        File(files, "u1/mirror.db").apply { parentFile!!.mkdirs(); writeText("x") }
        File(files, "u2/mirror.db").apply { parentFile!!.mkdirs(); writeText("y") }
        val shared = File(cache, "$SHARE_CACHE_DIR/Annual packet.pdf").apply { parentFile!!.mkdirs(); writeText("pdf") }

        wipeUserFiles(files, cache, "u1")

        assertFalse(File(files, "u1").exists())
        assertFalse(shared.exists())
        assertTrue(File(files, "u2/mirror.db").exists())
    }
}
