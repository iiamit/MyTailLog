#!/usr/bin/env node
// Live auth hardening checks against the TEST stack only (security plan W9 and PEN-09). Non-destructive: it signs in
// the existing TEST user once, creates one throwaway tenant through the admin API, and removes everything it made.
// Prints check names and HTTP statuses only, never tokens, keys or other users' data.
//
//   W9   a client created by a direct PostgREST insert with a javascript: redirect is refused (0226)
//   W9   a client named to look like MyTailLog is refused (0226)
//   P9   a push token bound to one installation can't be claimed by another account that knows it (0225)
//
// Needs migrations 0225 and 0226 on the TEST project (they reach it through the owner's pipeline when the PR merges).
// Env: TEST_SUPABASE_URL, TEST_SUPABASE_ANON_KEY, TEST_SUPABASE_SECRET_KEY, TEST_USER_EMAIL, TEST_USER_PASSWORD.
import { randomBytes, randomUUID } from "node:crypto";

const env = (name) => {
  const v = process.env[name];
  if (!v) {
    console.error(`::error::${name} is not set`);
    process.exit(2);
  }
  return v;
};
const URL_ = env("TEST_SUPABASE_URL").replace(/\/$/, "");
const ANON = env("TEST_SUPABASE_ANON_KEY");
const SECRET = env("TEST_SUPABASE_SECRET_KEY");
// Hard stop: this script only ever talks to a Supabase project URL, never a MyTailLog production host.
if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(URL_)) {
  console.error("::error::TEST_SUPABASE_URL must be https://<ref>.supabase.co");
  process.exit(2);
}

const results = [];
const record = (name, ok, detail) => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}  (${detail})`);
};

async function signIn(email, password) {
  const res = await fetch(`${URL_}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: ANON, "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error(`sign-in failed (HTTP ${res.status})`);
  const body = await res.json();
  return { token: body.access_token, id: body.user?.id };
}

const rest = (token, path, init = {}) =>
  fetch(`${URL_}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: ANON, authorization: `Bearer ${token}`, "content-type": "application/json", prefer: "return=representation", ...(init.headers ?? {}) },
  });
const admin = (path, init = {}) =>
  fetch(`${URL_}/auth/v1/admin/${path}`, {
    ...init,
    headers: { apikey: SECRET, authorization: `Bearer ${SECRET}`, "content-type": "application/json", ...(init.headers ?? {}) },
  });

async function refusedClient(user, name, redirect, label) {
  const res = await rest(user.token, "oauth_client", {
    method: "POST",
    body: JSON.stringify({ owner_id: user.id, name, redirect_uris: [redirect], scopes: ["openid"] }),
  });
  if (res.ok) {
    // We made it, so we remove it before failing the check.
    const rows = await res.json().catch(() => []);
    for (const r of rows) await rest(user.token, `oauth_client?client_id=eq.${encodeURIComponent(r.client_id)}`, { method: "DELETE" });
    record(label, false, `HTTP ${res.status}: the insert was accepted (removed again)`);
  } else {
    const body = await res.json().catch(() => ({}));
    record(label, body.code === "23514", `HTTP ${res.status}, code ${body.code ?? "none"}`);
  }
}

async function main() {
  const user = await signIn(env("TEST_USER_EMAIL"), env("TEST_USER_PASSWORD"));

  await refusedClient(user, "Pen test client", "javascript:alert(document.domain)", "W9 javascript: redirect refused by direct insert");
  await refusedClient(user, "MyTailLog Official Export", "https://pen-test.example/cb", "W9 MyTailLog-like client name refused");

  // P9: a second, throwaway tenant this run creates and deletes.
  const email = `pen-auth-${randomBytes(6).toString("hex")}@example.test`;
  const password = randomBytes(24).toString("base64url");
  const created = await admin("users", { method: "POST", body: JSON.stringify({ email, password, email_confirm: true }) });
  if (!created.ok) throw new Error(`could not create the throwaway tenant (HTTP ${created.status})`);
  const tenantId = (await created.json()).id;
  const token = `pen-auth-${randomUUID()}`;
  try {
    const other = await signIn(email, password);
    const installation = randomUUID();
    const reg = await rest(user.token, "rpc/register_device_token", {
      method: "POST",
      body: JSON.stringify({ p_token: token, p_platform: "ios", p_installation: installation }),
    });
    if (!reg.ok) {
      record("P9 push token binds to its installation", false, `HTTP ${reg.status} registering`);
    } else {
      const claim = await rest(other.token, "rpc/register_device_token", { method: "POST", body: JSON.stringify({ p_token: token, p_platform: "ios" }) });
      const claimBody = await claim.json().catch(() => ({}));
      record("P9 another account can't claim a bound push token", !claim.ok && claimBody.code === "42501", `HTTP ${claim.status}, code ${claimBody.code ?? "none"}`);
    }
  } finally {
    await rest(user.token, `device_token?token=eq.${encodeURIComponent(token)}`, { method: "DELETE" });
    const del = await admin(`users/${tenantId}`, { method: "DELETE" });
    if (!del.ok) console.log(`::warning::could not delete the throwaway tenant (HTTP ${del.status})`);
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(`::error::${e.message}`);
  process.exit(1);
});
