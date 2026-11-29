import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";

// WEB-24 polish (design-critic F15, F17, F19, F21).

const web = fileURLToPath(new URL("..", import.meta.url));
const read = (p: string) => readFileSync(join(web, p), "utf8");
const walk = (d: string): string[] =>
  readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : /\.tsx?$/.test(n) ? [join(d, n)] : []));

test("the off-scale type lint flags Tailwind size steps and off-scale px sizes in app/(v2), and nothing else", async () => {
  const eslint = new ESLint({ cwd: web });
  const lint = async (code: string, file = "src/app/(v2)/v2/lint-probe.tsx") =>
    (await eslint.lintText(code, { filePath: join(web, file) }))[0].messages.filter((m) => m.ruleId === "no-restricted-syntax");
  for (const bad of ['"text-xl font-semibold"', '"mb-3 text-lg"', '"text-sm text-ink-2"', '"text-[18px]"', '"max-lg:text-[11px]"', "`p-2 text-[19px] ${x}`"]) {
    assert.equal((await lint(`const x = 1; export const c = ${bad};`)).length, 1, bad);
  }
  for (const ok of ['"text-small text-ink-2"', '"text-[15px]"', '"md:max-lg:text-[12px]"', '"text-heading"', '"text-on-board text-ink"', '"text-[24px] leading-tight"']) {
    assert.equal((await lint(`export const c = ${ok};`)).length, 0, ok);
  }
  // The rule is scoped to the new design; v1 pages keep their own scale.
  assert.equal((await lint('export const c = "text-xl";', "src/app/(v1)/lint-probe.tsx")).length, 0);
});

test("the Costs and Inbox screens use type roles and ui/Form.tsx fields", () => {
  for (const p of ["src/app/(v2)/v2/aircraft/[id]/costs/CostsClient.tsx", "src/app/(v2)/v2/aircraft/[id]/inbox/InboxClient.tsx"]) {
    const src = read(p);
    assert.doesNotMatch(src, /\btext-(sm|lg|xl)\b/, p);
    assert.doesNotMatch(src, /<label className="block">\s*\n\s*[A-Z]/, `${p}: raw labelled inputs`);
    assert.match(src, /<Field label=/, p);
  }
  assert.doesNotMatch(read("src/app/(v2)/v2/aircraft/[id]/costs/CostsClient.tsx"), /className="p-3 underline"/, "Export CSV is a Button");
});

test("table row actions are size m (40px and up, 14 A8)", () => {
  assert.match(read("src/ui/StatusSpread.tsx"), /due-action[\s\S]{0,200}buttonClass\("secondary", "m"\)/);
  assert.doesNotMatch(read("src/ui/StatusSpread.tsx"), /due-action[\s\S]{0,200}buttonClass\("secondary", "s"\)/);
});

test("KeyHint is weight 600 (14 A4)", () => {
  const hint = /export function KeyHint[\s\S]*?className=\{`key-hint ([^`$]*)/.exec(read("src/ui/Rail.tsx"))?.[1] ?? "";
  assert.match(hint, /\bfont-semibold\b/);
  assert.doesNotMatch(hint, /\bfont-medium\b/);
});

test("Literata (paper voice) text is shown without quotation marks (12 §2)", () => {
  // The mechanic link (v1 route group) also sets its excerpts in the D paper face (fontsV2), so it is held to the same rule.
  const files = [...walk(join(web, "src/app/(v2)")), join(web, "src/ui/share/Articles.tsx"), join(web, "src/app/(v1)/m/[token]/page.tsx")];
  const quoted = files.flatMap((f) =>
    read(relative(web, f))
      .split("\n")
      .map((line, i) => ({ line, at: `${relative(web, f)}:${i + 1}` }))
      .filter(({ line }) => /(font-paper|text-paper)[^>]*>\s*(&ldquo;|“)/.test(line))
      .map(({ at }) => at),
  );
  assert.deepEqual(quoted, []);
});

test("tablet IconRail tab labels wrap inside the 72px tab instead of overflowing it (WEB-19)", () => {
  const rail = read("src/ui/Rail.tsx");
  const label = /<span className="(text-tab [^"]*)">\s*\{t\.label\}/.exec(rail)?.[1];
  assert.ok(label, "the SectionTab label span");
  for (const c of ["md:max-lg:max-w-full", "md:max-lg:text-center", "md:max-lg:break-words", "md:max-lg:hyphens-auto"]) assert.ok(label!.split(" ").includes(c), c);
});

test("the hangar offers Add and Import once: header buttons with aircraft, dash-free cards only when empty", () => {
  const page = read("src/app/(v2)/v2/hangar/page.tsx");
  const client = read("src/app/(v2)/v2/hangar/HangarClient.tsx");
  assert.doesNotMatch(page + client, /border-dashed/);
  assert.match(page, /<ImportCard compact \/>/);
  assert.match(page, /<Button variant="primary" href="\/aircraft\/new">Add an aircraft<\/Button>/);
  // The cards render only in the empty branch.
  assert.match(page, /\{empty \? \(\s*<div className="grid gap-2\.5">\s*\{addCard\}\s*<ImportCard \/>/);
});
