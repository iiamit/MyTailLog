import { classicDesignAvailable } from "../src/lib/uiV2";
import { createClient } from "@supabase/supabase-js";
import { chooseDesign } from "./design";
import type { Page, TestInfo } from "@playwright/test";
import { test, expect as baseExpect } from "./fixtures";
// The shared TEST project can be slow under load and these boards stream in behind loading.tsx skeletons, so waits
// on rendered content get more room than the 5 s default.
const expect = baseExpect.configure({ timeout: 15_000 });


// WEB-02: the phone-width shell (03 §15). At 390 and 430 every action the rail offers on wider screens is reachable
// (switcher and the way back to the hangar, Search or ask, account menu with Switch back, the five tabs with Documents
// under Aircraft, Add) and nothing on the board is cut off. e2e runs with UI_V2_DEFAULT=off, so it opts in first.

const WIDTHS = [390, 430];

/** Enough overdue rows that the Status board has to scroll on a phone. */
async function seedLongStatus(aircraftId: string) {
  const admin = createClient(process.env.TEST_SUPABASE_URL!, process.env.TEST_SUPABASE_SECRET_KEY!);
  const longAgo = new Date(Date.now() - 400 * 86_400_000).toISOString().slice(0, 10);
  const { error } = await admin.from("maintenance_item").insert(
    Array.from({ length: 14 }, (_, i) => ({
      aircraft_id: aircraftId,
      kind: "other",
      label: `Phone shell check ${String(i + 1).padStart(2, "0")}`,
      regulatory: false,
      interval_months: 12,
      last_done_date: longAgo,
    })),
  );
  expect(error).toBeNull();
}

/**
 * Scrolls every scroll area on the board to its end, then checks that the board sits between the header and the tab
 * bar, that each scroll area actually reached its end above the AddButton, and that no visible element on the board
 * hangs past its bottom or right edge.
 */
async function expectNothingClipped(page: Page, testInfo: TestInfo, name: string) {
  await testInfo.attach(`${name}.png`, { body: await page.screenshot(), contentType: "image/png" });
  const report = await page.evaluate(async () => {
    const board = document.querySelector<HTMLElement>("main.board")!;
    const scrollY = (e: Element) => /(auto|scroll)/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 1;
    const scrollX = (e: Element) => /(auto|scroll)/.test(getComputedStyle(e).overflowX);
    const scrollers = [board, ...board.querySelectorAll<HTMLElement>("*")].filter(scrollY);
    for (const s of scrollers) s.scrollTop = s.scrollHeight;
    await new Promise((r) => setTimeout(r, 150));
    const b = board.getBoundingClientRect();
    const tabs = document.querySelector("nav.phone-tabs")!.getBoundingClientRect();
    const add = document.querySelector(".phone-add")?.getBoundingClientRect() ?? null;
    const visible = (e: Element) => {
      const r = e.getBoundingClientRect();
      const s = getComputedStyle(e);
      // SVG parts are measured by their drawing, not their box; the mat, sheets and decorative parts are not content.
      const svgPart = e.closest("svg") !== null && e.tagName.toLowerCase() !== "svg";
      return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && !svgPart && !e.closest(".source-mat, dialog, [aria-hidden='true']");
    };
    const hangsBelow: string[] = [];
    const hangsRight: string[] = [];
    for (const e of board.querySelectorAll("*")) {
      if (!visible(e)) continue;
      const r = e.getBoundingClientRect();
      const label = `${e.tagName.toLowerCase()}.${String(e.className).split(" ")[0]} "${(e.textContent ?? "").trim().slice(0, 30)}"`;
      if (r.bottom > b.bottom + 1) hangsBelow.push(label);
      let x: Element | null = e.parentElement;
      let inSideScroller = false;
      while (x && x !== board) {
        if (scrollX(x)) inSideScroller = true;
        x = x.parentElement;
      }
      if (!inSideScroller && r.right > window.innerWidth + 1) hangsRight.push(label);
    }
    return {
      board: { top: b.top, bottom: b.bottom },
      tabs: { top: tabs.top, bottom: tabs.bottom },
      addTop: add?.top ?? null,
      scrollers: scrollers.map((s) => ({
        reachedEnd: s.scrollTop + s.clientHeight >= s.scrollHeight - 1,
        bottom: s.getBoundingClientRect().bottom,
      })),
      hangsBelow,
      hangsRight,
      pageScrollWidth: document.documentElement.scrollWidth,
      viewport: { w: window.innerWidth, h: window.innerHeight },
    };
  });
  expect(report.board.bottom, "the board ends where the tab bar starts").toBeLessThanOrEqual(report.tabs.top + 1);
  expect(report.tabs.bottom, "the tab bar is fully on screen").toBeLessThanOrEqual(report.viewport.h + 1);
  for (const s of report.scrollers) {
    expect(s.reachedEnd, "every scroll area on the board scrolls to its end").toBe(true);
    if (report.addTop != null) expect(s.bottom, "the end of the board is not under the AddButton").toBeLessThanOrEqual(report.addTop + 1);
  }
  expect(report.hangsBelow, "elements cut off at the bottom of the board").toEqual([]);
  expect(report.hangsRight, "elements cut off at the right edge").toEqual([]);
  expect(report.pageScrollWidth, "no sideways page scroll").toBeLessThanOrEqual(report.viewport.w);
}

