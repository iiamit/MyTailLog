import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("web secondary text clears normal-text contrast on every ordinary dark surface", () => {
  const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");
  const token = (name: string) => {
    const value = css.match(new RegExp(`--${name}: (#[0-9a-f]{6});`))?.[1];
    assert.ok(value, name);
    return value;
  };
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  for (const surface of ["bg", "panel", "panel2", "raise"]) {
    const values = [luminance(token("faint")), luminance(token(surface))];
    assert.ok((Math.max(...values) + 0.05) / (Math.min(...values) + 0.05) >= 4.5, surface);
  }
});
