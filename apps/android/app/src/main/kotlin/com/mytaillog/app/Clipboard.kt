package com.mytaillog.app

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.os.PersistableBundle

// Every copy to the clipboard goes through here (ClipboardGuardTest), so a link that is itself the key is never
// copied like plain text by accident.

/** ClipDescription.EXTRA_IS_SENSITIVE (API 33). Older versions ignore the extra, so the literal key is set everywhere. */
internal const val EXTRA_CLIP_IS_SENSITIVE = "android.content.extra.IS_SENSITIVE"

/** Plain text the owner may paste anywhere: a squawk's words, an AD number, the diagnostics. */
fun copyPlain(context: Context, label: String, text: String) {
    context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText(label, text))
}

/**
 * A record room or mechanic link: anyone holding the URL can open the records, so Android 13+ hides it in the copy
 * preview and keyboards leave it out of their clipboard history.
 */
fun copySecretLink(context: Context, label: String, url: String) {
    context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(secretClip(label, url))
}

internal fun secretClip(label: String, url: String): ClipData = ClipData.newPlainText(label, url).apply {
    description.extras = PersistableBundle().apply { putBoolean(EXTRA_CLIP_IS_SENSITIVE, true) }
}
