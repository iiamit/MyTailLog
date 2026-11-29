package com.mytaillog.app

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.mytaillog.core.api.AccountApi
import com.mytaillog.core.api.DeletionOutcome
import com.mytaillog.core.api.SUPPORT_EMAIL
import com.mytaillog.design.ButtonKind
import com.mytaillog.design.DButton
import com.mytaillog.design.GroupHeader
import com.mytaillog.design.MyTailLogTheme
import com.mytaillog.design.PhoneRow
import com.mytaillog.design.Tokens
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * What M-SYS-02 needs from the app. MainActivity builds it from the signed-in session; tests pass fakes, so no row
 * reaches the network on its own.
 */
class SettingsHost(
    val email: String?,
    /** "2.0.0 (106)". */
    val appVersion: String,
    val store: OfflineStore?,
    val settings: AppSettings,
    /** The account's sign-in methods as GoTrue names them ("email", "google", "apple"). */
    val signInMethods: suspend () -> List<String>,
    /** POST /api/account/delete; the phone wipes only after [DeletionOutcome.Deleted]. */
    val deleteAccount: suspend () -> DeletionOutcome,
    /** The account is gone on the server: forget the session and wipe this phone's copy, as sign-out does. */
    val onDeleted: () -> Unit,
    val onSignOut: () -> Unit,
    val syncNow: () -> Unit,
    /** Opens a page of mytaillog.com ("/help") in the browser. */
    val openWeb: (String) -> Unit,
)

private fun methodName(m: String) = when (m) {
    "email" -> "Email"
    "google" -> "Google"
    "apple" -> "Apple"
    else -> m.replaceFirstChar { it.uppercase() }
}

/**
 * M-SYS-02 Settings (06), the rows this build supports: Account and its sign-in methods (read-only; connecting another
 * is done on the website), Appearance, On this phone (storage, clear the cache, the cache limit), Sync (Sync now,
 * Rebuild from the server), Help, About and diagnostics, then Sign out and Delete my account. Notifications and
 * Reminders sit above it in the same screen (NotifyRows).
 */
