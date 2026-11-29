// ===========================================================================
// What a push carries (05 §10.1, §10.2), for both services. Pure, so it is unit-tested; app/api/push apns.ts and fcm.ts send it. Relative imports only: tests load this file outside Next.
//
// Every push names its `kind` and the Android `channel_id` in its data, so a phone can file it under the right
// channel, offer the right actions and dedupe it (a reading batch's progress and its "pages are read" note share one
// notification). Kinds:
//   due              a reminder (Coming due channel). iOS category DUE (one completable item: Mark done, Remind me in a
//                    week, Open the page) or DUE_MANY (Remind me in a week, Review); several aircraft get no actions.
//   visit            items that fit one visit (Coming due). iOS category VISIT (Plan the visit, Remind me Friday).
//   reading_done     a reading batch finished (Pages read). iOS category PAGES_READ (Review the N, Later).
//   reading_progress pages of a batch being read (Reading progress, low). Android only: iOS shows progress in its Live
//                    Activity while the app runs, and an alert per page would be noise.
//   sync             silent: the phone pulls (05 §6.7). No alert on either platform.
//   test             "Send a test notification" (Coming due).
//
// Android always gets a data-only message: the app draws the notification itself so its actions and per-kind
// channel apply in the background too (a `notification` block would be drawn by the system without them). iOS gets
// an alert with `content-available`, so the phone also pulls the change behind it.
// ===========================================================================

export type PushKind = "due" | "visit" | "reading_done" | "reading_progress" | "sync" | "test";

export type PushMessage = {
  kind: PushKind;
  /** Empty for `sync` and `reading_progress`, which show no alert of their own. */
  title: string;
  body: string;
  /** Extra string fields (FCM data values must be strings). `kind` and `channel_id` are added here. */
  data?: Record<string, string>;
  /** iOS category (UNNotificationCategory identifier) when the alert has actions. */
  category?: string;
};

/** The Android channel per kind (apps/android Notify.kt Channels); `sync` is silent and never drawn. */
export const CHANNELS: Record<PushKind, string> = {
  due: "due",
  visit: "due",
  test: "due",
  reading_done: "pages",
  reading_progress: "reading",
  sync: "sync",
};

/** Kinds that only Android receives. */
const ANDROID_ONLY: ReadonlySet<PushKind> = new Set(["reading_progress"]);
/** Kinds without an alert. */
const SILENT: ReadonlySet<PushKind> = new Set(["sync", "reading_progress"]);

export const sendsToIos = (kind: PushKind) => !ANDROID_ONLY.has(kind);

/**
 * The data both platforms read: the caller's fields plus `kind`, `channel_id` and `category` (the actions to offer;
 * Android reads it from the data, iOS from `aps.category` too), which always win.
 */
export function pushData(msg: PushMessage): Record<string, string> {
  const { category: _spoofed, ...rest } = msg.data ?? {};
  void _spoofed;
  return { ...rest, kind: msg.kind, channel_id: CHANNELS[msg.kind], ...(msg.category ? { category: msg.category } : {}) };
}

/** Whether a legacy Android device gets this push at all: it can only show alerts. */
export const sendsToLegacyAndroid = (kind: PushKind) => !SILENT.has(kind);

/**
 * FCM for a legacy Android device: one registered without an app version, which is the Capacitor app (1.x) and the
 * native builds before the device record. They show only notification messages drawn by the system, on the one
 * channel they create ("due"), so they keep the pre-2.0 message: a `notification` block plus the data.
 */
export function fcmLegacyMessage(token: string, msg: PushMessage) {
  return {
    token,
    notification: { title: msg.title, body: msg.body },
    data: pushData(msg),
    android: { ttl: "43200s", priority: "HIGH", notification: { channel_id: "due" } },
  };
}

/** FCM HTTP v1 `message` for one token: data only, with the alert's words inside the data. */
export function fcmMessage(token: string, msg: PushMessage) {
  const silent = SILENT.has(msg.kind);
  const data = silent ? pushData(msg) : { ...pushData(msg), title: msg.title, body: msg.body };
  const batch = msg.data?.batchId;
  return {
    token,
    data,
    android: {
      // Progress older than ten minutes is stale; a reminder a day late is noise.
      ttl: msg.kind === "reading_progress" ? "600s" : "43200s",
      // High priority wakes the app to draw the alert; progress and sync can wait for the next window.
      priority: silent ? "NORMAL" : "HIGH",
      // A newer progress update for the same batch replaces one still waiting on the server.
      ...(msg.kind === "reading_progress" && batch ? { collapse_key: `reading-${batch}` } : {}),
    },
  };
}

