import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultNewDesign, designHome } from "../e2e/design";
import { WEB_DESIGN_START, WEB_DESIGN_END } from "../src/lib/uiV2";

test("browser harness defaults follow the scheduled launch even when the old CI leg is off", () => {
  const saved = process.env.UI_V2_DEFAULT;
  try {
    process.env.UI_V2_DEFAULT = "off";
    assert.equal(defaultNewDesign(WEB_DESIGN_START - 1), false);
    assert.equal(defaultNewDesign(WEB_DESIGN_START), true);
    assert.equal(defaultNewDesign(WEB_DESIGN_END), true);
    process.env.UI_V2_DEFAULT = "on";
    assert.equal(defaultNewDesign(WEB_DESIGN_START - 1), true);
    delete process.env.UI_V2_DEFAULT;
    assert.equal(defaultNewDesign(WEB_DESIGN_START - 1), false, "Playwright's default pre-launch server leg is off");
  } finally {
    if (saved === undefined) delete process.env.UI_V2_DEFAULT;
    else process.env.UI_V2_DEFAULT = saved;
  }
});

test("browser home assertions allow only the known classic cache escape", () => {
  assert.equal(designHome(false)(new URL("https://mytaillog.com/dashboard")), true);
  assert.equal(designHome(false)(new URL("https://mytaillog.com/dashboard?ui=v1")), true);
  for (const path of ["/dashboard?ui=v2", "/dashboard?ui=v1&ignored=1", "/hangar?ui=v1", "/login"])
    assert.equal(designHome(false)(new URL(path, "https://mytaillog.com")), false, path);
  assert.equal(designHome(true)(new URL("https://mytaillog.com/hangar")), true);
  assert.equal(designHome(true)(new URL("https://mytaillog.com/hangar?ui=v1")), false);
});
