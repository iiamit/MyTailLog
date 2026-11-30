package com.mytaillog.app

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.mytaillog.core.domain.Mutation
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.temporal.TemporalAdjusters
import java.util.Locale
import java.util.UUID
import java.util.concurrent.TimeUnit

// Push depth (05 §10.2, §12; NAT-12, NAT-13): the server sends data-only FCM messages naming their kind, channel and
// category (apps/web lib/pushPayload.ts), so this app draws every push itself: on its own channel, with its actions,
// and with one notification per reading batch. "Remind me" runs in the background through [PushActionReceiver], which
// queues `reminder.snooze` in the outbox, so it works without signal.

/** One item a reminder lists: what "Remind me" snoozes (apps/web lib/writes/reminders.ts). */
data class SnoozeItem(val itemKey: String, val dueSignature: String)

/** A push's data as the server sends it. A message from an older server (no kind) is a plain reminder on Coming due. */
data class PushNote(
    val kind: String,
    val channelId: String,
    val category: String?,
    val title: String?,
    val body: String?,
    val deepLink: String?,
    val aircraftId: String?,
    val items: List<SnoozeItem>,
    val batchId: String?,
    val needsLook: Int,
    val read: Int,
    val total: Int,
    val active: Int,
    val waiting: Int,
)

private val DRAWN_CHANNELS = setOf(Channels.DUE, Channels.PAGES, Channels.READING)

