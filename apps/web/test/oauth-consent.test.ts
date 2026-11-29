// PEN-06: the consent screen names the redirect host and says the app is a MyTailLog user's, grants default to
// per-aircraft, the portal applies the same redirect and name rules as the database (0226), and every approval
// emails the owner a notice whose app name (the developer's text) is escaped.
import { test } from "node:test";
import assert from "node:assert/strict";
import { developerDomain, grantNoticeEmail, redirectHost, registeredAgo, wantsAccountWide } from "../src/lib/oauth/consent";
import { impersonatesUs, invalidClientName, invalidRedirect } from "../src/lib/oauth/clientRules";

test("consent: the redirect host is shown, including a port, and nothing for a bad value", () => {
  assert.equal(redirectHost("https://hangar.example:8443/cb?x=1"), "hangar.example:8443");
  assert.equal(redirectHost("http://localhost:3000/cb"), "localhost:3000");
  assert.equal(redirectHost("not a url"), null);
  assert.equal(redirectHost(undefined), null);
});

test("consent: the developer is shown by confirmed email domain only", () => {
  assert.equal(developerDomain("dev@Hangar.Example", "2026-01-01T00:00:00Z"), "hangar.example");
  assert.equal(developerDomain("dev@hangar.example", null), null, "unconfirmed proves nothing");
  assert.equal(developerDomain(null, "2026-01-01T00:00:00Z"), null);
});

test("consent: the app's age reads plainly", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  assert.equal(registeredAgo("2026-11-29T01:00:00Z", now), "today");
  assert.equal(registeredAgo("2026-11-28T11:00:00Z", now), "1 day ago");
  assert.equal(registeredAgo("2026-11-01T12:00:00Z", now), "28 days ago");
  assert.equal(registeredAgo("2025-03-10T12:00:00Z", now), "in March 2025");
  assert.equal(registeredAgo(null, now), null);
});

test("consent: grants default to per-aircraft; only an explicit share_scope=all is account-wide", () => {
  const form = (entries: [string, string][]) => {
    const f = new FormData();
    for (const [k, v] of entries) f.append(k, v);
    return f;
  };
  assert.equal(wantsAccountWide(form([["decision", "approve"], ["aircraft", "a1"]])), false, "no choice sent");
  assert.equal(wantsAccountWide(form([["decision", "approve"], ["share_scope", "selected"]])), false);
  assert.equal(wantsAccountWide(form([["decision", "approve"], ["share_scope", "ALL"]])), false);
  assert.equal(wantsAccountWide(form([["decision", "approve"], ["share_scope", "all"]])), true);
});

test("developer portal: redirect rules match the database CHECK", () => {
  for (const bad of [
    "javascript:alert(1)", "data:text/html,hi", "com.evil.app:/cb", "http://evil.example/cb",
    "https://mytaillog.com@evil.example/cb", "https://evil.example/cb#x", "https://evil.example/c b", "https://evil.example/cb\n",
    // The database refuses these too, so the portal must say so up front.
    "https://under_score.example/cb", "https://[::1]/cb", "https://bücher.example/cb", "https://evil.example\\@good.example/",
    "https://evil.example/cb\u0000",
  ])
    assert.equal(invalidRedirect(bad), true, bad);
  for (const ok of ["https://hangar.example:8443/oauth/cb?x=1", "http://localhost:3000/cb", "http://127.0.0.1/cb", "http://[::1]:8080/"])
    assert.equal(invalidRedirect(ok), false, ok);
});

test("developer portal: names that read as MyTailLog are refused", () => {
  for (const bad of ["MyTailLog Official Export", "my tail log backup", "My-Tai1-Log", "MYTAILL0G"]) assert.equal(impersonatesUs(bad), true, bad);
  for (const ok of ["Hangar Sync", "MyFlightBook", "Tail Tracker"]) assert.equal(impersonatesUs(ok), false, ok);
});

test("developer portal: look-alike letters are refused, so a homoglyph can't spell MyTailLog", () => {
  // Cyrillic а (U+0430), dotless ı (U+0131), fullwidth Ｍ: each slips past impersonatesUs's fold.
  for (const bad of ["MyTаilLog", "MyTaılLog", "ＭyTailLog", "Sync​", "Café Sync", "Sync\u0007"]) {
    assert.equal(invalidClientName(bad), true, JSON.stringify(bad));
  }
  for (const ok of ["Hangar Sync", "Tail-Tracker (beta)", "A&P Notes #2"]) assert.equal(invalidClientName(ok), false, ok);
});

test("grant notice email: names the app, the aircraft, the host and how to revoke; escapes the developer's text", () => {
  const mail = grantNoticeEmail({
    appName: `<img src=x onerror=alert(1)>"Sync"`,
    redirectHost: "hangar.example",
    aircraft: ["N734DM", "N12345"],
    scopes: ["aircraft:read", "hours:write"],
    origin: "https://mytaillog.test/",
  });
  assert.ok(!mail.html.includes("<img"), "the app name is escaped in HTML");
  assert.ok(mail.html.includes("&lt;img src=x onerror=alert(1)&gt;&quot;Sync&quot;"));
  assert.match(mail.text, /read and update N734DM, N12345/);
  assert.match(mail.text, /hangar\.example/);
  assert.match(mail.text, /made by a MyTailLog user, not by MyTailLog/);
  assert.match(mail.html, /href="https:\/\/mytaillog\.test\/profile"/);
  assert.ok(!/\n/.test(mail.subject));
  const all = grantNoticeEmail({ appName: "Hangar Sync", redirectHost: null, aircraft: "all", scopes: ["aircraft:read"], origin: "https://x.test" });
  assert.match(all.text, /read all your aircraft, including any you add later/);
});
