import { test } from "node:test";
import assert from "node:assert/strict";
import { tokensByPlatform } from "../src/app/api/push/devices";
import { isUnregistered } from "../src/app/api/push/fcm";
import { fcmLegacyMessage, sendsToLegacyAndroid } from "../src/lib/pushPayload";

test("mixed device tokens go only to their own push service", () => {
  assert.deepEqual(tokensByPlatform([
    { token: "apple-1", platform: "ios" },
    { token: "google-1", platform: "android", app_version: "2.0.0" },
    { token: "apple-2", platform: "ios" },
  ]), { ios: ["apple-1", "apple-2"], android: ["google-1"], legacyAndroid: [] });
});

test("Android devices without an app version (the Capacitor app, older builds) are legacy", () => {
  const split = tokensByPlatform([
    { token: "cap", platform: "android" },
    { token: "pre-0210", platform: "android", app_version: null },
    { token: "native", platform: "android", app_version: "2.0.0" },
  ]);
  assert.deepEqual(split.android, ["native"]);
  assert.deepEqual(split.legacyAndroid, ["cap", "pre-0210"]);
});

test("legacy Android keeps the notification message it can show, on its one channel; silent kinds skip it", () => {
  const m = fcmLegacyMessage("t", { kind: "reading_done", title: "6 pages are read.", body: "b", data: { deepLink: "x" } });
  assert.deepEqual(m.notification, { title: "6 pages are read.", body: "b" });
  assert.equal(m.android.notification.channel_id, "due");
  assert.equal(m.data.deepLink, "x");
  assert.equal(sendsToLegacyAndroid("due"), true);
  assert.equal(sendsToLegacyAndroid("reading_progress"), false);
  assert.equal(sendsToLegacyAndroid("sync"), false);
});

test("only a confirmed expired FCM registration is removed", () => {
  const gone = { error: { details: [{ errorCode: "UNREGISTERED" }] } };
  assert.equal(isUnregistered(404, gone), true);
  assert.equal(isUnregistered(404, { error: { status: "NOT_FOUND" } }), false);
  assert.equal(isUnregistered(400, { error: { details: [{ errorCode: "INVALID_ARGUMENT" }] } }), false);
});
