// The Ask route's own cap (14 D8, M8: Ask is free with a published 30/day cap). These run
// GET and POST /api/aircraft/{id}/ask end to end against the fake Supabase and a fake model (the
// OpenAI Responses endpoint, answered locally) and check that:
//   - at the cap the route says 429 with the allowance before any AI setup or model call;
//   - GET reports what is left, and a success reply carries the allowance after the question;
//   - the question is claimed before the model runs, so parallel requests can't get past the cap;
//   - a failed model call gives the question back.
import "./helpers/route-harness";
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { FakeSupabase, type FakeUser } from "./helpers/fake-supabase";
import { setCookies } from "./helpers/route-harness";
import { GET as allowanceOf, POST as ask } from "../src/app/api/aircraft/[id]/ask/route";

const A = "a3000000-0000-4000-8000-000000000001";
const OWNER: FakeUser = { id: "00000000-0000-4000-8000-0000000000a3", email: "asker@example.test", token: "tok-ask-owner" };

let db: FakeSupabase;
let modelCalls = 0;
let modelFails = false;
const saved: Record<string, string | undefined> = {};

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const seedQuestions = (n: number) => {
  for (let i = 0; i < n; i++)
    db.insert("ai_usage", { id: `q${i}`, user_id: OWNER.id, route: "ask", model: "fake-model", cost_usd: 0, used_own_key: false, created_at: minutesAgo(60 + i) });
};
const askRows = () => (db.tables.ai_usage ?? []).filter((r) => r.route === "ask" && r.user_id === OWNER.id);