@Composable
fun SettingsContent(host: SettingsHost, unsent: Long) {
    val c = MyTailLogTheme.colors
    val context = LocalContext.current
    val resources = LocalResources.current
    val scope = rememberCoroutineScope()
    val sync = host.store?.sync?.collectAsStateWithLifecycle()?.value ?: SyncState()
    val appearance by host.settings.appearance.collectAsStateWithLifecycle()
    val ceiling by host.settings.cacheCeiling.collectAsStateWithLifecycle()
    var methods by remember { mutableStateOf<List<String>?>(null) }
    var storage by remember { mutableStateOf<Pair<Long, Long>?>(null) }
    var storageNote by remember { mutableStateOf<String?>(null) }
    var syncNote by remember { mutableStateOf<String?>(null) }
    var rebuilding by remember { mutableStateOf(false) }
    var askRebuild by rememberSaveable { mutableStateOf(false) }
    var licences by rememberSaveable { mutableStateOf(false) }
    var copied by remember { mutableStateOf(false) }
    var deleting by rememberSaveable { mutableStateOf(false) }

    LaunchedEffect(host) {
        methods = try { host.signInMethods() } catch (e: CancellationException) { throw e } catch (_: Exception) { emptyList() }
    }
    LaunchedEffect(host.store, sync.version) { storage = host.store?.let { s -> withContext(Dispatchers.IO) { s.storage() } } }

    Column(Modifier.fillMaxWidth()) {
        // --- Account -----------------------------------------------------------------------------------------
        GroupHeader(stringResource(R.string.settings_account))
        host.email?.let { Lede(stringResource(R.string.settings_signed_in_as, it), Modifier.padding(top = Tokens.Space.s2)) }
        methods?.takeIf { it.isNotEmpty() }?.let { m ->
            Note(stringResource(R.string.settings_sign_in_methods, m.joinToString(", ", transform = ::methodName)), Modifier.padding(top = Tokens.Space.s1))
        }
        Note(stringResource(R.string.settings_connect_on_web), Modifier.padding(top = Tokens.Space.s1))

        // --- Appearance (M6.5) -------------------------------------------------------------------------------
        GroupHeader(stringResource(R.string.settings_appearance))
        Segmented(
            listOf(stringResource(R.string.settings_match_system), stringResource(R.string.settings_light), stringResource(R.string.settings_dark)),
            Appearance.entries.indexOf(appearance),
            Modifier.padding(top = Tokens.Space.s2),
        ) { host.settings.setAppearance(Appearance.entries[it]) }
        Note(stringResource(R.string.settings_appearance_hint))

        // --- On this phone -----------------------------------------------------------------------------------
        if (host.store != null) {
            GroupHeader(stringResource(R.string.settings_on_this_phone))
            storage?.let { (total, cached) -> Lede(stringResource(R.string.settings_storage, storageText(total), storageText(cached)), Modifier.padding(top = Tokens.Space.s2)) }
            DButton(stringResource(R.string.settings_clear_cache), {
                scope.launch {
                    val freed = withContext(Dispatchers.IO) { host.store.clearCachedPages() }
                    storage = withContext(Dispatchers.IO) { host.store.storage() }
                    storageNote = resources.getString(R.string.settings_cleared, storageText(freed))
                }
            }, kind = ButtonKind.Secondary, modifier = Modifier.padding(top = Tokens.Space.s2))
            storageNote?.let { Note(it) }
            Choice(
                stringResource(R.string.settings_cache_limit),
                CacheCeiling.entries.map { it.name to ceilingText(it) },
                ceiling.name,
            ) { name ->
                val chosen = CacheCeiling.valueOf(name)
                host.settings.setCacheCeiling(chosen) // passes the limit on to the page image cache
                scope.launch(Dispatchers.IO) { host.store.trimCache() }
            }

            // --- Sync --------------------------------------------------------------------------------------------
            GroupHeader(stringResource(R.string.settings_sync))
            Lede(syncLine(sync, unsent), Modifier.padding(top = Tokens.Space.s2))
            sync.updateRequired?.let { Note(stringResource(R.string.update_required_note), alarm = true) }
            DButton(stringResource(R.string.keys_sync), host.syncNow, kind = ButtonKind.Secondary, enabled = sync.online && !sync.syncing, modifier = Modifier.padding(top = Tokens.Space.s2))
            DButton(
                stringResource(R.string.settings_rebuild), { askRebuild = true }, kind = ButtonKind.Secondary,
                enabled = sync.online && !rebuilding && sync.updateRequired == null, busyText = if (rebuilding) stringResource(R.string.settings_rebuilding) else null,
                modifier = Modifier.padding(top = Tokens.Space.s2),
            )
            Note(stringResource(when {
                sync.updateRequired != null -> R.string.settings_rebuild_gated
                sync.online -> R.string.settings_rebuild_hint
                else -> R.string.settings_rebuild_offline
            }))
            syncNote?.let { Note(it) }
        }

        // --- Help and About ----------------------------------------------------------------------------------
        GroupHeader(stringResource(R.string.settings_help))
        PhoneRow(stringResource(R.string.settings_help_docs), { host.openWeb("/help") })
        PhoneRow(stringResource(R.string.settings_whats_new), { host.openWeb("/whats-new") })
        PhoneRow(stringResource(R.string.settings_privacy), { host.openWeb("/privacy") })
        PhoneRow(stringResource(R.string.settings_licences), { licences = !licences })
        if (licences) Licences()

        GroupHeader(stringResource(R.string.settings_diagnostics))
        Lede(stringResource(R.string.settings_version, host.appVersion), Modifier.padding(top = Tokens.Space.s2))
        Note(stringResource(R.string.settings_device, Build.VERSION.RELEASE ?: "", Build.VERSION.SDK_INT))
        DButton(stringResource(R.string.settings_copy_diagnostics), {
            val text = diagnostics(host.appVersion, sync, unsent, storage)
            context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText("MyTailLog diagnostics", text))
            copied = true
        }, kind = ButtonKind.Secondary, modifier = Modifier.padding(top = Tokens.Space.s2))
        if (copied) Note(stringResource(R.string.settings_copied))

        // --- Leave -------------------------------------------------------------------------------------------
        Box(Modifier.padding(top = Tokens.Space.s4)) { AccountSettings(null, host.onSignOut, unsent) }
        TextButton(
            onClick = { deleting = true },
            colors = ButtonDefaults.textButtonColors(contentColor = c.alarmText),
            contentPadding = PaddingValues(0.dp),
            modifier = Modifier.heightIn(min = 48.dp),
        ) { Text(stringResource(R.string.delete_account), style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight(700))) }
    }

    if (askRebuild) Confirm(
        stringResource(R.string.settings_rebuild_title), stringResource(R.string.settings_rebuild_hint), stringResource(R.string.settings_rebuild_confirm),
        onConfirm = {
            val store = host.store ?: return@Confirm
            rebuilding = true
            scope.launch {
                syncNote = try {
                    store.rebuild()
                    // The server's first page can raise the gate: nothing on this phone was dropped.
                    if (store.sync.value.updateRequired != null) resources.getString(R.string.settings_rebuild_gated)
                    else resources.getString(R.string.settings_rebuilt)
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    resources.getString(R.string.settings_rebuild_failed)
                } finally {
                    rebuilding = false
                }
            }
        },
        onDismiss = { askRebuild = false }, alarm = false,
    )
    if (deleting) DeleteAccountSheet(host, unsent, sync.online) { deleting = false }
}

