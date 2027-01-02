import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { generateKeyPairSync } from "node:crypto";
import {
  currentReaderExecution, isReaderDeadline, ReaderDeadlineError, readerFetch, readerWorkAvailable, runWithReaderExecution, withReaderCleanup,
  READER_UPSTREAM_MS, READER_ADMISSION_MS, READER_CLEANUP_MS,
} from "../src/lib/extraction/readerExecution";
import { fetchWithRetry, openAiResponse } from "../src/lib/extraction/openai";
import { createServiceClient } from "../src/lib/supabase/service";
import { withJobLease } from "../src/lib/jobLease";

test("the invocation deadline cancels an actual HTTP request; cleanup keeps the original remaining allowance", async (t) => {
  let received!: () => void;
  const requested = new Promise<void>((resolve) => { received = resolve; });
  let disconnected!: () => void;
  const closed = new Promise<void>((resolve) => { disconnected = resolve; });
  const server = createServer((req) => { req.on("close", disconnected); received(); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    await runWithReaderExecution(async () => {
      const original = currentReaderExecution();
      await runWithReaderExecution(async () => assert.equal(currentReaderExecution(), original));
      t.mock.timers.tick(READER_ADMISSION_MS);
      assert.equal(readerWorkAvailable(), false);
      const rejected = assert.rejects(readerFetch(`http://127.0.0.1:${address.port}/waiting`), /Reader invocation deadline reached/);
      await requested;
      t.mock.timers.tick(READER_UPSTREAM_MS - READER_ADMISSION_MS);
      await rejected;
      assert.equal(original?.signal.aborted, true);
      await withReaderCleanup(async () => {
        const cleanup = currentReaderExecution();
        assert.equal(cleanup?.signal.aborted, false);
        assert.equal(cleanup?.deadline, original!.startedAt + READER_CLEANUP_MS);
        t.mock.timers.tick(READER_CLEANUP_MS - READER_UPSTREAM_MS);
        assert.equal(cleanup?.signal.aborted, true);
        await assert.rejects(async () => readerFetch(`http://127.0.0.1:${address.port}/never-sent`), /deadline/);
      });
    });
    await closed;
  } finally {
    t.mock.timers.reset();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("cached service clients resolve cancellation context per request and cleanup can persist completed work", async (t) => {
  const previous = globalThis.fetch;
  const env = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.SUPABASE_SECRET_KEY };
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SECRET_KEY = "test-secret";
  let signal: AbortSignal | null | undefined;
  globalThis.fetch = async (_url, init) => {
    signal = init?.signal;
    return new Response("[]", { headers: { "content-type": "application/json" } });
  };
  const client = createServiceClient();
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  try {
    await runWithReaderExecution(async () => {
      await client.from("page").select("id");
      const firstSignal = signal;
      t.mock.timers.tick(READER_UPSTREAM_MS);
      assert.equal(firstSignal?.aborted, true);
      // PostgREST builders execute lazily in .then(), unlike an async callback.
      // Both page and document recovery updates must run before cleanup expires.
      for (const table of ["page", "document_analysis"] as const) {
        const { error } = await withReaderCleanup(() => client.from(table).update({ updated_at: new Date().toISOString() }));
        assert.equal(error, null);
        assert.notEqual(signal, firstSignal);
        assert.equal(signal?.aborted, false);
      }
      await withReaderCleanup(async () => {
        const { data } = await withReaderCleanup(() => client.from("page").select("id"));
        assert.deepEqual(data, []);
        assert.notEqual(signal, firstSignal);
        assert.equal(signal?.aborted, false);
      });
    });
    await runWithReaderExecution(async () => {
      await client.from("page").select("id");
      assert.equal(signal?.aborted, false);
    });
    await client.from("page").select("id");
    assert.equal(currentReaderExecution(), undefined);
  } finally {
    globalThis.fetch = previous;
    if (env.url === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = env.url;
    if (env.key === undefined) delete process.env.SUPABASE_SECRET_KEY; else process.env.SUPABASE_SECRET_KEY = env.key;
  }
});

test("reader provider calls do not retry refusals and settle completed responses inside cleanup", async (t) => {
  const previous = globalThis.fetch;
  let calls = 0;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  globalThis.fetch = async () => { calls++; return new Response("busy", { status: 503 }); };
  try {
    await runWithReaderExecution(async () => {
      assert.equal((await fetchWithRetry("https://example.test", {})).status, 503);
      assert.equal(calls, 1);
      globalThis.fetch = async () => {
        t.mock.timers.tick(READER_UPSTREAM_MS);
        return Response.json({ output_text: "read", model: "test", usage: { input_tokens: 12, output_tokens: 3 } });
      };
      let settled = false;
      await openAiResponse({ apiKey: "test", content: [], modelKind: "text", maxOutputTokens: 10,
        onUsage: async () => {
          assert.equal(currentReaderExecution()?.cleanup, true);
          assert.equal(currentReaderExecution()?.signal.aborted, false);
          settled = true;
        },
      });
      assert.equal(settled, true);
    });
  } finally { globalThis.fetch = previous; }
});

test("Anthropic reader calls disable SDK retries and preserve provider usage during cleanup", async (t) => {
  const { getAnthropic } = await import("../src/lib/extraction/anthropic");
  const { runWithAiContext } = await import("../src/lib/extraction/aiContext");
  const previous = globalThis.fetch;
  let calls = 0;
  let settled = false;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  globalThis.fetch = async (_url, init) => {
    calls++;
    assert.equal(init?.signal?.aborted, false);
    return Response.json({ type: "error", error: { type: "overloaded_error", message: "overloaded" } }, { status: 503 });
  };
  try {
    await runWithReaderExecution(() => runWithAiContext({
      userId: "synthetic", provider: "anthropic", apiKey: "synthetic-key",
      onUsage: async () => {
        assert.equal(currentReaderExecution()?.cleanup, true);
        assert.equal(currentReaderExecution()?.signal.aborted, false);
        settled = true;
      },
    }, async () => {
      const client = getAnthropic();
      const body = { model: "synthetic", max_tokens: 10, messages: [{ role: "user" as const, content: "read" }] };
      await assert.rejects(async () => client.messages.create(body), /503/);
      assert.equal(calls, 1);
      globalThis.fetch = async () => Response.json({
        id: "msg_synthetic", type: "message", role: "assistant", model: "synthetic",
        content: [{ type: "text", text: "read" }], stop_reason: "end_turn", stop_sequence: null,
        usage: { input_tokens: 12, output_tokens: 3 },
      });
      await getAnthropic().messages.create(body);
      assert.equal(settled, true);
    }));
  } finally { globalThis.fetch = previous; }
});

test("only actual reader cancellation is deferred, including the SDK abort wrapper", async (t) => {
  const { getAnthropic } = await import("../src/lib/extraction/anthropic");
  const { runWithAiContext } = await import("../src/lib/extraction/aiContext");
  const previous = globalThis.fetch;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  globalThis.fetch = async (_url, init) => {
    t.mock.timers.tick(READER_UPSTREAM_MS);
    init?.signal?.throwIfAborted();
    throw new Error("Expected the request to be cancelled");
  };
  try {
    await runWithReaderExecution(() => runWithAiContext({
      userId: "synthetic", provider: "anthropic", apiKey: "synthetic-key",
    }, async () => {
      await assert.rejects(() => getAnthropic().messages.create({
        model: "synthetic", max_tokens: 10, messages: [{ role: "user", content: "read" }],
      }), (error: unknown) => error instanceof ReaderDeadlineError && isReaderDeadline(error));
      assert.equal(currentReaderExecution()?.signal.aborted, true);
      assert.equal(isReaderDeadline(new Error("Could not save document reader state")), false);
      assert.equal(isReaderDeadline(new Error("wrapped", { cause: new ReaderDeadlineError() })), true);
      assert.equal(isReaderDeadline({ reason: new ReaderDeadlineError() }), true);
      const circular: { cause?: unknown } = {}; circular.cause = circular;
      assert.equal(isReaderDeadline(circular), false);
      assert.equal(isReaderDeadline({ code: "ABORT_ERR" }), false);
    }));
  } finally { globalThis.fetch = previous; }
});

test("nested or repeated cleanup never resets the invocation clock", async (t) => {
  assert.equal(await withReaderCleanup(() => 7), 7);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  await runWithReaderExecution(async () => {
    const original = currentReaderExecution()!;
    t.mock.timers.tick(READER_UPSTREAM_MS);
    await withReaderCleanup(async () => {
      const cleanup = currentReaderExecution();
      await withReaderCleanup(async () => assert.equal(currentReaderExecution(), cleanup));
    });
    t.mock.timers.tick(READER_CLEANUP_MS - READER_UPSTREAM_MS);
    await withReaderCleanup(async () => {
      assert.equal(currentReaderExecution()?.deadline, original.startedAt + READER_CLEANUP_MS);
      assert.equal(currentReaderExecution()?.signal.aborted, true);
    });
  });
});

test("a failed lease release cannot hide the completed result or underlying worker error", async () => {
  const { error: log } = console;
  const messages: unknown[] = [];
  console.error = (...args) => { messages.push(args); };
  const svc = { rpc: async (name: string) => {
    if (name === "claim_background_job") return { data: "claim-token", error: null };
    throw new Error("release aborted");
  } } as unknown as ReturnType<typeof createServiceClient>;
  try {
    assert.equal(await withJobLease(svc, "reader", async () => "saved"), "saved");
    const cause = new Error("provider failed");
    await assert.rejects(withJobLease(svc, "reader", async () => { throw cause; }), (error) => error === cause);
    assert.equal(messages.length, 2);
  } finally { console.error = log; }
});

test("GCS reader downloads preserve content type without metadata calls and cancel the actual stream", async (t) => {
  await import("./helpers/route-harness"); // server-only imports under plain Node
  const storageRequire = createRequire(createRequire(import.meta.url).resolve("@google-cloud/storage"));
  const { GoogleAuth, PassThroughClient } = storageRequire("google-auth-library") as typeof import("google-auth-library");
  // The emulator uses the real GCS/Gaxios download path but needs no ADC.
  t.mock.method(GoogleAuth.prototype, "getClient", async () => new PassThroughClient());
  t.mock.method(GoogleAuth.prototype, "getProjectId", async () => "reader-test");
  t.mock.method(GoogleAuth.prototype, "request", async (options: { adapter: (opts: unknown) => Promise<unknown> }) => options.adapter(options));
  let requests = 0;
  let received!: () => void;
  const waiting = new Promise<void>((resolve) => { received = resolve; });
  let disconnected!: () => void;
  const closed = new Promise<void>((resolve) => { disconnected = resolve; });
  const server = createServer((req, res) => {
    requests++;
    res.setHeader("content-type", "image/png");
    if (req.url?.includes("waiting")) {
      req.on("close", disconnected);
      res.write("partial");
      received();
    } else res.end("source");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const saved = Object.fromEntries(["STORAGE_BACKEND", "GCS_BUCKET", "STORAGE_EMULATOR_HOST"].map((key) => [key, process.env[key]]));
  Object.assign(process.env, { STORAGE_BACKEND: "gcs", GCS_BUCKET: "reader-test", STORAGE_EMULATOR_HOST: `http://127.0.0.1:${address.port}` });
  try {
    const { getBlob } = await import("../src/lib/storage");
    const aircraft = "00000000-0000-4000-8000-000000000001";
    await runWithReaderExecution(async () => {
      const blob = await getBlob(`${aircraft}/page.png`, aircraft);
      assert.equal(blob?.data.toString(), "source");
      assert.equal(blob?.contentType, "image/png");
      assert.equal(requests, 1);
    });
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    await runWithReaderExecution(async () => {
      const rejected = assert.rejects(getBlob(`${aircraft}/waiting.png`, aircraft), /abort|deadline/i);
      await waiting;
      t.mock.timers.tick(READER_UPSTREAM_MS);
      await rejected;
    });
    await closed;
    assert.equal(requests, 2);
  } finally {
    t.mock.timers.reset();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("reader deadline closes an actual APNs HTTP/2 connection waiting for a response", async (t) => {
  const http2 = (await import("node:http2")).default;
  const connect = http2.connect;
  const server = http2.createServer();
  let received!: () => void;
  const requested = new Promise<void>((resolve) => { received = resolve; });
  server.on("stream", (stream) => { stream.on("error", () => {}); received(); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const mocked = t.mock.method(http2, "connect", () => connect(`http://127.0.0.1:${address.port}`));
  syncBuiltinESMExports();
  const keys = ["APNS_KEY_ID", "APNS_TEAM_ID", "APNS_KEY", "APNS_BUNDLE_ID"];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  Object.assign(process.env, { APNS_KEY_ID: "synthetic", APNS_TEAM_ID: "synthetic", APNS_BUNDLE_ID: "test",
    APNS_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString() });
  try {
    const { sendPush } = await import("../src/app/api/push/apns");
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    await runWithReaderExecution(async () => {
      const sending = sendPush(["test-device"], { kind: "reading_done", title: "Done", body: "Done", data: {} });
      await requested;
      t.mock.timers.tick(READER_UPSTREAM_MS);
      const outcome = await sending;
      assert.equal(outcome.sent, 0);
      assert.deepEqual(outcome.dead, []);
      assert.match(outcome.error ?? "", /deadline/);
    });
  } finally {
    t.mock.timers.reset();
    mocked.mock.restore();
    syncBuiltinESMExports();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("FCM reader credentials and sends use the same abort signal and stop before another device", async (t) => {
  const { sendFcm } = await import("../src/app/api/push/fcm");
  const previous = globalThis.fetch;
  const project = process.env.FIREBASE_PROJECT_ID;
  process.env.FIREBASE_PROJECT_ID = "reader-test";
  let sends = 0;
  let metadataCalls = 0;
  let entered!: () => void;
  const waiting = new Promise<void>((resolve) => { entered = resolve; });
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("http://metadata.google.internal/")) {
      metadataCalls++;
      assert.equal(init?.redirect, "error");
      assert.equal((init?.headers as Record<string, string>)["Metadata-Flavor"], "Google");
      assert.equal(init?.signal?.aborted, false);
      return Response.json({ access_token: "synthetic", expires_in: 1, token_type: "Bearer" }, { headers: { "Metadata-Flavor": "Google" } });
    }
    sends++;
    entered();
    return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true }));
  };
  try {
    await runWithReaderExecution(async () => {
      const sending = sendFcm(["first", "second"], { kind: "reading_done", title: "Done", body: "Done", data: {} });
      await waiting;
      t.mock.timers.tick(READER_UPSTREAM_MS);
      const outcome = await sending;
      assert.equal(outcome.sent, 0);
      assert.deepEqual(outcome.dead, []);
      assert.match(outcome.error ?? "", /deadline/);
    });
    assert.equal(metadataCalls, 1);
    assert.equal(sends, 1);
    globalThis.fetch = async (_url, init) => {
      entered();
      return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true }));
    };
    const acquiring = new Promise<void>((resolve) => { entered = resolve; });
    await runWithReaderExecution(async () => {
      const sending = sendFcm(["never-sent"], { kind: "reading_done", title: "Done", body: "Done", data: {} });
      await acquiring;
      t.mock.timers.tick(READER_UPSTREAM_MS);
      assert.match((await sending).error ?? "", /deadline/);
    });
  } finally {
    globalThis.fetch = previous;
    if (project === undefined) delete process.env.FIREBASE_PROJECT_ID; else process.env.FIREBASE_PROJECT_ID = project;
  }
});

test("authenticated cookie and bearer clients inherit reader cancellation without changing authorization", async (t) => {
  await import("./helpers/route-harness");
  const { createSyncClient } = await import("../src/lib/supabase/sync");
  const previous = globalThis.fetch;
  const env = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, anon: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY };
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "synthetic-anon";
  let headers = new Headers();
  let signal: AbortSignal | null | undefined;
  let waiting = false;
  let entered!: () => void;
  globalThis.fetch = async (_url, init) => {
    headers = new Headers(init?.headers);
    signal = init?.signal;
    if (waiting) {
      entered();
      return new Promise<Response>((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal!.reason), { once: true }));
    }
    return Response.json([]);
  };
  try {
    const bearer = await createSyncClient(new Request("https://app.example.test", { headers: { authorization: "Bearer synthetic-user" } }));
    const cookie = await createSyncClient(new Request("https://app.example.test"));
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    for (const client of [bearer, cookie]) {
      await runWithReaderExecution(async () => {
        await client.from("page").select("id");
        assert.equal(headers.get("authorization"), client === bearer ? "Bearer synthetic-user" : "Bearer synthetic-anon");
        waiting = true;
        const received = new Promise<void>((resolve) => { entered = resolve; });
        const pending = Promise.resolve(client.from("page").select("id"));
        await received;
        t.mock.timers.tick(READER_UPSTREAM_MS);
        assert.equal(signal?.aborted, true);
        assert.ok((await pending).error);
        waiting = false;
        await withReaderCleanup(async () => {
          const result = await client.from("page").select("id");
          assert.deepEqual(result.data, []);
          assert.equal(signal?.aborted, false);
        });
      });
      await client.from("page").select("id");
      assert.equal(signal, undefined);
    }
  } finally {
    globalThis.fetch = previous;
    if (env.url === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = env.url;
    if (env.anon === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY; else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = env.anon;
  }
});