for (const width of WIDTHS) {
  test.describe(`new design at ${width}px`, () => {
    test.use({ viewport: { width, height: 844 } });

    test("phone shell: header, tab bar, switcher, account, search and add are all reachable", async ({ page, scratch }) => {
      test.setTimeout(120_000);
      await chooseDesign(page, "v2", `${scratch.path}/status`);
      await expect(page.locator("aside.rail"), "no rail below 768").toBeHidden();

      // PhoneHeader: tail with the switcher and sync state, Search or ask, account (02 §9.1).
      const switcher = page.getByRole("button", { name: /, .*Switch aircraft$/ }).filter({ hasText: scratch.tail });
      await expect(switcher).toBeVisible();
      await expect(switcher).toContainText("Online");
      const search = page.getByRole("link", { name: "Search or ask" });
      const account = page.getByRole("button", { name: /^Account, / });
      for (const target of [switcher, search, account]) {
        const box = (await target.boundingBox())!;
        expect(box.height, "44px touch targets on the phone").toBeGreaterThanOrEqual(44);
        expect(box.width).toBeGreaterThanOrEqual(44);
      }

      // The board title stays on screen, under the header.
      await expect(page.locator("#board-title")).toBeVisible();

      // PhoneTabBar: five tabs, Documents under Aircraft (02 §9.4).
      const bar = page.getByRole("navigation", { name: "Aircraft sections" });
      await expect(bar.getByRole("link")).toHaveCount(5);
      // Each tab's name starts with its visible word (Label in Name): "Maint. (Maintenance), tab 3 of 5".
      const tab = (n: string) => bar.getByRole("link").filter({ hasText: n });
      await expect(tab("Status")).toHaveAttribute("aria-current", "page");
      await expect(tab("Maint.")).toHaveAccessibleName("Maint. (Maintenance), tab 3 of 5");
      for (const n of ["Status", "Logbooks", "Maint.", "Aircraft", "Share"]) {
        const box = (await tab(n).boundingBox())!;
        expect(box.height, `${n} tab height`).toBeGreaterThanOrEqual(44);
      }
      await expect(bar.getByRole("link", { name: /^Documents/ })).toHaveCount(0);

      const go = async (n: string, path: string) => {
        await tab(n).click();
        await page.waitForURL((u) => u.pathname.startsWith(`${scratch.path}/${path}`), { timeout: 30_000 });
        await expect(page.locator('main.board:not([aria-busy="true"]) h1').first()).toBeVisible();
        await expect(tab(n)).toHaveAttribute("aria-current", "page");
        await expect(page.getByText("Application error")).toHaveCount(0);
      };
      await go("Logbooks", "logbooks");
      await go("Maint.", "maintenance");
      await go("Share", "share");
      await go("Aircraft", "hours");

      // Documents is the last sub-tab of Aircraft below 768, and keeps the Aircraft tab lit.
      const docs = page.locator("nav.sub-tabs").getByRole("link", { name: "Documents" });
      await docs.scrollIntoViewIfNeeded();
      await docs.click();
      await page.waitForURL((u) => u.pathname === `${scratch.path}/documents`, { timeout: 30_000 });
      await expect(tab("Aircraft")).toHaveAttribute("aria-current", "page");
      await go("Status", "status");

      // AddButton: owners and editors get "Add to {tail}" with every add action.
      const add = page.locator(".phone-add").getByRole("button", { name: "Add", exact: true });
      await expect(add).toBeVisible();
      await add.click();
      const addSheet = page.getByRole("dialog", { name: `Add to ${scratch.tail}` });
      await expect(addSheet).toBeVisible();
      for (const label of ["Log a flight", "Add oil", "Report a squawk"]) await expect(addSheet.getByRole("link", { name: new RegExp(label) })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(addSheet).toBeHidden();
      await expect(add, "focus returns to the AddButton").toBeFocused();

      // Search or ask.
      await search.click();
      await page.waitForURL((u) => u.pathname === `${scratch.path}/ask`, { timeout: 30_000 });
      await go("Status", "status");

      // Account: settings, Switch back and sign out (03 §5.3).
      await account.click();
      const accountSheet = page.getByRole("dialog").filter({ has: page.getByRole("menu", { name: "Account" }) });
      await expect(accountSheet).toBeVisible();
      for (const item of ["Settings", "Sign out"]) {
        await expect(accountSheet.getByRole("menuitem", { name: item })).toBeVisible();
      }
      const switchBack = accountSheet.getByRole("menuitem", { name: "Switch back to the earlier design" });
      if (classicDesignAvailable()) {
        await expect(switchBack).toBeVisible();
        const switchForm = switchBack.locator("..");
        await expect(switchForm).toHaveAttribute("method", "post");
        await expect(switchForm).toHaveAttribute("action", "/api/ui");
        await expect(switchForm.locator('input[name="design"]')).toHaveValue("v1");
      } else {
        await expect(switchBack).toHaveCount(0);
      }
      await accountSheet.getByRole("button", { name: "Close" }).click();
      await expect(accountSheet).toBeHidden();

      // Switcher: the aircraft list, Add an aircraft, and the way back to the hangar.
      await switcher.click();
      const switchSheet = page.getByRole("dialog", { name: "Aircraft" });
      await expect(switchSheet.getByRole("link").filter({ hasText: scratch.tail })).toHaveAttribute("aria-current", "true");
      await expect(switchSheet.getByRole("link", { name: "Add an aircraft" })).toBeVisible();
      await switchSheet.getByRole("link", { name: "Hangar" }).click();
      await page.waitForURL((u) => u.pathname === "/hangar", { timeout: 30_000 });

      // The hangar's phone bar keeps the account menu (and with it Switch back).
      const hangarBar = page.getByRole("navigation", { name: "Hangar" });
      await expect(hangarBar.getByRole("link", { name: "Add an aircraft" })).toBeVisible();
      await hangarBar.getByRole("button", { name: /^Account, / }).click();
      const hangarSwitch = page.getByRole("menuitem", { name: "Switch back to the earlier design" });
      if (classicDesignAvailable()) await expect(hangarSwitch).toBeVisible();
      else await expect(hangarSwitch).toHaveCount(0);
    });

    test("phone shell: due rows stack and no board content is clipped", async ({ page, scratch }, testInfo) => {
      test.setTimeout(90_000);
      await seedLongStatus(scratch.id);
      await chooseDesign(page, "v2", `${scratch.path}/status`);
      await expect(page.getByRole("link", { name: "Phone shell check 14", exact: true })).toBeAttached();

      // Below 600 the due table collapses to two-line rows: no column heads, the limit under the title.
      const row = page.locator("tr.due-row").first();
      await expect(row).toHaveCSS("display", "grid");
      await expect(row.locator(".due-cal")).toBeHidden();
      await expect(row.locator(".due-phone-limit")).toBeVisible();
      await expect(page.locator(".due-table thead"), "column heads stay for screen readers only").toHaveCSS("position", "absolute");
      // The row action is a 44px target below 1024 (03 §15, 11 §3).
      const action = row.locator(".due-action a").first();
      await expect(action).toBeVisible();
      const actionBox = (await action.boundingBox())!;
      expect(actionBox.height, "due-row action height").toBeGreaterThanOrEqual(44);
      expect(actionBox.width, "due-row action width").toBeGreaterThanOrEqual(44);

      await expectNothingClipped(page, testInfo, `status-${width}`);
      // The last due row scrolls fully into view, clear of the AddButton that floats over the board.
      const lastRow = page.locator("tr.due-row").last();
      await lastRow.scrollIntoViewIfNeeded();
      await expect(lastRow).toBeInViewport({ ratio: 1 });
      const rowBox = (await lastRow.boundingBox())!;
      const addBox = (await page.locator(".phone-add").boundingBox())!;
      const tabsBox = (await page.locator("nav.phone-tabs").boundingBox())!;
      expect(rowBox.y + rowBox.height, "the last row ends above the tab bar").toBeLessThanOrEqual(tabsBox.y + 1);
      await lastRow.evaluate((el) => {
        // Scroll as far as the board goes: the row must then sit above the AddButton, not under it.
        let s: HTMLElement | null = el.parentElement;
        while (s && !(s.scrollHeight > s.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(s).overflowY))) s = s.parentElement;
        if (s) s.scrollTop = s.scrollHeight;
      });
      const endBox = (await lastRow.boundingBox())!;
      expect(endBox.y + endBox.height, "at the end of the board the last row is clear of the AddButton").toBeLessThanOrEqual(addBox.y + 1);

      for (const path of ["logbooks", "maintenance", "hours", "share"]) {
        await page.goto(`${scratch.path}/${path}`);
        await expect(page.locator("main.board")).toBeVisible();
        await expectNothingClipped(page, testInfo, `${path}-${width}`);
      }
    });
  });
}
