package com.mytaillog.app

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.ui.Alignment
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.stringResource
import com.mytaillog.design.DButton
import com.mytaillog.design.ButtonKind
import com.mytaillog.design.MyTailLogTheme
import com.mytaillog.design.GroupHeader
import com.mytaillog.design.Tokens
import io.ktor.client.HttpClient
import io.ktor.client.request.*
import io.ktor.client.statement.bodyAsText
import io.ktor.http.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.*

data class AiConsentProvider(val id: String, val name: String, val privacyUrl: String)
data class AiConsentStatus(val userId: String, val version: String, val providers: List<AiConsentProvider>, val consented: Boolean, val exempt: Boolean) {
    val allowsAccess get() = exempt || consented
    fun permitsAccess(accountId: String) = userId == accountId && allowsAccess
}

class AiConsentApi(private val http: HttpClient, val baseUrl: String, private val token: suspend () -> String) {
    val revision = MutableStateFlow(0)
    var lastMutation: AiConsentStatus? = null
        private set
    suspend fun status(): AiConsentStatus {
        val response = http.get("${baseUrl.trimEnd('/')}/api/settings/ai-consent") { bearerAuth(token()); header(HttpHeaders.CacheControl, "no-store") }
        if (!response.status.isSuccess()) throw AiConsentHttpException(response.status.value)
        return parseAiConsent(response.bodyAsText())
    }
    suspend fun set(status: AiConsentStatus, granted: Boolean): AiConsentStatus {
        val response = http.put("${baseUrl.trimEnd('/')}/api/settings/ai-consent") {
            bearerAuth(token()); contentType(ContentType.Application.Json)
            setBody(buildJsonObject { put("userId", status.userId); put("version", status.version); put("providers", JsonArray(status.providers.map { JsonPrimitive(it.id) })); put("granted", granted) }.toString())
        }
        check(response.status.isSuccess()) { "Could not update AI permission. Connect and try again." }
        val result = parseAiConsent(response.bodyAsText())
        lastMutation = result
        revision.value++
        return result
    }
}

class AiConsentHttpException(val status: Int) : Exception("Could not check AI permission.")
fun permitsAiOfflineFallback(error: Exception): Boolean = error is java.io.IOException || (error is AiConsentHttpException && error.status >= 500)
fun parseAiConsent(text: String): AiConsentStatus {
    val body = Json.parseToJsonElement(text).jsonObject
    return AiConsentStatus(body.getValue("userId").jsonPrimitive.content, body.getValue("version").jsonPrimitive.content,
        body.getValue("providers").jsonArray.map { value -> value.jsonObject.let { AiConsentProvider(it.getValue("id").jsonPrimitive.content, it.getValue("name").jsonPrimitive.content, it.getValue("privacyUrl").jsonPrimitive.content) } },
        body.getValue("consented").jsonPrimitive.boolean, body.getValue("exempt").jsonPrimitive.boolean)
}

