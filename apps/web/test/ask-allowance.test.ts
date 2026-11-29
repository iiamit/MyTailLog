import { test } from "node:test";
import assert from "node:assert/strict";
import { ASK_DAILY_CAP, afterQuestion, askAllowance, askCapMessage } from "../src/lib/extraction/askAllowance";

// Ask's own cap (14 D8, M8): 30 questions per user per rolling 24 hours, published
// on the phones and the desk as "12 of 30 questions left today".

const NOW = Date.parse("2026-11-29T12:00:00Z");
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

test("the cap is 30 questions, separate from page reading", () => {
  assert.equal(ASK_DAILY_CAP, 30);
  const a = askAllowance([], NOW);
  assert.deepEqual(a, { used: 0, cap: 30, left: 30, nextFreeAt: null });
});

test("only questions inside the rolling 24 hours count, and the oldest frees first", () => {
  const a = askAllowance([{ created_at: ago(25) }, { created_at: ago(20) }, { created_at: ago(2) }, { created_at: null }], NOW);
  assert.equal(a.used, 2);
  assert.equal(a.left, 28);
  assert.equal(a.nextFreeAt, new Date(NOW + 4 * 3_600_000).toISOString());
});

test("an answered question decrements what is left", () => {
  const before = askAllowance([{ created_at: ago(1) }], NOW);
  const after = afterQuestion(before, NOW);
  assert.equal(after.used, 2);
  assert.equal(after.left, 28);
  assert.equal(after.nextFreeAt, before.nextFreeAt);
  assert.equal(afterQuestion(askAllowance([], NOW), NOW).nextFreeAt, new Date(NOW + 24 * 3_600_000).toISOString());
});

test("at the cap nothing is left and the refusal says so", () => {
  const rows = Array.from({ length: 31 }, (_, i) => ({ created_at: ago(i / 2) }));
  const a = askAllowance(rows, NOW);
  assert.equal(a.left, 0);
  assert.equal(afterQuestion(a, NOW).left, 0);
  assert.match(askCapMessage(a), /of 30 questions asked in the last 24 hours/);
});
