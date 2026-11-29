import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// WEB-21: the "N to review" badge is ink, not vermilion. Vermilion stays for overdue, due soon and errors.

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");

test("the rail's review flag and the phone tab badge are ink, never alarm", () => {
  for (const file of ["ui/Rail.tsx", "ui/PhoneShell.tsx"]) {
    const tags = [...src(file).matchAll(/<span[^>]*data-review-flag[^>]*>/g)].map((m) => m[0]);
    assert.equal(tags.length, 1, `${file} marks its review badge`);
    assert.match(tags[0], /\bbg-ink\b/);
    assert.match(tags[0], /\btext-leaf\b/);
    assert.doesNotMatch(tags[0], /alarm/);
  }
});

test("the rail flag and the phone badge carry only the review count", () => {
  assert.match(src("lib/v2/rail.ts"), /flag: c\.toReview > 0 \? `\$\{c\.toReview\} to review` : undefined/);
});
