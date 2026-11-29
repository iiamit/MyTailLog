import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Verdict } from "../src/ui/Verdict";

// WEB-20: with a planned visit's notice showing, the Verdict h2 and its second lines come before the notices
// (00 §4.1, 14 A2, 04 W-STATUS-01).

test("the Verdict heading and its second lines come before the visit notices", () => {
  const html = renderToStaticMarkup(
    createElement(Verdict, {
      verdict: { text: "Nothing tracked is overdue. Next: annual, Mar 1, 2027.", emphasis: [[0, 26]], lines: ["1 entry read by AI is waiting for you."] },
      notices: createElement("div", { role: "status" }, "Is N734DM at the shop this week?"),
    }),
  );
  const h2 = html.indexOf("<h2");
  const line = html.indexOf("1 entry read by AI");
  const notice = html.indexOf('role="status"');
  assert.ok(h2 >= 0 && line > h2 && notice > line, html);
});

test("Status hands its notices to the Verdict instead of drawing them above it", () => {
  const src = readFileSync(new URL("../src/app/(v2)/v2/aircraft/[id]/status/page.tsx", import.meta.url), "utf8");
  const verdictAt = src.indexOf("<Verdict");
  assert.ok(verdictAt > 0);
  assert.match(src.slice(verdictAt, verdictAt + 300), /notices=\{/);
  assert.doesNotMatch(src, /\{errNote\}\{notices\}<\/div>\}\s*<Verdict/);
});
