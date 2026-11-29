import { test } from "node:test";
import assert from "node:assert/strict";
import { HELD, OFFLINE_REASON, WRITE_CONTROLS, holdForOffline, releaseFromOffline, stoppedWhileOffline, type GuardedElement } from "../src/lib/v2/offline";

// 03 §16 Offline: write controls are held while offline and come back exactly as they were. The guard never writes the
// `disabled` property, so a control React disabled meanwhile stays disabled.

function el(attrs: Record<string, string> = {}, opts: { disabled?: boolean; optedOut?: boolean } = {}) {
  const map = new Map(Object.entries(attrs));
  const node: GuardedElement & { attrs: Map<string, string> } = {
    attrs: map,
    disabled: opts.disabled ?? false,
    getAttribute: (n) => map.get(n) ?? null,
    setAttribute: (n, v) => void map.set(n, v),
    removeAttribute: (n) => void map.delete(n),
    closest: (sel) => {
      if (sel === "[data-offline-ok]") return opts.optedOut ? {} : null;
      if (sel === `[${HELD}]`) return map.has(HELD) ? {} : null;
      return null;
    },
  };
  return node;
}

test("holding a control marks it aria-disabled with the reason, and releasing restores its own title", () => {
  const save = el({ title: "Save the reading" });
  assert.equal(holdForOffline(save), true);
  assert.equal(save.getAttribute("aria-disabled"), "true");
  assert.equal(save.getAttribute("title"), OFFLINE_REASON);
  assert.equal(save.disabled, false, "the disabled property is React's");
  assert.equal(holdForOffline(save), false, "held once");
  releaseFromOffline(save);
  assert.equal(save.getAttribute("title"), "Save the reading");
  assert.equal(save.getAttribute("aria-disabled"), null);
  assert.equal(save.getAttribute(HELD), null);
});

test("a control without a title, or with its own aria-disabled, gets exactly that back", () => {
  const bare = el();
  holdForOffline(bare);
  releaseFromOffline(bare);
  assert.deepEqual([...bare.attrs.keys()], []);
  const marked = el({ "aria-disabled": "false" });
  holdForOffline(marked);
  releaseFromOffline(marked);
  assert.equal(marked.getAttribute("aria-disabled"), "false");
});

test("a control React disabled stays disabled through reconnecting", () => {
  const pending = el({}, { disabled: true });
  assert.equal(holdForOffline(pending), false, "already disabled: left to React");
  releaseFromOffline(pending);
  assert.equal(pending.disabled, true);
  // Held while enabled, then React disables it while offline: releasing never re-enables it.
  const later = el();
  holdForOffline(later);
  later.disabled = true;
  releaseFromOffline(later);
  assert.equal(later.disabled, true);
});

test("data-offline-ok areas (pages queued on the device) are never held or stopped", () => {
  const queued = el({}, { optedOut: true });
  assert.equal(holdForOffline(queued), false);
  assert.equal(stoppedWhileOffline(queued, "submit"), false);
  assert.equal(stoppedWhileOffline(el(), "submit"), true, "any other form submit is stopped");
});

test("clicks are stopped only on held controls; write controls include opted-in buttons", () => {
  const held = el();
  holdForOffline(held);
  assert.equal(stoppedWhileOffline(held, "click"), true);
  assert.equal(stoppedWhileOffline(el(), "click"), false, "reading and navigating still work offline");
  assert.equal(stoppedWhileOffline(null, "click"), false);
  assert.match(WRITE_CONTROLS, /\[data-offline-write\]/);
  assert.match(WRITE_CONTROLS, /form button\[type="submit"\]/);
});
