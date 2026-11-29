import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_BODY, parseCspReport, readCapped, redactUrl } from "../src/lib/cspReport";

// PEN-05: the CSP report endpoint logs only the directive, the blocked origin and a redacted page path.
const SELF = "https://mytaillog.com";

test("a report-uri body is read and redacted", () => {
  const v = parseCspReport(
    JSON.stringify({
      "csp-report": {
        "document-uri": "https://mytaillog.com/r/abcDEF123_secret-token/page/6f1c2b9e-0000-4000-8000-000000000001?tab=map",
        "effective-directive": "script-src-elem",
        "blocked-uri": "https://evil.example/x.js?c=steal",
        disposition: "enforce",
      },
    }),
    SELF,
  );
  assert.deepEqual(v, [{ directive: "script-src-elem", blocked: "https://evil.example", page: "/r/[token]/page/[id]", disposition: "enforce" }]);
});

test("a Reporting API body is read, other report types are dropped", () => {
  const v = parseCspReport(
    JSON.stringify([
      { type: "csp-violation", body: { documentURL: "https://mytaillog.com/m/AAAAAAAAAAAAAAAAAAAAAA", effectiveDirective: "img-src", blockedURL: "data:image/png;base64,xx" } },
      { type: "deprecation", body: { id: "x" } },
    ]),
    SELF,
  );
  assert.deepEqual(v, [{ directive: "img-src", blocked: "data:", page: "/m/[token]", disposition: "" }]);
});

test("tokens and query strings never reach the log", () => {
  assert.equal(redactUrl("https://mytaillog.com/transfer/tok123?x=1", SELF), "/transfer/[token]");
  assert.equal(redactUrl("https://mytaillog.com/api/calendar/feedtoken.ics", SELF), "/api/calendar/[token]");
  assert.equal(redactUrl("inline", SELF), "inline");
  assert.equal(redactUrl(42, SELF), "");
});

test("junk is not a report", () => {
  assert.equal(parseCspReport("not json", SELF), null);
  assert.equal(parseCspReport(JSON.stringify({ hello: 1 }), SELF), null);
  assert.equal(parseCspReport("x".repeat(20_000), SELF), null);
  assert.equal(parseCspReport(JSON.stringify([{ type: "csp-violation", body: null }]), SELF), null);
});

test("the report body is read with a byte cap, never buffered whole", async () => {
  const post = (body: BodyInit, headers: Record<string, string> = {}) =>
    new Request("https://mytaillog.com/api/csp-report", { method: "POST", body, headers, duplex: "half" } as RequestInit);
  assert.equal(await readCapped(post('{"csp-report":{}}')), '{"csp-report":{}}');
  assert.equal(await readCapped(post("x", { "content-length": String(MAX_BODY + 1) })), null, "a declared oversize body is refused unread");
  // A chunked body with no length: the read stops at the first chunk past the cap and cancels the stream.
  let pulled = 0;
  let cancelled = false;
  const endless = new ReadableStream<Uint8Array>({
    pull(c) {
      pulled++;
      c.enqueue(new Uint8Array(4096));
    },
    cancel() {
      cancelled = true;
    },
  });
  assert.equal(await readCapped(post(endless)), null);
  assert.ok(pulled <= MAX_BODY / 4096 + 2, `read ${pulled} chunks`);
  assert.equal(cancelled, true);
});