@Composable
private fun ceilingText(c: CacheCeiling) = when (c) {
    CacheCeiling.MB500 -> "500 MB"
    CacheCeiling.GB1 -> "1 GB"
    CacheCeiling.GB2 -> "2 GB"
    CacheCeiling.None -> stringResource(R.string.settings_no_limit)
}

@Composable
private fun syncLine(s: SyncState, unsent: Long): String {
    val last = s.lastSync?.let { stringResource(R.string.settings_last_synced, syncTime(it)) } ?: stringResource(R.string.settings_never_synced)
    val waiting = if (unsent > 0) pluralStringResource(R.plurals.settings_waiting, unsent.toInt(), unsent.toInt()) else stringResource(R.string.settings_nothing_waiting)
    return "$last · $waiting"
}

private fun syncTime(ms: Long): String =
    Instant.ofEpochMilli(ms).atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofPattern("MMM d, h:mm a", Locale.US))

/** What "Copy diagnostics" puts on the clipboard: the build, the phone and the sync state. No email, ids or records. */
fun diagnostics(appVersion: String, s: SyncState, unsent: Long, storage: Pair<Long, Long>?, device: String = "Android ${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT}), ${Build.MANUFACTURER} ${Build.MODEL}"): String = listOf(
    "MyTailLog $appVersion",
    device,
    "Last synced: ${s.lastSync?.let { Instant.ofEpochMilli(it).toString() } ?: "never"}",
    "Online: ${if (s.online) "yes" else "no"}; syncing: ${if (s.syncing) "yes" else "no"}; last sync failed: ${if (s.failed) "yes" else "no"}",
    "Waiting: $unsent; to decide: ${s.conflicts}; not saved: ${s.refused}; pages that gave up: ${s.failedPages}",
    "Update required: ${s.updateRequired ?: "no"}",
    "Storage: ${storage?.let { "${storageText(it.first)}, cache ${storageText(it.second)}" } ?: "unknown"}",
).joinToString("\n")

/** Open-source notices for what ships in the app. */
@Composable
private fun Licences() {
    Column(Modifier.padding(vertical = Tokens.Space.s2), verticalArrangement = Arrangement.spacedBy(Tokens.Space.s1)) {
        listOf(
            "Libre Franklin and Literata fonts: SIL Open Font License 1.1",
            "Lucide icons: ISC License",
            "Kotlin, kotlinx.coroutines, kotlinx.serialization, Ktor: Apache License 2.0",
            "SQLDelight: Apache License 2.0",
            "AndroidX, Jetpack Compose, CameraX, WorkManager, Glance: Apache License 2.0",
            "ZXing: Apache License 2.0",
            "Tink: Apache License 2.0",
            "Google ML Kit and Firebase Cloud Messaging: Google APIs Terms of Service",
        ).forEach { Note(it) }
    }
}

/**
 * Settings › Delete my account (05 §8.6, App Store 5.1.1(v), Google Play's account-deletion rule): what goes, the
 * unsent-work guard (sync first, or accept that it goes too), online only, type "delete", then
 * POST /api/account/delete. Only a 2xx wipes the phone; every failure says nothing was deleted.
 */