beforeEach(() => {
  for (const k of ["OPENAI_API_KEY", "AI_SHARED_PROVIDER"]) saved[k] = process.env[k];
  process.env.OPENAI_API_KEY = "sk-test-not-real";
  process.env.AI_SHARED_PROVIDER = "openai";
  db = new FakeSupabase();
  db.insert("ai_consent", { user_id: OWNER.id, provider: "openai", version: "2026-12-04", revoked_at: null });
  db.users = [OWNER];
  db.insert("aircraft", { id: A, owner_id: OWNER.id, tail_number: "N3AK" });
  db.insert("app_setting", { key: "shared_ai_provider", value: "openai" });
  db.insert("logbook", { id: "lb1", aircraft_id: A, type: "airframe", title: null });
  db.insert("log_entry", {
    id: "e1", aircraft_id: A, logbook_id: "lb1", page_id: "p1", entry_date: "2025-06-01", hobbs: null, tach: 1234,
    description: "Annual inspection completed.", work_performed: null, parts: null, owner_confirmed: true, created_at: "2026-01-01T00:00:00Z",
  });
  db.rpc.reserve_ai_call_v2 = ({}, { who }) => (who.kind === "service" ? { data: "reservation-1" } : { error: { code: "42501", message: "denied" }, status: 403 });
  db.install();
  const inner = globalThis.fetch;
  modelCalls = 0;
  modelFails = false;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith("https://api.openai.com/")) {
      modelCalls++;
      await new Promise((r) => setTimeout(r, 5));
      if (modelFails) return new Response(JSON.stringify({ error: { message: "upstream down" } }), { status: 500, headers: { "content-type": "application/json" } });
      const text = JSON.stringify({ answer: "The annual was done on 2025-06-01.", citations: [1] });
      return new Response(JSON.stringify({ model: "fake-model", output: [{ type: "message", content: [{ type: "output_text", text }] }], usage: { input_tokens: 10, output_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return inner(input, init);
  }) as typeof fetch;
  setCookies([]);
});
afterEach(() => {
  db.uninstall();
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
});

const post = () =>
  ask(new NextRequest(`http://localhost:3000/api/aircraft/${A}/ask`, {
    method: "POST", headers: { authorization: `Bearer ${OWNER.token}`, "content-type": "application/json" },
    body: JSON.stringify({ question: "When was the last annual?" }),
  }), { params: Promise.resolve({ id: A }) });
const get = () =>
  allowanceOf(new NextRequest(`http://localhost:3000/api/aircraft/${A}/ask`, { headers: { authorization: `Bearer ${OWNER.token}` } }), { params: Promise.resolve({ id: A }) });

test("at 30 questions the route refuses with the allowance, before any AI setup or model call", async () => {
  seedQuestions(30);
  db.clearLogs();
  const res = await post();
  assert.equal(res.status, 429);
  const body = await res.json();
  assert.equal(body.allowance.left, 0);
  assert.equal(body.allowance.used, 30);
  assert.match(body.error, /30 of 30 questions asked in the last 24 hours/);
  assert.equal(modelCalls, 0);
  assert.deepEqual(db.rpcCalls.map((c) => c.fn), [], "no AI budget reservation");
  assert.equal(db.writes.filter((w) => w.table === "ai_usage").length, 0, "nothing written to the ledger");
});

test("GET reports what is left today", async () => {
  seedQuestions(12);
  const res = await get();
  assert.equal(res.status, 200);
  const { allowance } = await res.json();
  assert.equal(allowance.used, 12);
  assert.equal(allowance.left, 18);
  assert.equal(allowance.cap, 30);
});

test("an answered question carries the allowance after it and counts once", async () => {
  seedQuestions(3);
  const res = await post();
  assert.equal(res.status, 200, await res.clone().text());
  const body = await res.json();
  assert.equal(body.allowance.used, 4);
  assert.equal(body.allowance.left, 26);
  assert.equal(body.citations[0].pageId, "p1");
  assert.equal(modelCalls, 1);
  const rows = askRows();
  assert.equal(rows.length, 4, "one row for the new question");
  assert.ok(rows.every((r) => r.model !== "__ask_pending__"), "the claimed row holds the real usage");
  assert.equal((await (await get()).json()).allowance.left, 26);
});

test("the 30th question is answered and leaves nothing", async () => {
  seedQuestions(29);
  const res = await post();
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal((await res.json()).allowance.left, 0);
  assert.equal((await post()).status, 429);
  assert.equal(modelCalls, 1);
});

test("parallel questions can't get past the cap", async () => {
  seedQuestions(29);
  const results = await Promise.all(Array.from({ length: 6 }, () => post()));
  const ok = results.filter((r) => r.status === 200).length;
  assert.ok(ok <= 1, `${ok} questions answered with one left`);
  assert.ok(modelCalls <= 1, `${modelCalls} model calls with one question left`);
  assert.ok(askRows().length <= 30, `${askRows().length} questions counted`);
  for (const r of results) assert.ok(r.status === 200 || r.status === 429, `status ${r.status}`);
  // A burst may refuse too many, but it must not lose the last question.
  if (ok === 0) assert.equal((await post()).status, 200, "the question left is still answered after the burst");
  assert.equal((await post()).status, 429, "and then the cap holds");
});

test("a claim left by a killed request stops counting after two minutes and is cleared", async () => {
  seedQuestions(29);
  // A request that claimed the 30th question and then died before the model answered.
  db.insert("ai_usage", { id: "stale", user_id: OWNER.id, route: "ask", model: "__ask_pending__", cost_usd: 0, used_own_key: false, created_at: minutesAgo(5) });
  assert.equal((await (await get()).json()).allowance.left, 1, "the stale claim isn't a question");
  const res = await post();
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal((await res.json()).allowance.left, 0);
  assert.ok(!askRows().some((r) => r.id === "stale"), "the stale claim is deleted");
  assert.equal(askRows().length, 30);
});

test("a claim still in flight counts", async () => {
  seedQuestions(29);
  db.insert("ai_usage", { id: "live", user_id: OWNER.id, route: "ask", model: "__ask_pending__", cost_usd: 0, used_own_key: false, created_at: minutesAgo(0.5) });
  assert.equal((await (await get()).json()).allowance.left, 0);
  assert.equal((await post()).status, 429);
  assert.ok(askRows().some((r) => r.id === "live"), "an in-flight claim is left alone");
});

test("a failed model call gives the question back", async () => {
  seedQuestions(3);
  modelFails = true;
  const res = await post();
  assert.equal(res.status, 500);
  assert.equal((await res.json()).allowance.left, 27);
  assert.equal(askRows().length, 3);
});
