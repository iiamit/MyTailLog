package com.mytaillog.app

import android.graphics.Bitmap
import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.GraphicsMode
import java.io.ByteArrayOutputStream
import java.io.File

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SquawkPhotoTest {
    @get:Rule val tmp = TemporaryFolder()
    private fun image() = ByteArrayOutputStream().also {
        Bitmap.createBitmap(16, 12, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.PNG, 100, it)
    }.toByteArray()

    @Test fun serverOnlyPhotoDownloadsWithBearerAndSurvivesOfflineReopening() = runTest {
        val png = image()
        var calls = 0
        val client = HttpClient(MockEngine { request ->
            calls++
            assertEquals("/api/aircraft/aircraft/squawk-photos/photo", request.url.encodedPath)
            assertEquals("Bearer token", request.headers[HttpHeaders.Authorization])
            respond(png, headers = headersOf(HttpHeaders.ContentType, "image/png"))
        })
        try {
            val api = RecordsApi(client, "https://test.example/", "https://test.supabase.co", "public") { "token" }
            val file = File(tmp.root, "account/squawk_photos/photo.jpg")
            assertFalse(file.exists())
            assertNotNull(cachedSquawkPhoto(file) { api.squawkPhotoFile("aircraft", "photo") })
            assertArrayEquals(png, file.readBytes())
            assertNotNull(cachedSquawkPhoto(file) { error("Offline: must reuse the cache") })
            assertEquals(1, calls)
            assertEquals(listOf("photo.jpg"), file.parentFile!!.list()!!.toList())
        } finally { client.close() }
    }

    @Test fun errorsHtmlAndInvalidImageBytesNeverBecomeCachedPhotos() = runTest {
        for ((status, mime, bytes) in listOf(
            Triple(HttpStatusCode.Forbidden, "image/jpeg", image()),
            Triple(HttpStatusCode.OK, "text/html", "<html>Sign in</html>".toByteArray()),
            Triple(HttpStatusCode.OK, "image/jpeg", "not an image".toByteArray()),
        )) {
            val client = HttpClient(MockEngine { respond(bytes, status, headersOf(HttpHeaders.ContentType, mime)) })
            val file = File(tmp.root, "${status.value}-${mime.substringAfter('/')}.jpg")
            try {
                val api = RecordsApi(client, "https://test.example", "https://test.supabase.co", "public") { "token" }
                try {
                    cachedSquawkPhoto(file) { api.squawkPhotoFile("aircraft", "photo") }
                    fail("Expected a photo failure")
                } catch (_: IllegalStateException) { }
                catch (_: UploadHttpException) { }
                assertFalse(file.exists())
            } finally { client.close() }
        }
    }

    @Test fun localPendingPhotoIsPreservedAndCancellationDoesNotLeaveAFile() = runTest {
        val file = File(tmp.root, "pending.jpg").apply { writeBytes(image()) }
        val before = file.readBytes()
        cachedSquawkPhoto(file) { error("A local pending photo must not require a server row") }
        assertArrayEquals(before, file.readBytes())
        val absent = File(tmp.root, "cancelled.jpg")
        try {
            cachedSquawkPhoto(absent) { throw CancellationException("Left the screen") }
            fail("Expected cancellation")
        } catch (_: CancellationException) { assertFalse(absent.exists()) }
    }
}