@Composable
fun DeleteAccountSheet(host: SettingsHost, unsent: Long, online: Boolean, onDismiss: () -> Unit) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val resources = LocalResources.current
    var typed by rememberSaveable { mutableStateOf("") }
    var acceptLoss by rememberSaveable { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var needsSupport by remember { mutableStateOf(false) }
    val guarded = unsent > 0 && !acceptLoss
    Sheet(stringResource(R.string.delete_title), { if (!busy) onDismiss() }, full = true) {
        Lede(stringResource(R.string.delete_body))
        if (guarded) Well(alarm = true) {
            Text(pluralStringResource(R.plurals.delete_unsent, unsent.toInt(), unsent.toInt()), color = MyTailLogTheme.colors.onAlarmBg, style = MaterialTheme.typography.bodyMedium)
            DButton(stringResource(R.string.keys_sync), host.syncNow, kind = ButtonKind.Secondary, enabled = online)
            DButton(stringResource(R.string.delete_them_too), { acceptLoss = true }, kind = ButtonKind.Secondary)
        }
        if (!online) Note(stringResource(R.string.delete_offline), Modifier.padding(top = Tokens.Space.s2), alarm = true)
        Field(stringResource(R.string.delete_type), typed, { typed = it; error = null })
        error?.let { Note(it, alarm = true) }
        if (needsSupport) DButton(stringResource(R.string.delete_email_support), { emailSupport(context) }, kind = ButtonKind.Secondary)
        DButton(
            stringResource(R.string.delete_account),
            {
                busy = true
                error = null
                needsSupport = false
                scope.launch {
                    val outcome = host.deleteAccount()
                    busy = false
                    when (outcome) {
                        DeletionOutcome.Deleted -> { onDismiss(); host.onDeleted() }
                        DeletionOutcome.NoSignal -> error = resources.getString(R.string.delete_failed_offline)
                        DeletionOutcome.SignedOut -> error = resources.getString(R.string.delete_failed_signed_out)
                        DeletionOutcome.NeedsSupport -> { error = resources.getString(R.string.delete_needs_support); needsSupport = true }
                        DeletionOutcome.Refused, DeletionOutcome.ServerError -> error = resources.getString(R.string.delete_failed)
                    }
                }
            },
            enabled = online && !guarded && AccountApi.confirms(typed),
            busyText = if (busy) stringResource(R.string.delete_deleting) else null,
            modifier = Modifier.padding(top = Tokens.Space.s2),
        )
        DButton(stringResource(R.string.delete_keep), { if (!busy) onDismiss() }, kind = ButtonKind.Quiet)
    }
}

/**
 * The minAppVersion gate (05 §6.8, NAT-06): a blocking screen over the app while this build is older than the server
 * allows. Sync waits; "Keep working offline" lets the owner read and write, and their changes stay queued.
 */
@Composable
fun UpdateGate(onUpdate: () -> Unit, onKeepOffline: () -> Unit) {
    val c = MyTailLogTheme.colors
    Dialog(onDismissRequest = {}, properties = DialogProperties(dismissOnBackPress = false, dismissOnClickOutside = false, usePlatformDefaultWidth = false)) {
        Box(Modifier.fillMaxSize().background(c.leaf).verticalScroll(rememberScrollState()).padding(Tokens.Space.s6), contentAlignment = Alignment.Center) {
            Column(Modifier.widthIn(max = 480.dp), verticalArrangement = Arrangement.spacedBy(Tokens.Space.s3)) {
                Text(stringResource(R.string.update_title), color = c.ink, style = MaterialTheme.typography.headlineSmall, modifier = Modifier.semantics { heading() })
                Lede(stringResource(R.string.update_body))
                DButton(stringResource(R.string.update_open_store), onUpdate)
                DButton(stringResource(R.string.update_keep_offline), onKeepOffline, kind = ButtonKind.Secondary)
            }
        }
    }
}

/** A mail to support for an account the app can't delete (409 signed_entries). */
private fun emailSupport(context: Context) {
    val mail = android.content.Intent(android.content.Intent.ACTION_SENDTO, android.net.Uri.parse("mailto:$SUPPORT_EMAIL"))
        .putExtra(android.content.Intent.EXTRA_SUBJECT, "Delete my MyTailLog account")
    runCatching { context.startActivity(mail.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) }
}

/** The store page for this app, in the Play Store app when there is one. */
fun openStoreListing(context: Context) {
    val market = android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse("market://details?id=${context.packageName}"))
    val web = android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse("https://play.google.com/store/apps/details?id=${context.packageName}"))
    runCatching { context.startActivity(market.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) }
        .recoverCatching { context.startActivity(web.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) }
}
