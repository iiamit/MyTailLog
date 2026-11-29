import { test } from "node:test";
import assert from "node:assert/strict";
import { alertCapHit, budgetUse, callEstimateUsd, sharedDailyUsd, typeDateFirst, TYPE_DATE_FIRST_AT } from "../src/lib/extraction/aiBudget";
import { checkAiKey, KEY_GUIDE } from "../src/lib/extraction/byok";
import { fetchWithRetry } from "../src/lib/extraction/openai";

// GRO-13 / M8: AI stays free with the published cap. These cover the mechanisms, not the numbers: the launch-week
// ceiling (env, default unchanged), the per-model reservation estimate, "Type the date" leading above 70%, the
// cap-hit alert, the guided own-key check and the OpenAI retry.

test("the ceiling is AI_SHARED_DAILY_USD (default 20) unless a launch window is fully configured", () => {
  const now = new Date("2026-12-03T12:00:00Z");
  assert.equal(sharedDailyUsd({}, now), 20, "default unchanged");
  assert.equal(sharedDailyUsd({ AI_SHARED_DAILY_USD: "35" }, now), 35);
  assert.equal(sharedDailyUsd({ AI_SHARED_DAILY_USD: "0" }, now), 0, "0 still turns the guard off");
  const launch = { AI_SHARED_DAILY_USD: "20", AI_LAUNCH_DAILY_USD: "150", AI_LAUNCH_UNTIL: "2026-12-07" };
  assert.equal(sharedDailyUsd(launch, now), 150, "inside the launch window");
  assert.equal(sharedDailyUsd(launch, new Date("2026-12-07T23:59:00Z")), 150, "a bare date runs through that UTC day");
  assert.equal(sharedDailyUsd(launch, new Date("2026-12-08T00:00:01Z")), 20, "back to the normal ceiling after it");
  // Half a configuration, or a typo, never removes or changes the ceiling.
  assert.equal(sharedDailyUsd({ AI_LAUNCH_DAILY_USD: "150" }, now), 20);
  assert.equal(sharedDailyUsd({ AI_LAUNCH_DAILY_USD: "lots", AI_LAUNCH_UNTIL: "2026-12-07" }, now), 20);
  assert.equal(sharedDailyUsd({ AI_LAUNCH_DAILY_USD: "0", AI_LAUNCH_UNTIL: "2026-12-07" }, now), 20);
  assert.equal(sharedDailyUsd({ AI_LAUNCH_DAILY_USD: "150", AI_LAUNCH_UNTIL: "next week" }, now), 20);
});

test("the reservation estimate follows the model's price instead of a flat dollar", () => {
  const opus = callEstimateUsd("claude-opus-4-8", {});
  const haiku = callEstimateUsd("claude-haiku-4-5", {});
  assert.ok(opus > 0 && opus < 1, `an Opus read reserves less than the old flat $1 (${opus})`);
  assert.ok(haiku < opus);
  assert.equal(callEstimateUsd("some-new-model", {}), opus, "an unknown model errs high (priciest tier)");
  assert.equal(callEstimateUsd("claude-opus-4-8", { AI_CALL_ESTIMATE_USD: "0.5" }), 0.5, "the env override still wins");
});

test("Type the date leads once 70% of the shared budget is spent, or reading is paused", () => {
  assert.equal(TYPE_DATE_FIRST_AT, 0.7);
  assert.equal(typeDateFirst(budgetUse(13.9, 20)), false);
  assert.equal(typeDateFirst(budgetUse(14, 20)), true);
  assert.equal(typeDateFirst(budgetUse(25, 20)), true);
  assert.equal(budgetUse(25, 20).paused, true);
  assert.equal(typeDateFirst(budgetUse(500, 0)), false, "no global guard, never pressured");
  assert.equal(typeDateFirst(null), false, "unknown budget keeps the normal layout");
});

test("a cap hit logs every time, alerts the operator once a day, and never throws", async () => {
  const logs: string[] = [];
  const mails: { to: string; subject: string; idempotencyKey?: string }[] = [];
  let seen = 0;
  const deps = {
    record: async () => ++seen === 1,
    email: async (m: { to: string; subject: string; idempotencyKey?: string }) => (mails.push(m), true),
    log: (l: string) => void logs.push(l),
    env: { AI_CAP_ALERT_EMAIL: "ops@example.test" },
    now: new Date("2026-12-03T15:04:00Z"),
  };
  const first = await alertCapHit("shared_daily_usd", 20.4, 20, deps);
  assert.deepEqual(first, { first: true, emailed: true });
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, "ops@example.test");
  assert.equal(mails[0].subject, "MyTailLog: shared AI budget reached (2026-12-03)");
  assert.equal(mails[0].idempotencyKey, "ai-cap-2026-12-03");
  const again = await alertCapHit("shared_daily_usd", 21, 20, deps);
  assert.deepEqual(again, { first: false, emailed: false }, "only the first hit of the day emails");
  assert.equal(mails.length, 1);
  assert.equal(logs.length, 2);
  assert.deepEqual(JSON.parse(logs[0]), { event: "ai_cap_hit", kind: "shared_daily_usd", spent: 20.4, ceiling: 20, at: "2026-12-03T15:04:00.000Z" });

  // A per-user cap is logged only; no row, no email.
  let recorded = 0;
  await alertCapHit("user_daily_calls", null, null, { ...deps, record: async () => (recorded++, true) });
  assert.equal(recorded, 0);
  assert.equal(mails.length, 1);

  // No address configured: counted, not emailed. A failing ledger or mailer never throws.
  assert.deepEqual(await alertCapHit("shared_daily_usd", 20, 20, { ...deps, record: async () => true, env: {} }), { first: true, emailed: false });
  assert.deepEqual(await alertCapHit("shared_daily_usd", 20, 20, { ...deps, record: async () => { throw new Error("down"); } }), { first: false, emailed: false });
  assert.deepEqual(
    await alertCapHit("shared_daily_usd", 20, 20, { ...deps, record: async () => true, email: async () => { throw new Error("down"); } }),
    { first: true, emailed: false },
  );
});

