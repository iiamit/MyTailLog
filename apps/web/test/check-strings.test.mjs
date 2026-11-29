import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { checkStrings, tsxStrings, quotedStrings, androidResourceStrings, BANNED } from "../../../packages/shared/scripts/check-strings.mjs";

// TST-05 / 13 §7.2: the banned-word lint over web TSX, iOS Swift and Android strings (12 §3).
const SCRIPT = fileURLToPath(new URL("../../../packages/shared/scripts/check-strings.mjs", import.meta.url));

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), "check-strings-"));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  return root;
}

const CLEAN = {
  "apps/web/src/ui/Verdict.tsx": `import { airworthy } from "./legacy";\n// never say airworthy\nexport const V = ({ isCompliant }: { isCompliant: boolean }) => <p title="Status">Nothing tracked is overdue.</p>;\n`,
  "apps/ios/MyTailLog/Status/Verdict.swift": `// "airworthy" in a comment is fine\nlet airworthy = false\nText("Nothing tracked is overdue.")\n`,
  "apps/android/app/src/main/res/values/strings.xml": `<resources>\n  <!-- never "airworthy" -->\n  <string name="verdict_none">Nothing tracked is overdue.</string>\n</resources>\n`,
  "apps/android/app/src/main/kotlin/com/mytaillog/app/Verdict.kt": `val grounded = false // "grounded" in a comment\nText("Nothing tracked is overdue.")\n`,
};

test("the clean tree passes: identifiers, imports and comments are not copy", () => {
  const root = tree(CLEAN);
  try {
    const r = checkStrings({ root, allowlist: [] });
    assert.deepEqual(r.violations, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a seeded banned word fails on every platform, with file and line", () => {
  const root = tree({
    ...CLEAN,
    "apps/web/src/ui/Seed.tsx": `export const S = () => (\n  <p>\n    Your aircraft is airworthy\n  </p>\n);\nexport const T = (n: number) => \`\${n} items, seamless\`;\n`,
    "apps/ios/MyTailLog/Status/Seed.swift": `Text("Safe to fly")\n`,
    "apps/android/app/src/main/res/values/strings_seed.xml": `<resources>\n  <string name="a">Aircraft grounded</string>\n  <plurals name="b"><item quantity="one">Non-compliant item</item></plurals>\n</resources>\n`,
    "apps/android/app/src/main/kotlin/com/mytaillog/app/Seed.kt": `Text("Oops, something broke")\n`,
  });
  try {
    const { violations } = checkStrings({ root, allowlist: [] });
    const got = violations.map((v) => `${v.file}:${v.line}:${v.term}`).sort();
    assert.deepEqual(got, [
      "apps/android/app/src/main/kotlin/com/mytaillog/app/Seed.kt:1:Oops",
      "apps/android/app/src/main/res/values/strings_seed.xml:2:grounded",
      "apps/android/app/src/main/res/values/strings_seed.xml:3:compliant",
      "apps/ios/MyTailLog/Status/Seed.swift:1:safe to fly",
      "apps/web/src/ui/Seed.tsx:3:airworthy",
      "apps/web/src/ui/Seed.tsx:6:seamless",
    ]);
    // The command-line gate exits non-zero on the same tree.
    const cli = spawnSync(process.execPath, ["--input-type=module", "-e",
      `import { checkStrings } from ${JSON.stringify("file:///" + SCRIPT.replace(/\\/g, "/"))};
       const r = checkStrings({ root: ${JSON.stringify(root)}, allowlist: [] }); process.exit(r.violations.length ? 1 : 0);`]);
    assert.equal(cli.status, 1, String(cli.stderr));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the allowlist passes quoted paper voice with a reason, and reports entries nothing uses", () => {
  const root = tree({
    "apps/web/src/ui/Quote.tsx": `export const Q = () => <blockquote>Annual inspection. Found airworthy. Tach 2104.6</blockquote>;\n`,
  });
  try {
    const allowlist = [
      { file: "apps/web/src/ui/Quote.tsx", text: "Found airworthy", reason: "paper voice" },
      { file: "apps/web/src/ui/Gone.tsx", text: "magic", reason: "removed screen" },
    ];
    const r = checkStrings({ root, allowlist });
    assert.deepEqual(r.violations, []);
    assert.equal(r.allowed.length, 1);
    assert.deepEqual(r.stale.map((s) => s.file), ["apps/web/src/ui/Gone.tsx"]);
    // A different file is not covered by that entry.
    const other = checkStrings({ root, allowlist: [{ file: "apps/web/src/ui/Other.tsx", text: "Found airworthy", reason: "x" }] });
    assert.equal(other.violations.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("extractors: TSX literals and JSX text, Swift/Kotlin literals without comments, Android resources", () => {
  assert.deepEqual(tsxStrings(`import x from "magic";\ntype T = "airworthy";\nconst a = <b>Hi</b>;\nconst s = \`a \${1} b\`;`).map((s) => s.text), ["Hi", "a ", " b"]);
  assert.deepEqual(quotedStrings(`// "skip"\n/* "skip" */ let a = "keep \\"q\\""\nlet b = """\nmulti\n"""`).map((s) => s.text.trim()), ['keep \\"q\\"', "multi"]);
  assert.deepEqual(androidResourceStrings(`<string name="a">One</string><!-- <string name="b">Two</string> -->`).map((s) => s.text), ["One"]);
  assert.ok(BANNED.some(([t]) => t === "airworthy") && BANNED.some(([t]) => t === "AI-powered"));
});

test("today's tree passes with the committed allowlist", () => {
  const r = checkStrings();
  assert.deepEqual(r.violations, [], r.violations.map((v) => `${v.file}:${v.line} ${v.term}: ${v.text}`).join("\n"));
  assert.deepEqual(r.stale, [], "remove allowlist entries nothing matches");
});

test("copy built in web .ts files is scanned too; comments, types and .d.ts are not", () => {
  const root = tree({
    ...CLEAN,
    "apps/web/src/lib/share/seed.ts": `// airworthy in a comment\ntype Word = "airworthy";\nexport const summaryText = (n: number) => \`\${n} items, all compliant\`;\nexport const generic = <T,>(x: T) => x;\nexport const cast = <string>"Status";\n`,
    "apps/web/src/types/seed.d.ts": `declare const label: "Safe to fly";\n`,
  });
  try {
    const got = checkStrings({ root, allowlist: [] }).violations.map((v) => `${v.file}:${v.line}:${v.term}`);
    assert.deepEqual(got, ["apps/web/src/lib/share/seed.ts:3:compliant"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