/** The APNs JSON body: `aps` plus the data fields at the top level, where the app reads them from userInfo. */
export function apnsBody(msg: PushMessage): Record<string, unknown> {
  const data = pushData(msg);
  if (SILENT.has(msg.kind)) return { aps: { "content-available": 1 }, ...data };
  return {
    aps: {
      alert: { title: msg.title, body: msg.body },
      sound: "default",
      // 05 §10.2: one thread per aircraft; account-wide pushes share one.
      "thread-id": msg.data?.aircraftId ? `aircraft-${msg.data.aircraftId}` : "account",
      ...(msg.category ? { category: msg.category } : {}),
      // The phone pulls the change behind the alert (05 §6.7) within its background time.
      "content-available": 1,
    },
    ...data,
  };
}

/** APNs request headers that depend on the message (the topic and auth are the sender's). */
export function apnsHeaders(msg: PushMessage, nowMs = Date.now()): Record<string, string> {
  const silent = SILENT.has(msg.kind);
  return {
    // Apple requires "background" with priority 5 for a push with no alert.
    "apns-push-type": silent ? "background" : "alert",
    "apns-priority": silent ? "5" : "10",
    "apns-expiration": String(Math.floor(nowMs / 1000) + 12 * 60 * 60),
    ...(msg.data?.batchId && msg.kind === "reading_done" ? { "apns-collapse-id": `reading-${msg.data.batchId}`.slice(0, 64) } : {}),
  };
}

// ---------------------------------------------------------------------------
// Reminder pushes (the daily cron)
// ---------------------------------------------------------------------------

/** The item list a "Remind me" action snoozes, capped by count and then by size (PUSH_BUDGET_BYTES). */
export const MAX_PUSH_ITEMS = 12;

/**
 * Both services refuse a payload over 4 KB (APNs: the JSON body; FCM: the data). Items are dropped from the end until
 * the larger of the two fits this budget, which leaves room for the services' own framing.
 */
export const PUSH_BUDGET_BYTES = 3500;

const utf8 = new TextEncoder();
/** The bytes the larger of the two services would carry for [msg]. */
export function pushBytes(msg: PushMessage): number {
  const apns = utf8.encode(JSON.stringify(apnsBody(msg))).length;
  const fcm = utf8.encode(JSON.stringify(fcmMessage("", msg).data)).length;
  return Math.max(apns, fcm);
}

/** Item keys a phone can complete with Mark done (maintenance items and ADs; documents and visits can't be). */
const COMPLETABLE = /^(mx|ad):/;

type Item = { itemKey: string; dueSignature: string };

/**
 * One aircraft's reminder as a push: its items for the background snooze, and the category that fits.
 * `reminderKind` is the composed notification's kind (lib/notifications.ts): visit kinds become VISIT.
 */
export function reminderPush(
  c: { aircraftId: string; title: string; body: string; deepLink: string; kind: string; items: Item[]; visitId?: string | null },
): PushMessage {
  const visit = c.kind === "visit" || c.kind === "visit_risk";
  const build = (items: Item[]): PushMessage => {
    const data: Record<string, string> = { deepLink: c.deepLink, aircraftId: c.aircraftId };
    if (items.length) data.items = JSON.stringify(items);
    if (c.visitId) data.visitId = c.visitId;
    const category = visit ? "VISIT"
      : items.length === 0 ? undefined
      : c.items.length === 1 && COMPLETABLE.test(c.items[0].itemKey) ? "DUE"
      : "DUE_MANY";
    return { kind: visit ? "visit" : "due", title: c.title, body: c.body, data, ...(category ? { category } : {}) };
  };
  // Long item keys and due signatures can push a full list over the limit; the snooze then covers the items that fit.
  let items = c.items.slice(0, MAX_PUSH_ITEMS);
  let msg = build(items);
  while (items.length && pushBytes(msg) > PUSH_BUDGET_BYTES) {
    items = items.slice(0, -1);
    msg = build(items);
  }
  return msg;
}

/** Several aircraft in one push: no actions, since a snooze or Mark done needs one aircraft. */
export function fleetPush(title: string, body: string, deepLink: string): PushMessage {
  return { kind: "due", title, body, data: { deepLink } };
}

/** "6 pages are read. 2 need a look." with Review the N and Later (06 M-SCAN-04). */
export function readingDonePush(n: { title: string; body: string; deepLink: string; batchId: string; aircraftId: string | null; needsLook: number }): PushMessage {
  const data: Record<string, string> = { deepLink: n.deepLink, batchId: n.batchId, needsLook: String(Math.max(0, n.needsLook)) };
  if (n.aircraftId) data.aircraftId = n.aircraftId;
  return { kind: "reading_done", title: n.title, body: n.body, data, category: "PAGES_READ" };
}

/** A batch's reading progress for Android's ongoing note (05 §12). */
export function readingProgressPush(p: { batchId: string; aircraftId: string; read: number; total: number; active: number; waiting: number }): PushMessage {
  return {
    kind: "reading_progress",
    title: "",
    body: "",
    data: {
      batchId: p.batchId, aircraftId: p.aircraftId,
      read: String(p.read), total: String(p.total), active: String(p.active), waiting: String(p.waiting),
    },
  };
}
