package com.mytaillog.app

import android.content.Context
import android.content.SharedPreferences
import com.android.installreferrer.api.InstallReferrerClient
import com.android.installreferrer.api.InstallReferrerStateListener
import com.mytaillog.core.api.ApiHttpException
import com.mytaillog.core.api.StoreCampaign
import com.mytaillog.core.api.parsePlayReferrer
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlin.coroutines.resume

// GRO-12: the campaign of the Play link this install came from (utm_source, utm_medium, utm_campaign), sent once after
// the first sign-in to profile.signup_source, the field the web's first-touch tags fill. Google's install referrer
// library asks the Play Store for the referrer string of this install; it is not an analytics or ads SDK and reads no
// device identifier. The server keeps it only for an account under a day old whose source is still empty.

/** Whether this install has finished with its referrer: sent, refused, or found to have none. */
interface InstallSourceMarker {
    val done: Boolean
    fun markDone()
}

class PrefsInstallSourceMarker(private val prefs: SharedPreferences) : InstallSourceMarker {
    override val done: Boolean get() = prefs.getBoolean(KEY, false)
    override fun markDone() { prefs.edit().putBoolean(KEY, true).apply() }
    private companion object { const val KEY = "install_source_done" }
}

/** What reading the referrer came to. [Unavailable] (no Play Store, a service error) is final; [Retry] is not. */
sealed interface Referrer {
    data class Found(val text: String?) : Referrer
    data object Unavailable : Referrer
    data object Retry : Referrer
}

/**
 * Reads the referrer once and sends it once, then never again on this install. A transport failure or a Play
 * service that is momentarily unreachable leaves it to the next sign-in or launch; a refusal (4xx) is final, so a
 * malformed tag can't make the phone ask on every launch.
 */
class InstallSourceSync(
    private val marker: InstallSourceMarker,
    private val readReferrer: suspend () -> Referrer,
    private val send: suspend (StoreCampaign) -> Unit,
) {
    private val lock = Mutex()

    /** True when this call finished the job (sent or found nothing to send). */
    suspend fun sendOnce(): Boolean = lock.withLock {
        if (marker.done) return@withLock false
        val read = try {
            readReferrer()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            Referrer.Retry
        }
        val campaign = when (val r = read) {
            Referrer.Retry -> return@withLock false
            Referrer.Unavailable -> { marker.markDone(); return@withLock true }
            is Referrer.Found -> parsePlayReferrer(r.text) ?: run { marker.markDone(); return@withLock true }
        }
        try {
            send(campaign)
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiHttpException) {
            if (e.status in 400..499 && e.status != 401 && e.status != 408 && e.status != 429) marker.markDone()
            return@withLock false
        } catch (_: Exception) {
            return@withLock false // offline: the next sign-in or launch tries again
        }
        marker.markDone()
        true
    }
}

/** The Play install referrer for this install, through Google's install referrer library (one bind, then closed). */
suspend fun readPlayReferrer(context: Context): Referrer = suspendCancellableCoroutine { cont ->
    val client = InstallReferrerClient.newBuilder(context.applicationContext).build()
    fun finish(r: Referrer) {
        runCatching { client.endConnection() }
        if (cont.isActive) cont.resume(r)
    }
    cont.invokeOnCancellation { runCatching { client.endConnection() } }
    try {
        client.startConnection(object : InstallReferrerStateListener {
            override fun onInstallReferrerSetupFinished(code: Int) {
                finish(
                    when (code) {
                        InstallReferrerClient.InstallReferrerResponse.OK ->
                            runCatching { Referrer.Found(client.installReferrer.installReferrer) }.getOrDefault(Referrer.Retry)
                        InstallReferrerClient.InstallReferrerResponse.FEATURE_NOT_SUPPORTED,
                        InstallReferrerClient.InstallReferrerResponse.DEVELOPER_ERROR -> Referrer.Unavailable
                        else -> Referrer.Retry // SERVICE_UNAVAILABLE, SERVICE_DISCONNECTED, PERMISSION_ERROR
                    },
                )
            }

            override fun onInstallReferrerServiceDisconnected() = finish(Referrer.Retry)
        })
    } catch (_: Exception) {
        finish(Referrer.Unavailable) // no Play Store on this device
    }
}
