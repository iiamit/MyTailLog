import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { ConfirmDialog } from "../src/ui/ConfirmDialog";
import { boardKeysBlocked, setGPrefix } from "../src/ui/keys";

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

// The rule the desk calls, run against a page: the real global `document` is swapped for a small fake that answers
// the same selectors the browser would (an open <dialog>, a role=menu that is or isn't laid out, an aria-modal dialog).
test("boardKeysBlocked reads the page: an open dialog or visible menu blocks desk keys, a hidden menu doesn't", () => {
  const g = globalThis as { document?: unknown };
  const saved = g.document;
  const page = (open: { dialog?: boolean; menu?: "visible" | "hidden"; modal?: boolean }) => ({
    querySelectorAll: (sel: string) => {
      if (sel === "dialog[open]") return open.dialog ? [{}] : [];
      const els: { getClientRects: () => { length: number } }[] = [];
      if (open.menu) els.push({ getClientRects: () => ({ length: open.menu === "visible" ? 1 : 0 }) });
      if (open.modal) els.push({ getClientRects: () => ({ length: 1 }) });
      return els;
    },
  });
  const key = { defaultPrevented: false, isComposing: false };
  try {
    setGPrefix(false);
    g.document = page({});
    assert.equal(boardKeysBlocked(key), false, "nothing open: the desk takes the key");
    g.document = page({ dialog: true });
    assert.equal(boardKeysBlocked(key), true, "the delete ConfirmDialog is open");
    g.document = page({ menu: "visible" });
    assert.equal(boardKeysBlocked(key), true, "the Add menu is open");
    g.document = page({ menu: "hidden" });
    assert.equal(boardKeysBlocked(key), false, "a closed menu left in the DOM");
    g.document = page({ modal: true });
    assert.equal(boardKeysBlocked(key), true, "an aria-modal dialog");
    g.document = page({});
    setGPrefix(true);
    assert.equal(boardKeysBlocked(key), true, "the key after g belongs to the go-to prefix");
    setGPrefix(false);
    assert.equal(boardKeysBlocked({ ...key, isComposing: true }), true, "an IME is composing");
  } finally {
    setGPrefix(false);
    if (saved === undefined) delete g.document; else g.document = saved;
  }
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

test("the desk renders attachments and links in the D skin: leaf tokens and 44px targets", async () => {
  assert.match(desk, /<EntryExtras[\s\S]*?variant="d"[\s\S]*?\/>/);
  const { EntryExtras } = await import("../src/components/review/EntryExtras");
  const props = {
    entryId: "e1", base: "2026-01-01", aircraftId: "a1", pageId: "p1", canEdit: true,
    attachments: [{ id: "d1", title: "Yellow tag", file_name: null, updated_at: "2026-01-01" }],
    links: [{ label: "AD 2011-10-09", url: "https://example.test/ad" }],
  };
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {}, bfcacheId: "test" };
  const render = (extra: object) =>
    renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router as never }, createElement(EntryExtras, { ...props, ...extra })));
  const d = render({ variant: "d" });
  assert.doesNotMatch(d, /(border-line|bg-panel2?|focus:border-accent|text-faint|text-accent)/, "a v1 class on the desk");
  for (const m of d.matchAll(/<(button|input|select)[^>]*>/g)) {
    if (/type="file"/.test(m[0])) continue;
    assert.match(m[0], /(h-11|min-h-11)/, `under 44px: ${m[0]}`);
  }
  assert.match(d, /<label class="[^"]*min-h-11[^"]*">\+ Add file/);
  const v1 = render({});
  assert.match(v1, /border-line/, "the v1 card keeps its look");
});
