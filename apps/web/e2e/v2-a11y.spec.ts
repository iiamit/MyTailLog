import { mkdirSync, writeFileSync } from "node:fs";
import { chooseDesign } from "./design";
import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import {
  AXE_TAGS, SCHEMES, baselineLabel, describe, findingsFrom, gate, regionsOf, targetOf, validateBaseline,
  type BaselineEntry, type Finding, type Scheme,
} from "./a11y-gate";
import { accountRoutes, aircraftRoutes } from "./v2-route-list";
import baselineFile from "./a11y-baseline.json";

// TST-05 / 11 §13: axe on every new-design route in light, dark and forced colours. Serious and critical
// violations fail unless a11y-baseline.json lists them. Every finding (gated or not), one per failing
// element, is written to e2e-results/a11y/<scheme>.json, which e2e.yml uploads and reads back for the
// stale-entry report (e2e/a11y-baseline-report.ts), so the baseline can be reviewed and shrunk.
const baseline = validateBaseline((baselineFile as { entries: BaselineEntry[] }).entries);
const regions = regionsOf(baseline);

const media: Record<Scheme, Parameters<Page["emulateMedia"]>[0]> = {
  light: { colorScheme: "light", forcedColors: "none" },
  dark: { colorScheme: "dark", forcedColors: "none" },
  forced: { colorScheme: "light", forcedColors: "active" },
};

/** For each failing element, the baseline regions that contain it (closest() includes the element itself). */
async function regionsContaining(page: Page, targets: string[]): Promise<Record<string, string[]>> {
  if (!regions.length || !targets.length) return {};
  return page.evaluate(
    ({ targets, regions }) =>
      Object.fromEntries(
        targets.map((t) => {
          let el: Element | null = null;
          try {
            el = document.querySelector(t);
          } catch {
            // A frame or shadow-DOM path is not one selector; such an element matches no region.
          }
          return [t, el ? regions.filter((r) => el!.closest(r)) : []];
        }),
      ),
    { targets, regions },
  );
}

for (const scheme of SCHEMES) {
  test(`new design: axe finds no serious or critical violations (${scheme})`, async ({ page, scratch }, testInfo) => {
    test.setTimeout(420_000);
    await page.emulateMedia(media[scheme]);
    const findings: Finding[] = [];
    // Same readiness signals as v2-routes.spec.ts: the rail on aircraft screens, <main> on account screens.
    const scan = async (route: string, url: string, ready: string) => {
      await test.step(`${scheme} /${route}`, async () => {
        const response = await page.goto(url);
        expect(response?.status(), route).toBeLessThan(400);
        await expect(page.locator(ready).first(), route).toBeVisible();
        await expect(page.getByText("Application error")).toHaveCount(0);
        const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
        const within = await regionsContaining(page, results.violations.flatMap((v) => v.nodes.map(targetOf)));
        findings.push(...findingsFrom(route, scheme, results.violations, within));
      });
    };
    await chooseDesign(page, "v2", `${scratch.path}/status`);
    for (const route of aircraftRoutes) await scan(route, `${scratch.path}/${route}`, "aside.rail");
    for (const route of accountRoutes) await scan(route, `/${route}`, "main");

    // Aircraft routes are keyed by their path under the aircraft, so the baseline survives a new scratch id.
    mkdirSync("e2e-results/a11y", { recursive: true });
    writeFileSync(`e2e-results/a11y/${scheme}.json`, JSON.stringify(findings, null, 2));
    await testInfo.attach(`axe-${scheme}.json`, { body: JSON.stringify(findings, null, 2), contentType: "application/json" });

    // Entries for this one scheme are judged here; entries for every scheme are judged across all three
    // runs by e2e/a11y-baseline-report.ts in e2e.yml.
    const { blocking, baselined, informational, stale } = gate(findings, baseline, scheme);
    testInfo.annotations.push({ type: "axe", description: `${blocking.length} blocking, ${baselined.length} baselined, ${informational.length} moderate or minor` });
    for (const e of stale) testInfo.annotations.push({ type: "axe-baseline-stale", description: `${baselineLabel(e)} no longer occurs; remove it` });
    expect(blocking, `New serious or critical axe violations (fix them, or baseline with a reason in e2e/a11y-baseline.json):\n${describe(blocking)}`).toEqual([]);
  });
}