const res = (status: number, headers: Record<string, string> = {}) => new Response("{}", { status, headers });

test("the own-key check: format first, then the provider's answer, without saving anything", async () => {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fake = (status: number) =>
    (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), headers: init?.headers as Record<string, string> });
      return res(status);
    }) as typeof fetch;
  assert.equal((await checkAiKey("anthropic", "sk-proj-123", fake(200))).ok, false, "an OpenAI key under Anthropic");
  assert.equal(calls.length, 0, "a malformed key never leaves the server");
  const good = "sk-ant-api03-" + "x".repeat(30);
  assert.deepEqual(await checkAiKey("anthropic", good, fake(200)), { ok: true });
  assert.equal(calls[0].url, "https://api.anthropic.com/v1/models?limit=1");
  assert.equal(calls[0].headers["x-api-key"], good);
  const refused = await checkAiKey("anthropic", good, fake(401));
  assert.equal(!refused.ok && refused.reason, "refused");
  const credit = await checkAiKey("openai", "sk-" + "y".repeat(40), fake(429));
  assert.equal(!credit.ok && credit.reason, "no_credit");
  assert.equal(calls.at(-1)!.url, "https://api.openai.com/v1/models");
  const down = await checkAiKey("openai", "sk-" + "y".repeat(40), (async () => { throw new Error("offline"); }) as typeof fetch);
  assert.equal(!down.ok && down.reason, "unreachable");
  for (const g of Object.values(KEY_GUIDE)) assert.match(g.consoleUrl, /^https:\/\//);
});

test("OpenAI calls retry a rate limit or overload, honour Retry-After, and never retry a refused key", async () => {
  const waits: number[] = [];
  const sleep = async (ms: number) => void waits.push(ms);
  const seq = (statuses: number[], headers: Record<string, string> = {}) => {
    let i = 0;
    return (async () => res(statuses[Math.min(i++, statuses.length - 1)], headers)) as typeof fetch;
  };
  assert.equal((await fetchWithRetry("u", {}, { sleep, fetchImpl: seq([429, 503, 200]) })).status, 200);
  assert.deepEqual(waits, [1000, 2000]);
  waits.length = 0;
  assert.equal((await fetchWithRetry("u", {}, { sleep, fetchImpl: seq([429, 200], { "retry-after": "3" }) })).status, 200);
  assert.deepEqual(waits, [3000]);
  waits.length = 0;
  assert.equal((await fetchWithRetry("u", {}, { sleep, fetchImpl: seq([401, 200]) })).status, 401, "a refused key is returned at once");
  assert.equal((await fetchWithRetry("u", {}, { sleep, fetchImpl: seq([429, 429, 429, 200]) })).status, 429, "two retries, then the failure");
  // A server error may come after the model ran (and billed): never retried, so the shared key is never charged twice.
  for (const status of [500, 502, 504]) {
    let calls = 0;
    const counted = (async () => (calls++, res(status))) as typeof fetch;
    assert.equal((await fetchWithRetry("u", {}, { sleep, fetchImpl: counted })).status, status);
    assert.equal(calls, 1, `${status} is not retried`);
  }
  const failing = (code: string) => {
    let calls = 0;
    const f = (async () => {
      if (calls++ === 0) throw Object.assign(new TypeError("fetch failed"), { cause: { code } });
      return res(200);
    }) as typeof fetch;
    return { f, calls: () => calls };
  };
  const refused = failing("ECONNREFUSED");
  assert.equal((await fetchWithRetry("u", {}, { sleep, fetchImpl: refused.f })).status, 200, "a connection that never opened is retried");
  const reset = failing("ECONNRESET");
  await assert.rejects(fetchWithRetry("u", {}, { sleep, fetchImpl: reset.f }), /fetch failed/, "a reset after sending is not retried");
  assert.equal(reset.calls(), 1);
  // An aborted request stops at once instead of sleeping through every retry.
  const ac = new AbortController();
  let aborted = 0;
  const abortAfter = (async () => (aborted++, ac.abort(), res(429))) as typeof fetch;
  assert.equal((await fetchWithRetry("u", { signal: ac.signal }, { sleep, fetchImpl: abortAfter })).status, 429);
  assert.equal(aborted, 1, "no retry after the caller aborted");
});
