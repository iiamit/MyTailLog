import { test } from "node:test";
import assert from "node:assert/strict";
import { startVisiblePolling } from "../src/lib/visiblePolling";

class Page extends EventTarget {
  hidden = false;
  visibility(hidden: boolean) { this.hidden = hidden; this.dispatchEvent(new Event("visibilitychange")); }
}
const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

test("polling pauses while hidden, resumes immediately and removes its timer/listener on disposal", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = new Page();
  let calls = 0;
  const stop = startVisiblePolling(async () => { calls++; }, 1000, page);
  t.mock.timers.tick(1000); await settle();
  assert.equal(calls, 1);
  page.visibility(true);
  t.mock.timers.tick(60_000); await settle();
  assert.equal(calls, 1);
  page.visibility(false); await settle();
  assert.equal(calls, 2);
  stop();
  page.visibility(true); page.visibility(false);
  t.mock.timers.tick(60_000); await settle();
  assert.equal(calls, 2);
});

test("a background-mounted poll makes no request until it becomes visible; requests never overlap", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = new Page(); page.hidden = true;
  let calls = 0;
  let finish!: () => void;
  const stop = startVisiblePolling(() => { calls++; return new Promise<void>((resolve) => { finish = resolve; }); }, 1000, page);
  t.mock.timers.tick(10_000); await settle();
  assert.equal(calls, 0);
  page.visibility(false);
  t.mock.timers.tick(10_000);
  page.visibility(true); page.visibility(false); await settle();
  assert.equal(calls, 1);
  finish(); await settle();
  t.mock.timers.tick(1000); await settle();
  assert.equal(calls, 2);
  stop(); finish(); await settle();
  t.mock.timers.tick(60_000); await settle();
  assert.equal(calls, 2, "a request completing after unmount never restarts the timer");
});

test("polling backs off on failure and resets after success", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = new Page();
  let calls = 0;
  const stop = startVisiblePolling(async () => { calls++; if (calls === 1) return false; if (calls === 2) throw new Error("offline"); }, 1000, page);
  t.mock.timers.tick(1000); await settle();
  assert.equal(calls, 1);
  t.mock.timers.tick(1999); await settle(); assert.equal(calls, 1);
  t.mock.timers.tick(1); await settle(); assert.equal(calls, 2);
  t.mock.timers.tick(3999); await settle(); assert.equal(calls, 2);
  t.mock.timers.tick(1); await settle(); assert.equal(calls, 3);
  t.mock.timers.tick(1000); await settle(); assert.equal(calls, 4);
  stop();
});
