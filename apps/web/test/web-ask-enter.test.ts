import { test } from "node:test";
import assert from "node:assert/strict";
import { enterAction, pushRecent, readRecent, readsAsQuestion, submitQuery } from "../src/lib/v2/ask";

// WEB-11: Enter on words runs the free search; only a question reaches the reader (an AI call that spends the Ask
// allowance, D8 / 04 W-ASK-01).

test("a keyword query makes no AI call and spends no allowance", async () => {
  const calls: string[] = [];
  const run = { search: (q: string) => void calls.push(`search:${q}`), ask: (q: string) => void calls.push(`ask:${q}`) };
  for (const words of ["annual", "  magneto inspection ", "AD 2011-10-09", "oil change 1450", "ELT battery"]) {
    assert.equal(await submitQuery(words, run), "search", words);
  }
  assert.ok(calls.every((c) => c.startsWith("search:")), `the reader was called: ${calls.join(", ")}`);
  assert.equal(calls[1], "search:magneto inspection", "the query is trimmed");
});

test("a question goes to the reader", async () => {
  const calls: string[] = [];
  const run = { search: (q: string) => void calls.push(`search:${q}`), ask: (q: string) => void calls.push(`ask:${q}`) };
  assert.equal(await submitQuery("When was the last annual?", run), "ask");
  assert.equal(await submitQuery("has the prop been overhauled", run), "ask");
  assert.equal(await submitQuery("prop overhaul?", run), "ask");
  assert.deepEqual(calls, ["ask:When was the last annual?", "ask:has the prop been overhauled", "ask:prop overhaul?"]);
});

test("empty text does nothing", async () => {
  let called = false;
  const mark = () => void (called = true);
  assert.equal(await submitQuery("   ", { search: mark, ask: mark }), "none");
  assert.equal(called, false);
});

test("what reads as a question", () => {
  for (const q of ["What ADs apply?", "who signed the annual", "Is the ELT current", "transponder?"]) assert.ok(readsAsQuestion(q), q);
  for (const w of ["whatever", "annual inspection", "howland", "isolation valve", "?? not at the end x"]) assert.ok(!readsAsQuestion(w), w);
  assert.equal(enterAction(""), "none");
});

test("Recent keeps the last six distinct queries per aircraft, and survives broken storage", () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  for (const q of ["a", "b", "c", "d", "e", "f", "g", "B"]) pushRecent("ac1", q, storage);
  assert.deepEqual(readRecent("ac1", storage), ["B", "g", "f", "e", "d", "c"]);
  assert.deepEqual(readRecent("ac2", storage), []);
  const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
  assert.deepEqual(pushRecent("ac1", "x", broken), ["x"], "the page still shows it this visit");
  store.set("mtl_ask_recent:ac3", "{not json");
  assert.deepEqual(readRecent("ac3", storage), []);
});
