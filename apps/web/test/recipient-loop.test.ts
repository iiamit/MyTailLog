import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { isBuyerRoom, MechanicLinkFooter, RoomLoop } from "../src/ui/share/RecipientLoop";

// GRO-02: the recipient loops. A quiet tagged link on the mechanic link page, the buyer line in buyer and dossier
// rooms (?ref=record-room-buyer), the general prompt inside "In this room", and mytaillog.com on the exports.

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const hrefs = (s: string) => [...s.matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));

test("/m footer: the legal line, one line for the mechanic and one tagged link", () => {
  const out = html(createElement(MechanicLinkFooter));
  assert.ok(out.includes("The paper logbooks are the legal record. This page shows what the owner chose to share."));
  assert.ok(out.includes("Your customers can keep their logbooks indexed like this, free."));
  assert.deepEqual(hrefs(out), ["https://mytaillog.com/?ref=mechanic-link"]);
});

test("record room: a buyer's room (preset or dossier) gets the transfer line, tagged record-room-buyer", () => {
  for (const room of [{ audience: "buyer" as const, include_dossier: false }, { audience: "other" as const, include_dossier: true }]) {
    assert.equal(isBuyerRoom(room), true);
    for (const place of ["aside", "footer"] as const) {
      const out = html(createElement(RoomLoop, { room, tail: "N734DM", place }));
      assert.ok(out.includes("If you buy N734DM, the owner can transfer this index and its pages to you, even before you have an account."), place);
      // A transfer moves to an account; a buyer without one gets a link to claim it after signing up (0195).
      assert.ok(out.includes("free MyTailLog account in your name"));
      assert.ok(out.includes("even before you have an account"), "a buyer with no account can still receive a transfer (0195)");
      // The link goes straight to account creation, tagged.
      assert.deepEqual(hrefs(out), ["https://mytaillog.com/login?mode=create&ref=record-room-buyer"]);
      // 12-copy-and-voice §3: Page, not scan.
      assert.doesNotMatch(out, /\bscans?\b/i);
    }
  }
});

test("record room: any other room, or an ended link, gets the general prompt", () => {
  for (const room of [{ audience: "ia" as const, include_dossier: false }, { audience: "insurer" as const, include_dossier: false }, null]) {
    if (room) assert.equal(isBuyerRoom(room), false);
    const out = html(createElement(RoomLoop, { room, tail: "N734DM", place: "footer" }));
    assert.doesNotMatch(out, /If you buy/);
    assert.ok(out.includes("Kept with MyTailLog, a free and open-source logbook index for aircraft owners."));
    assert.deepEqual(hrefs(out), ["https://mytaillog.com/?ref=record-room"]);
  }
});

test("the pages carry the loops: /m's footer, and the room's line inside \"In this room\" with no second copy below", () => {
  const m = readFileSync(new URL("../src/app/(v1)/m/[token]/page.tsx", import.meta.url), "utf8");
  assert.match(m, /<MechanicLinkFooter \/>/);
  const r = readFileSync(new URL("../src/app/(v1)/r/[token]/page.tsx", import.meta.url), "utf8");
  const inRoom = r.indexOf(">In this room</h3>");
  const aside = r.indexOf('<RoomLoop room={room} sample={sample} tail={tail} place="aside" />');
  assert.ok(inRoom > 0 && aside > inRoom && aside < r.indexOf("</aside>", inRoom), "the line sits in In this room");
  assert.match(r, /\{!\(tab === "map" && share\) && <Footer room=\{room\} sample=\{sample\} tail=\{aircraft\.tail_number\} \/>\}/);
  assert.match(r, /const sample = await isSampleRoom\(svc, room\);/, "the room page knows when it is the public sample");
  assert.doesNotMatch(r, /\?ref=record-room"/, "the hard-coded footer link is gone");
});

test("the public sample room says what it is and tags its sign-up link sample-room, apart from rooms owners send", () => {
  for (const place of ["aside", "footer"] as const) {
    const out = html(createElement(RoomLoop, { room: { audience: "buyer" as const, include_dossier: true }, tail: "N734DM", place, sample: true }));
    assert.ok(out.includes("This is a sample record room on a demo aircraft."), place);
    assert.doesNotMatch(out, /If you buy/);
    assert.deepEqual(hrefs(out), ["https://mytaillog.com/login?mode=create&ref=sample-room"]);
  }
});
