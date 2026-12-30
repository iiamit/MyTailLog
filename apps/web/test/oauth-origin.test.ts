import { test } from "node:test";
import assert from "node:assert/strict";
import Provider from "oidc-provider";
import { toNode, toFetchResponse } from "../src/lib/oauth/bridge";
import { oauthOrigin } from "../src/lib/oauth/origin";
import { oauthIssuer } from "../src/lib/oauth/provider";

const hostileHeaders = {
  host: "untrusted.example",
  "x-forwarded-host": "untrusted.example/path, other.example",
  "x-forwarded-proto": "http, https",
  "x-forwarded-port": "1234",
  forwarded: "host=untrusted.example;proto=http",
  cookie: "synthetic=session",
};

test("OAuth bridge pins discovery and authorization URLs to the validated public origin", async (t) => {
  const previous = { site: process.env.NEXT_PUBLIC_SITE_URL, mode: process.env.NODE_ENV };
  t.after(() => {
    if (previous.site === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
    else process.env.NEXT_PUBLIC_SITE_URL = previous.site;
    if (previous.mode === undefined) delete (process.env as Record<string, string | undefined>).NODE_ENV;
    else (process.env as Record<string, string>).NODE_ENV = previous.mode;
  });

  for (const [mode, configured, requestOrigin, expected] of [
    ["production", "https://mytaillog.example/", "http://0.0.0.0:8080", "https://mytaillog.example"],
    ["production", "https://mfb-test.example:8443", "http://0.0.0.0:8080", "https://mfb-test.example:8443"],
    ["production", "http://localhost:3000", "http://localhost:3000", "http://localhost:3000"],
    ["production", "http://[::1]:3001", "http://[::1]:3001", "http://[::1]:3001"],
    ["development", "http://localhost:3000/", "http://localhost:3000", "http://localhost:3000"],
    ["test", "http://[::1]:3001", "http://[::1]:3001", "http://[::1]:3001"],
  ]) {
    (process.env as Record<string, string>).NODE_ENV = mode;
    process.env.NEXT_PUBLIC_SITE_URL = configured;
    assert.equal(oauthIssuer(), `${expected}/api/oidc`);
    const provider = new Provider(oauthIssuer(), {
      clients: [{ client_id: "synthetic", redirect_uris: ["https://client.example/callback"],
        response_types: ["code"], grant_types: ["authorization_code"], token_endpoint_auth_method: "none" }],
      cookies: { keys: ["synthetic-cookie-key-for-origin-regression-only"] },
      features: { devInteractions: { enabled: false } },
      interactions: { url: (_ctx, interaction) => `${oauthOrigin()}/oauth/consent/${interaction.uid}` },
    });
    provider.proxy = true;
    const invoke = async (path: string) => {
      const { req, res } = toNode(new Request(`${requestOrigin}/api/oidc${path}`, { headers: hostileHeaders }));
      assert.equal(req.headers.host, new URL(expected).host);
      assert.equal(req.headers["x-forwarded-host"], new URL(expected).host);
      assert.equal(req.headers["x-forwarded-proto"], new URL(expected).protocol.slice(0, -1));
      assert.equal(req.headers["x-forwarded-port"], new URL(expected).port || "443");
      assert.equal(req.headers.forwarded, undefined);
      assert.equal(req.headers.cookie, hostileHeaders.cookie);
      // Match the real App Router handler's mount handling.
      (req as typeof req & { originalUrl: string }).originalUrl = req.url!;
      req.url = path;
      provider.callback()(req, res);
      return toFetchResponse(res);
    };
    const discovery = await invoke("/.well-known/openid-configuration");
    assert.equal(discovery.status, 200);
    const metadata = await discovery.json();
    assert.equal(metadata.issuer, `${expected}/api/oidc`);
    for (const key of ["authorization_endpoint", "token_endpoint", "jwks_uri"]) {
      assert.equal(new URL(metadata[key]).origin, expected, `${mode}: ${key}`);
      assert.ok(new URL(metadata[key]).pathname.startsWith("/api/oidc/"));
    }
    const auth = await invoke(`/auth?${new URLSearchParams({ client_id: "synthetic", redirect_uri: "https://client.example/callback",
      response_type: "code", scope: "openid", code_challenge: "a".repeat(43), code_challenge_method: "S256" })}`);
    assert.equal(auth.status, 303);
    assert.ok(auth.headers.get("location")!.startsWith(`${expected}/oauth/consent/`));
    assert.ok(auth.headers.get("set-cookie"));
    const decision = toNode(new Request(auth.headers.get("location")!, {
      method: "POST", headers: { ...hostileHeaders,
        cookie: auth.headers.getSetCookie().map((cookie) => cookie.split(";", 1)[0]).join("; ") },
    }));
    await provider.interactionFinished(decision.req, decision.res, { error: "access_denied" });
    const resume = await toFetchResponse(decision.res);
    assert.equal(resume.status, 303);
    assert.equal(new URL(resume.headers.get("location")!).origin, expected);
    assert.ok(new URL(resume.headers.get("location")!).pathname.startsWith("/api/oidc/auth/"));
  }

  (process.env as Record<string, string>).NODE_ENV = "development";
  delete process.env.NEXT_PUBLIC_SITE_URL;
  const local = toNode(new Request("http://localhost:4321/api/oidc/token?local=1", {
    method: "POST", headers: hostileHeaders, body: "grant_type=authorization_code",
  }));
  assert.equal(local.req.headers.host, "localhost:4321");
  assert.equal(local.req.headers["x-forwarded-proto"], "http");
  assert.equal(local.req.headers["x-forwarded-port"], "4321");
  let body = "";
  for await (const chunk of local.req) body += chunk;
  assert.equal(body, "grant_type=authorization_code");
  assert.equal(local.req.url, "/api/oidc/token?local=1");

  (process.env as Record<string, string>).NODE_ENV = "production";
  assert.throws(() => toNode(new Request("https://untrusted.example/api/oidc/auth")), /NEXT_PUBLIC_SITE_URL is required/);
  for (const invalid of ["garbage", "http://mytaillog.example", "https://user:password@mytaillog.example",
    "https://mytaillog.example/path", "https://mytaillog.example?", "https://mytaillog.example#",
    "https://mytaillog.example/path/..", "https://localhost.evil.example/path", "http://localhost.evil.example",
    "https://mytaillog.example\\path", " https://mytaillog.example", "ftp://mytaillog.example"]) {
    process.env.NEXT_PUBLIC_SITE_URL = invalid;
    assert.throws(() => toNode(new Request("https://untrusted.example/api/oidc/auth")), /must be a valid HTTP/);
    assert.throws(() => oauthIssuer(), /must be a valid HTTP/);
  }
});
