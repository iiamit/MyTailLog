import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { ConfirmDialog } from "../src/ui/ConfirmDialog";

// WEB-12: the review desk does everything in the new design (no ?ui=v1 escape hatch), confirms destructive steps in
// a ConfirmDialog that starts on Cancel, ignores its keys while a dialog or menu is open or after `g`, and sends
// viewers to the page in the Pages library (03 §9.3). The keyboard-only 100-entry run is e2e/v2-review-keyboard.

const dir = new URL("../src/app/(v2)/v2/aircraft/[id]/logbooks/review/[pageId]/", import.meta.url);
const desk = readFileSync(new URL("ReviewDesk.tsx", dir), "utf8");
const page = readFileSync(new URL("page.tsx", dir), "utf8");

test("no ?ui=v1 links are left on the desk; read again, crop, attachments and page delete are on it", () => {
  assert.doesNotMatch(desk + page, /ui=v1/);
  assert.doesNotMatch(desk, /window\.confirm/);
  for (const tool of ["readPagesAgain(", "deletePagesNow(", "<PageImageEditor", "<EntryExtras", "<ConfirmDialog"]) assert.ok(desk.includes(tool), tool);
});

test("desk keys defer to dialogs, menus and the g prefix", () => {
  assert.match(desk, /if \(boardKeysBlocked\(e\) \|\| cropping\) return;/);
});

test("viewers are sent to the page in the Pages library", () => {
  assert.match(page, /if \(!context\.canEdit\) redirect\(`\$\{a\}\/logbooks\/pages\?page=\$\{pageId\}`\);/);
});

test("ConfirmDialog names its action and puts Cancel first, focused on open", () => {
  const html = renderToStaticMarkup(createElement(ConfirmDialog, { title: "Delete this page?", text: "It can't be undone.", action: "Delete page", danger: true, onConfirm: () => {}, onClose: () => {} }));
  assert.match(html, /aria-labelledby="confirm-dialog-title"/);
  const cancel = html.indexOf(">Cancel<");
  const act = html.indexOf(">Delete page<");
  assert.ok(cancel > 0 && act > cancel, "Cancel comes before the action");
  const src = readFileSync(new URL("../src/ui/ConfirmDialog.tsx", import.meta.url), "utf8");
  assert.match(src, /cancel\.current\?\.focus\(\)/);
});
