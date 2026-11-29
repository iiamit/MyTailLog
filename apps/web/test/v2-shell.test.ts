import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SOURCE_DRAWER_KEY,
  bandFor,
  drawerTop,
  escapeClosesSource,
  openSourceState,
  phoneTabs,
  readDrawerOpen,
  sectionOfPath,
  writeDrawerOpen,
} from "../src/lib/v2/shell";
import { railTabs, type RailCounts } from "../src/lib/v2/rail";
import { aircraftTabs } from "../src/lib/v2/tabs";

test("web shell bands follow 03 §15: phone below 768, Drawer from 768 to 1279, inline mat from 1280", () => {
  assert.equal(bandFor(320), "phone");
  assert.equal(bandFor(390), "phone");
  assert.equal(bandFor(430), "phone");
  assert.equal(bandFor(767), "phone");
  assert.equal(bandFor(768), "drawer");
  assert.equal(bandFor(800), "drawer");
  assert.equal(bandFor(1024), "drawer");
  assert.equal(bandFor(1279), "drawer");
  assert.equal(bandFor(1280), "desktop");
  assert.equal(bandFor(1440), "desktop");
});

function memoryStorage(seed: Record<string, string> = {}) {
  const data = new Map(Object.entries(seed));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

test("the source Drawer's open state is per browser, default closed, and survives blocked storage", () => {
  const store = memoryStorage();
  assert.equal(readDrawerOpen(store), false, "default closed");
  assert.equal(writeDrawerOpen(store, true), true);
  assert.equal(store.data.get(SOURCE_DRAWER_KEY), "open");
  assert.equal(readDrawerOpen(store), true);
  writeDrawerOpen(store, false);
  assert.equal(readDrawerOpen(store), false);
  assert.equal(readDrawerOpen(memoryStorage({ [SOURCE_DRAWER_KEY]: "garbage" })), false, "unknown values read as closed");

  const blocked = {
    getItem: () => {
      throw new Error("SecurityError");
    },
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
  };
  assert.equal(readDrawerOpen(blocked), false, "a throwing getItem reads as closed");
  assert.equal(writeDrawerOpen(blocked, true), false, "a throwing setItem reports that nothing was stored");
  assert.equal(readDrawerOpen(null), false);
  assert.equal(writeDrawerOpen(undefined, true), false);
});

test("opening the page: the Drawer below 1280, a pushed view below 768, nothing to open on the desktop spread", () => {
  const closed = { drawer: false, page: false };
  assert.deepEqual(openSourceState("drawer", closed), { drawer: true, page: false });
  assert.deepEqual(openSourceState("phone", closed), { drawer: false, page: true });
  assert.deepEqual(openSourceState("phone", { drawer: true, page: false }), { drawer: true, page: true }, "the phone leaves the remembered Drawer alone");
  assert.deepEqual(openSourceState("desktop", closed), closed);
});

const counts: RailCounts = {
  overdue: 1,
  dueSoon: 2,
  pages: 40,
  booksWithPages: 3,
  confirmedEntries: 120,
  toReview: 6,
  trackedItems: 9,
  openSquawks: 1,
  toAnswer: 0,
  documents: 4,
  liveLinks: 1,
  people: 0,
};

test("the phone tab bar has five tabs, Documents opening the Aircraft tab (03 §15)", () => {
  const rail = railTabs("a1", counts, true);
  assert.equal(rail.length, 6);
  const five = phoneTabs(rail, "status");
  assert.deepEqual(
    five.map((t) => t.label),
    ["Status", "Logbooks", "Maint.", "Aircraft", "Share"],
  );
  assert.deepEqual(
    five.map((t) => t.href),
    ["/aircraft/a1/status", "/aircraft/a1/logbooks", "/aircraft/a1/maintenance", "/aircraft/a1/hours", "/aircraft/a1/share"],
  );
  assert.deepEqual(five.filter((t) => t.current).map((t) => t.section), ["status"]);
  assert.deepEqual(phoneTabs(rail, "docs").filter((t) => t.current).map((t) => t.section), ["aircraft"], "Documents lives under Aircraft");
  assert.deepEqual(phoneTabs(rail, "setup").filter((t) => t.current).map((t) => t.section), ["status"]);
  assert.deepEqual(phoneTabs(rail, null).filter((t) => t.current), []);

  const books = five.find((t) => t.section === "books")!;
  assert.equal(books.badge, 6, "the review count rides on the Logbooks tab");
  assert.equal(books.name, "Logbooks, tab 2 of 5, 6 pages to review");
  assert.equal(five.find((t) => t.section === "maint")!.name, "Maint. (Maintenance), tab 3 of 5", "the visible label starts the name");
  assert.equal(phoneTabs(railTabs("a1", { ...counts, toReview: 1 }, true), null)[1].name, "Logbooks, tab 2 of 5, 1 page to review");
  assert.equal(phoneTabs(railTabs("a1", { ...counts, toReview: 0 }, true), null)[1].badge, undefined);
});

test("the Aircraft sub-tab strip gains Documents at the end, below 768 only", () => {
  const tabs = aircraftTabs("a1", "hours");
  const last = tabs[tabs.length - 1];
  assert.equal(last.label, "Documents");
  assert.equal(last.href, "/aircraft/a1/documents");
  assert.equal(last.phoneOnly, true);
  assert.equal(tabs.filter((t) => t.phoneOnly).length, 1, "every other sub-tab shows at every width");
  assert.equal(tabs.find((t) => t.current)?.label, "Hours and engine");
});

test("shell states find their section from the browser path, with or without the internal /v2 prefix", () => {
  assert.equal(sectionOfPath("/aircraft/a1/status"), "status");
  assert.equal(sectionOfPath("/v2/aircraft/a1/logbooks/map"), "books");
  assert.equal(sectionOfPath("/aircraft/a1/maintenance/squawks?panel=new"), "maint");
  assert.equal(sectionOfPath("/aircraft/a1/documents"), "docs");
  assert.equal(sectionOfPath("/aircraft/a1/costs"), "aircraft");
  assert.equal(sectionOfPath("/hangar"), null);
  assert.equal(sectionOfPath("/aircraft/a1"), null);
  assert.equal(sectionOfPath(null), null);
});

test("Escape belongs to the source view only when nothing else claims it", () => {
  const base = { defaultPrevented: false, otherModalOpen: false, pushed: false, inMat: false, onOpener: false, onPage: false };
  assert.equal(escapeClosesSource({ ...base, inMat: true }), true, "focus inside the Drawer");
  assert.equal(escapeClosesSource({ ...base, onOpener: true }), true, "focus on the PageCite or Show page");
  assert.equal(escapeClosesSource({ ...base, onPage: true }), true, "nothing focused");
  assert.equal(escapeClosesSource({ ...base, pushed: true }), true, "the pushed phone view is the modal");
  assert.equal(escapeClosesSource(base), false, "a field or control elsewhere on the board keeps its Escape");
  assert.equal(escapeClosesSource({ ...base, inMat: true, otherModalOpen: true }), false, "a confirm dialog gets its close request");
  assert.equal(escapeClosesSource({ ...base, pushed: true, otherModalOpen: true }), false, "a sheet over the page view closes first");
  assert.equal(escapeClosesSource({ ...base, onPage: true, defaultPrevented: true }), false, "a handler already took it");
});

test("the Drawer runs from below the board head and spine to the bottom", () => {
  assert.equal(drawerTop([96, 160], 900), 160, "below the lower of head and spine");
  assert.equal(drawerTop([], 900), 0, "nothing to clear");
  assert.equal(drawerTop([-40], 900), 0, "never above the viewport");
  assert.equal(drawerTop([800], 900), 660, "always leaves 240px of page");
  assert.equal(drawerTop([Number.NaN, 120.4], 900), 120);
});