/** Blocks new authenticated accounts before the app opens; existing accounts are explicitly exempt server-side. */
@Composable
fun AiConsentAccess(api: AiConsentApi, userId: String, email: String?, sessions: SessionStore, signOut: suspend () -> Unit): Boolean {
    val resources = LocalResources.current
    val revision by api.revision.collectAsState()
    var confirmSignOut by remember(userId) { mutableStateOf(false) }
    var observedRevision by remember(userId) { mutableIntStateOf(revision) }
    val prefs = LocalContext.current.getSharedPreferences("ai-permission", android.content.Context.MODE_PRIVATE)
    val cacheKey = "access.${api.baseUrl.trimEnd('/')}.$userId"
    var offlineAllowed by remember(userId) { mutableStateOf(false) }
    var status by remember(userId) { mutableStateOf<AiConsentStatus?>(null) }
    var error by remember(userId) { mutableStateOf<String?>(null) }
    var busy by remember(userId) { mutableStateOf(false) }
    var attempt by remember(userId) { mutableIntStateOf(0) }
    val lifecycle = androidx.lifecycle.compose.LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle, userId) {
        val observer = androidx.lifecycle.LifecycleEventObserver { _, event -> if (event == androidx.lifecycle.Lifecycle.Event.ON_RESUME) attempt++ }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
    val scope = rememberCoroutineScope()
    LaunchedEffect(userId, revision, attempt) {
        if (observedRevision != revision) {
            api.lastMutation?.takeIf { it.userId == userId }?.let { status = it; offlineAllowed = false; prefs.edit().putBoolean(cacheKey, it.allowsAccess).apply() }
            observedRevision = revision
        }
        try {
            var current = api.status()
            if (current.userId != userId) throw AiConsentHttpException(403)
            if (!current.allowsAccess && current.version == "2026-12-04" && email != null && sessions.pendingAiSignupEmail.equals(email, ignoreCase = true)) {
                current = api.set(current, true)
                if (current.userId != userId) throw AiConsentHttpException(403)
                sessions.pendingAiSignupEmail = null
            }
            if (current.allowsAccess && email != null && sessions.pendingAiSignupEmail.equals(email, ignoreCase = true)) sessions.pendingAiSignupEmail = null
            status = current; offlineAllowed = false
            prefs.edit().putBoolean(cacheKey, current.allowsAccess).apply()
            error = null
        }
        catch (e: CancellationException) { throw e }
        catch (e: Exception) { offlineAllowed = permitsAiOfflineFallback(e) && prefs.getBoolean(cacheKey, false); if (!permitsAiOfflineFallback(e)) { status = null; prefs.edit().putBoolean(cacheKey, false).apply() }; error = resources.getString(R.string.ai_permission_check_error) }
    }
    if (status?.permitsAccess(userId) == true || offlineAllowed) return true
    Box(Modifier.fillMaxSize().background(MyTailLogTheme.colors.leaf).windowInsetsPadding(WindowInsets.safeDrawing), contentAlignment = Alignment.TopCenter) {
        Column(Modifier.widthIn(max = 680.dp).fillMaxSize().verticalScroll(rememberScrollState()).padding(Tokens.Space.s5), verticalArrangement = Arrangement.spacedBy(Tokens.Space.s3)) {
            GroupHeader(if (status == null) stringResource(R.string.ai_permission_opening) else stringResource(R.string.ai_permission_title))
            if (status != null) Text(stringResource(R.string.ai_permission_setup), color = MyTailLogTheme.colors.ink)
            status?.let { current ->
                AiConsentDisclosure(current)
                DButton(stringResource(R.string.ai_permission_accept), {
                    busy = true
                    scope.launch {
                        try {
                            val updated = api.set(current, true)
                            if (updated.userId != userId) throw AiConsentHttpException(403)
                            status = updated; prefs.edit().putBoolean(cacheKey, status?.allowsAccess == true).apply(); error = null }
                        catch (e: CancellationException) { throw e }
                        catch (e: Exception) { error = e.message }
                        finally { busy = false }
                    }
                }, enabled = !busy)
            }
            if (status == null && error == null) CircularProgressIndicator()
            error?.let { Text(it, color = MyTailLogTheme.colors.ink); DButton(stringResource(R.string.ai_permission_retry), { attempt++ }) }
            val uri = LocalUriHandler.current
            DButton(stringResource(R.string.ai_permission_delete), { uri.openUri("https://mytaillog.com/account-deletion") }, kind = ButtonKind.Quiet)
            DButton(stringResource(R.string.ai_permission_sign_out), { confirmSignOut = true }, enabled = !busy, kind = ButtonKind.Quiet)
            if (confirmSignOut) androidx.compose.material3.AlertDialog(
                onDismissRequest = { confirmSignOut = false },
                title = { Text(stringResource(R.string.ai_permission_sign_out_title)) },
                text = { Text(stringResource(R.string.ai_permission_sign_out_warning)) },
                confirmButton = { DButton(stringResource(R.string.ai_permission_sign_out), { confirmSignOut = false; scope.launch { signOut() } }) },
                dismissButton = { DButton(stringResource(R.string.ai_permission_cancel), { confirmSignOut = false }) },
            )
        }
    }
    return false
}

@Composable
private fun AiConsentDisclosure(status: AiConsentStatus) {
    val uri = LocalUriHandler.current
    Text(stringResource(R.string.ai_permission_disclosure, status.providers.joinToString(" and ") { it.name }), color = MyTailLogTheme.colors.ink)
    status.providers.forEach { provider ->
        if (provider.privacyUrl.startsWith("https://")) DButton(stringResource(R.string.ai_permission_privacy, provider.name), { uri.openUri(provider.privacyUrl) }, kind = ButtonKind.Quiet)
    }
}

@Composable
fun AiConsentSettings(api: AiConsentApi) {
    val resources = LocalResources.current
    var status by remember { mutableStateOf<AiConsentStatus?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var confirmWithdrawal by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    fun update(current: AiConsentStatus, granted: Boolean) {
        busy = true
        scope.launch {
            try { status = api.set(current, granted); error = null }
            catch (e: CancellationException) { throw e }
            catch (e: Exception) { error = e.message }
            finally { busy = false }
        }
    }
    LaunchedEffect(api) { try { status = api.status() } catch (e: CancellationException) { throw e } catch (_: Exception) { error = resources.getString(R.string.ai_permission_review_error) } }
    GroupHeader(stringResource(R.string.ai_permission_settings))
    status?.let { current ->
        Text(if (current.exempt) stringResource(R.string.ai_permission_existing) else if (current.consented) stringResource(R.string.ai_permission_allowed) else stringResource(R.string.ai_permission_off), color = MyTailLogTheme.colors.ink)
        AiConsentDisclosure(current)
        DButton(if (current.allowsAccess) stringResource(R.string.ai_permission_withdraw) else stringResource(R.string.ai_permission_allow), {
            if (current.allowsAccess) confirmWithdrawal = true else update(current, true)
        }, enabled = !busy)
        if (confirmWithdrawal) androidx.compose.material3.AlertDialog(
            onDismissRequest = { confirmWithdrawal = false },
            title = { Text(stringResource(R.string.ai_permission_withdraw_title)) },
            text = { Text(stringResource(R.string.ai_permission_withdraw_warning)) },
            confirmButton = { DButton(stringResource(R.string.ai_permission_withdraw_confirm), { confirmWithdrawal = false; update(current, false) }) },
            dismissButton = { DButton(stringResource(R.string.ai_permission_cancel), { confirmWithdrawal = false }) },
        )
    }
    error?.let { Text(it, color = MyTailLogTheme.colors.ink) }
}