/** The items JSON a reminder carries (`[{itemKey, dueSignature}]`); anything unreadable is left out. */
fun parseSnoozeItems(raw: String?): List<SnoozeItem> {
    if (raw.isNullOrBlank()) return emptyList()
    val array = runCatching { Json.parseToJsonElement(raw) as? JsonArray }.getOrNull() ?: return emptyList()
    return array.mapNotNull { e ->
        val o = e as? JsonObject ?: return@mapNotNull null
        val key = o["itemKey"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
        val sig = o["dueSignature"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
        SnoozeItem(key, sig)
    }
}

fun snoozeItemsJson(items: List<SnoozeItem>): String = buildJsonArray {
    items.forEach { add(buildJsonObject { put("itemKey", it.itemKey); put("dueSignature", it.dueSignature) }) }
}.toString()

fun parsePushData(data: Map<String, String>): PushNote {
    val kind = data["kind"] ?: "due"
    val fallback = when (kind) { "reading_done" -> Channels.PAGES; "reading_progress" -> Channels.READING; else -> Channels.DUE }
    fun int(k: String) = data[k]?.toIntOrNull() ?: 0
    return PushNote(
        kind = kind,
        channelId = data["channel_id"]?.takeIf { it in DRAWN_CHANNELS } ?: fallback,
        category = data["category"],
        title = data["title"]?.takeIf { it.isNotBlank() },
        body = data["body"]?.takeIf { it.isNotBlank() },
        deepLink = data[EXTRA_DEEP_LINK],
        aircraftId = data["aircraftId"] ?: parseAppLink(data[EXTRA_DEEP_LINK])?.aircraftId,
        items = parseSnoozeItems(data["items"]),
        batchId = data["batchId"]?.takeIf { it.isNotBlank() },
        needsLook = int("needsLook").coerceAtLeast(0),
        read = int("read"), total = int("total"), active = int("active"), waiting = int("waiting"),
    )
}

/** "Remind me in a week" and "Remind me Friday" (05 §10.2). */
enum class SnoozeFor { Week, Friday }

/**
 * When a snooze ends, 09:00 on this phone's clock: a week from today, or the coming Friday (next week's when today is
 * Friday), as the server's comingFriday0900 (apps/web lib/reminders.ts) works it out for the inbox's "Remind me Friday".
 */
fun snoozeUntil(for_: SnoozeFor, now: ZonedDateTime): Instant {
    val today = now.toLocalDate()
    val day = when (for_) {
        SnoozeFor.Week -> today.plusDays(7)
        SnoozeFor.Friday -> if (today.dayOfWeek == DayOfWeek.FRIDAY) today.plusWeeks(1) else today.with(TemporalAdjusters.next(DayOfWeek.FRIDAY))
    }
    return day.atTime(LocalTime.of(9, 0)).atZone(now.zone).toInstant()
}

/** "Reminder moved to Nov 25." (05 §10.2), in this phone's zone. */
fun snoozedText(until: Instant, zone: ZoneId, count: Int): String {
    val day = DateTimeFormatter.ofPattern("MMM d", Locale.US).format(until.atZone(zone))
    return if (count == 1) "Reminder moved to $day." else "$count reminders moved to $day."
}

/** The words of a reading-progress push (05 §12 table), or null when it has nothing to show. */
fun progressText(read: Int, total: Int, active: Int, waiting: Int): String? {
    fun pages(n: Int) = if (n == 1) "1 page" else "$n pages"
    return when {
        active > 0 -> "Reading ${pages(total)} · $read of $total read"
        waiting > 0 -> "${pages(waiting)} ${if (waiting == 1) "waits" else "wait"} for tomorrow's reading allowance."
        else -> null
    }
}

object PushNotifier {
    /** Where a reading batch's progress and its "pages are read" note live: one slot per batch (M-SCAN-04). */
    const val READING_ID = 8100
    fun readingTag(batchId: String) = "reading:$batchId"

    /**
     * Batches whose "pages are read" note went up, so a late progress push can't replace it: the newest
     * [DONE_KEPT], oldest first, one per line (batch ids are UUIDs).
     */
    private const val PREF_DONE = "reading_done_batch_list"
    const val DONE_KEPT = 50

    private fun doneList(context: Context): List<String> =
        devicePrefs(context).getString(PREF_DONE, null).orEmpty().split('\n').filter { it.isNotBlank() }

    fun markDone(context: Context, batchId: String) {
        val next = (doneList(context) - batchId + batchId).takeLast(DONE_KEPT)
        devicePrefs(context).edit().putString(PREF_DONE, next.joinToString("\n")).apply()
    }

    fun isDone(context: Context, batchId: String) = batchId in doneList(context)

    /**
     * Draws [data] (a data message's fields) and returns whether a notification went up. [pull] runs for the kinds
     * that change something on the server (the silent `sync` among them), so the phone pulls it (05 §6.7).
     */
    fun show(context: Context, data: Map<String, String>, pull: () -> Unit = {}): Boolean {
        val n = parsePushData(data)
        if (n.kind in setOf("sync", "due", "visit", "reading_done")) pull()
        if (n.kind == "sync") return false
        if (!canNotify(context)) return false
        Channels.ensure(context)
        return when (n.kind) {
            "reading_progress" -> progress(context, n)
            "reading_done" -> readingDone(context, n)
            else -> alert(context, n)
        }
    }

    private fun post(context: Context, tag: String?, id: Int, note: Notification): Boolean = try {
        NotificationManagerCompat.from(context).notify(tag, id, note)
        true
    } catch (_: SecurityException) {
        false
    }

    private fun progress(context: Context, n: PushNote): Boolean {
        val batch = n.batchId ?: return false
        if (!devicePrefs(context).getBoolean(ReadingWorker.PREF_READING, true) || isDone(context, batch)) return false
        val text = progressText(n.read, n.total, n.active, n.waiting) ?: return false
        return post(context, readingTag(batch), READING_ID, progressNote(context, n.aircraftId, text, n.read, n.total, batch))
    }

    /** The reading note for one batch; also what [ReadingWorker] draws while the app is open, in the same slot. */
    fun progressNote(context: Context, aircraftId: String?, text: String, read: Int, total: Int, batchId: String): Notification =
        NotificationCompat.Builder(context, Channels.READING)
            .setSmallIcon(R.drawable.ic_stat_book)
            .setContentTitle(text)
            .setProgress(total.coerceAtLeast(1), read.coerceIn(0, total.coerceAtLeast(1)), false)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            // Not ongoing: no foreground service keeps it. A note no update reaches for 15 minutes goes by itself.
            .setTimeoutAfter(TimeUnit.MINUTES.toMillis(15))
            .setGroup(notificationGroup(appLink(aircraftId, "queue")))
            .setContentIntent(openPending(context, appLink(aircraftId, "queue"), "$batchId/open"))
            .build()

    private fun readingDone(context: Context, n: PushNote): Boolean {
        val batch = n.batchId
        val title = n.title ?: return false
        val tag = batch?.let { readingTag(it) }
        val id = if (batch != null) READING_ID else (title + n.deepLink).hashCode()
        if (batch != null) {
            // Already shown for this batch (by the reading worker or an earlier delivery): replace it while it is up, but
            // never bring it back once the owner has dismissed or opened it.
            if (isDone(context, batch) && !isShowing(context, tag, id)) return false
            markDone(context, batch)
        }
        val review = n.deepLink ?: appLink(n.aircraftId, "review")
        return post(context, tag, id, doneNote(context, n.aircraftId, title, n.body, review, n.needsLook, tag, id))
    }

    /** "6 pages are read. 2 need a look." with Review the 2 and Later (06 M-SCAN-04). */
    fun doneNote(context: Context, aircraftId: String?, title: String, body: String?, review: String, needsLook: Int, tag: String?, id: Int): Notification {
        val key = "${tag ?: "n"}/$id"
        val reviewLabel = if (needsLook > 0) context.getString(R.string.push_review_n, needsLook) else context.getString(R.string.read_review)
        return NotificationCompat.Builder(context, Channels.PAGES)
            .setSmallIcon(R.drawable.ic_stat_book)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setAutoCancel(true)
            .setGroup(notificationGroup(appLink(aircraftId, "review")))
            .setContentIntent(openPending(context, review, "$key/open"))
            .addAction(0, reviewLabel, openPending(context, review, "$key/review"))
            .addAction(0, context.getString(R.string.push_later), actionPending(context, PushActionReceiver.DISMISS, tag, id, Channels.PAGES, null, emptyList(), "$key/later"))
            .build()
    }

    private fun alert(context: Context, n: PushNote): Boolean {
        val title = n.title ?: return false
        val id = (n.deepLink ?: title).hashCode()
        val key = "n/$id"
        val group = notificationGroup(n.deepLink)
        val b = NotificationCompat.Builder(context, n.channelId)
            .setSmallIcon(R.drawable.ic_stat_book)
            .setContentTitle(title)
            .setContentText(n.body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(n.body))
            .setContentIntent(openPending(context, n.deepLink, "$key/open"))
            .setAutoCancel(true)
            .setGroup(group)
        // 05 §10.2: the category's actions (DUE: Mark done, Remind me in a week, Open the page). Mark done opens the item (a completion needs a date, a meter and an entry);
        // the reminders run in the background and work offline.
        val snooze = n.aircraftId != null && n.items.isNotEmpty()
        when (n.category) {
            "DUE" -> {
                b.addAction(0, context.getString(R.string.push_mark_done), openPending(context, n.deepLink, "$key/done"))
                if (snooze) b.addAction(0, context.getString(R.string.push_remind_week), actionPending(context, PushActionReceiver.SNOOZE_WEEK, null, id, n.channelId, n.aircraftId, n.items, "$key/week"))
                b.addAction(0, context.getString(R.string.push_open_page), openPending(context, n.deepLink, "$key/page"))
            }
            "DUE_MANY" -> {
                if (snooze) b.addAction(0, context.getString(R.string.push_remind_week), actionPending(context, PushActionReceiver.SNOOZE_WEEK, null, id, n.channelId, n.aircraftId, n.items, "$key/week"))
                b.addAction(0, context.getString(R.string.read_review), openPending(context, n.deepLink, "$key/review"))
            }
            "VISIT" -> {
                b.addAction(0, context.getString(R.string.push_plan_visit), openPending(context, n.deepLink, "$key/plan"))
                if (snooze) b.addAction(0, context.getString(R.string.push_remind_friday), actionPending(context, PushActionReceiver.SNOOZE_FRIDAY, null, id, n.channelId, n.aircraftId, n.items, "$key/friday"))
            }
        }
        val summary = NotificationCompat.Builder(context, n.channelId)
            .setSmallIcon(R.drawable.ic_stat_book)
            .setGroup(group)
            .setGroupSummary(true)
            .setAutoCancel(true)
            .build()
        val shown = post(context, null, id, b.build())
        if (shown) post(context, null, group.hashCode(), summary)
        return shown
    }

    /** Opens [link] in the app. Intents for the same link are the same pending intent, which is fine: they do the same. */
    @Suppress("UNUSED_PARAMETER")
    private fun openPending(context: Context, link: String?, key: String): PendingIntent = PendingIntent.getActivity(
        context, (link ?: "").hashCode(),
        Intent(Intent.ACTION_VIEW, link?.let(Uri::parse), context, MainActivity::class.java),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    /** Each background action has its own data URI, so one notification's extras never overwrite another's. */
    private fun actionPending(
        context: Context, action: String, tag: String?, id: Int, channel: String, aircraftId: String?, items: List<SnoozeItem>, key: String,
    ): PendingIntent = PendingIntent.getBroadcast(
        context, 0,
        Intent(context, PushActionReceiver::class.java)
            .setAction(action)
            .setData(Uri.Builder().scheme("mytaillog-push").authority("action").appendPath(key).build())
            .putExtra(PushActionReceiver.EXTRA_TAG, tag)
            .putExtra(PushActionReceiver.EXTRA_ID, id)
            .putExtra(PushActionReceiver.EXTRA_CHANNEL, channel)
            .putExtra(PushActionReceiver.EXTRA_AIRCRAFT, aircraftId)
            .putExtra(PushActionReceiver.EXTRA_ITEMS, snoozeItemsJson(items)),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
}

/**
 * The background actions (05 §10.2): "Remind me in a week" and "Remind me Friday" queue `reminder.snooze` for each item
 * the reminder lists and update the notification to "Reminder moved to Nov 25."; "Later" dismisses. Not exported: only
 * this app's own notifications can send it.
 */
class PushActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val app = context.applicationContext as? MyTailLogApp
        val pending = goAsync()
        (app?.scope ?: CoroutineScope(SupervisorJob() + Dispatchers.Default)).launch {
            try {
                handle(context.applicationContext, intent, if (intent.action == DISMISS) null else app?.currentOffline()) {
                    if (app != null) SyncWorker.now(app)
                }
            } finally {
                pending.finish()
            }
        }
    }

    companion object {
        const val SNOOZE_WEEK = "com.mytaillog.push.SNOOZE_WEEK"
        const val SNOOZE_FRIDAY = "com.mytaillog.push.SNOOZE_FRIDAY"
        const val DISMISS = "com.mytaillog.push.DISMISS"
        const val EXTRA_TAG = "tag"
        const val EXTRA_ID = "id"
        const val EXTRA_CHANNEL = "channel"
        const val EXTRA_AIRCRAFT = "aircraftId"
        const val EXTRA_ITEMS = "items"

        /**
         * Runs one action against the signed-in user's [store] (null when signed out, which only clears the note).
         * Returns whether a snooze was queued. [kick] pushes it when there is signal; offline it waits in the outbox.
         */
        fun handle(
            context: Context, intent: Intent, store: OfflineStore?, now: ZonedDateTime = ZonedDateTime.now(), kick: () -> Unit = {},
        ): Boolean {
            val tag = intent.getStringExtra(EXTRA_TAG)
            val id = intent.getIntExtra(EXTRA_ID, 0)
            val nm = NotificationManagerCompat.from(context)
            val for_ = when (intent.action) {
                SNOOZE_WEEK -> SnoozeFor.Week
                SNOOZE_FRIDAY -> SnoozeFor.Friday
                else -> { nm.cancel(tag, id); return false }
            }
            val aircraftId = intent.getStringExtra(EXTRA_AIRCRAFT)
            val items = parseSnoozeItems(intent.getStringExtra(EXTRA_ITEMS))
            if (store == null || aircraftId == null || items.isEmpty()) { nm.cancel(tag, id); return false }
            val until = snoozeUntil(for_, now)
            // One entry per item. If the store refuses one partway, the note counts only what was queued, so it never
            // says more moved than did, and a reminder with nothing queued stays as it was.
            var queued = 0
            for (item in items) {
                val payload = buildJsonObject {
                    put("itemKey", item.itemKey)
                    put("dueSignature", item.dueSignature)
                    put("until", until.toString())
                }
                val ok = runCatching {
                    store.enqueue(Mutation(UUID.randomUUID().toString(), SNOOZE_TYPE, aircraftId, payload), context.getString(R.string.push_snooze_label))
                }.isSuccess
                if (!ok) break
                queued++
            }
            if (queued == 0) return false
            kick()
            val channel = intent.getStringExtra(EXTRA_CHANNEL)?.takeIf { it in setOf(Channels.DUE, Channels.PAGES) } ?: Channels.DUE
            val note = NotificationCompat.Builder(context, channel)
                .setSmallIcon(R.drawable.ic_stat_book)
                .setContentTitle(snoozedText(until, now.zone, queued))
                .setSilent(true)
                .setAutoCancel(true)
                .setTimeoutAfter(TimeUnit.HOURS.toMillis(1))
                .build()
            if (canNotify(context)) {
                Channels.ensure(context)
                try { nm.notify(tag, id, note) } catch (_: SecurityException) {}
            }
            return true
        }

        const val SNOOZE_TYPE = "reminder.snooze"
    }
}

/** Whether a notification with this tag and id is showing (used by tests and the reading worker). */
fun isShowing(context: Context, tag: String?, id: Int): Boolean =
    context.getSystemService(NotificationManager::class.java)?.activeNotifications?.any { it.tag == tag && it.id == id } == true
