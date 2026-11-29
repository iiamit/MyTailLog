import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { androidResourceStrings, sourceFiles } from "../../../packages/shared/scripts/check-strings.mjs";

// NAT-18 (06 §24 localisation): the owner-records and hangar screens read their copy from string resources, which the
// banned-word lint (TST-05) scans; no English sentence is left as a literal in the Compose code.
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const APP = "apps/android/app/src/main";
const SCREENS = ["OwnerRecordsScreens.kt", "PageIdentityReview.kt", "Hangar.kt"].map((f) => `${APP}/kotlin/com/mytaillog/app/${f}`);

/** String literals that read as English copy (a capitalised word, or two words), outside comments and imports. */
function copyLiterals(source) {
  const hits = [];
  source.split("\n").forEach((line, i) => {
    const t = line.trim();
    if (t.startsWith("//") || t.startsWith("*") || t.startsWith("/**") || t.startsWith("import ")) return;
    for (const m of line.matchAll(/"((?:[^"\\$]|\\.|\$\{[^}]*\}|\$[a-zA-Z_])*)"/g)) {
      const text = m[1];
      if (/[A-Z][a-z]|[a-z] [a-z]/.test(text) && !/^[a-z_]+$/.test(text)) hits.push(`${i + 1}: ${text}`);
    }
  });
  return hits;
}

// Data keys and a programmer check that never reaches the screen (the UI only sends valid periods).
const NOT_COPY = [
  /^[a-z][A-Za-z]+$/, // JSON keys: fileName, segmentId, canManage …
  /^annual-packet\?format=pdf/,
  /^C\$\{it\.s\("cylinder"\)\}/,
  /^Choose a valid reporting period\.$/,
];

test("owner-records and hangar Compose code has no copy literals", () => {
  for (const file of SCREENS) {
    const left = copyLiterals(readFileSync(join(ROOT, file), "utf8")).filter((h) => !NOT_COPY.some((re) => re.test(h.replace(/^\d+: /, ""))));
    assert.deepEqual(left, [], `${file} still has copy in code; move it to a strings*.xml file`);
  }
});

test("the owner and hangar string files exist, carry plurals where counts vary, and the banned-word lint scans them", () => {
  const scanned = new Set(sourceFiles(ROOT).map((p) => relative(ROOT, p).split(sep).join("/")));
  for (const name of ["strings_owner.xml", "strings_hangar.xml"]) {
    const file = `${APP}/res/values/${name}`;
    assert.ok(scanned.has(file), `${file} is not scanned by check-strings`);
    assert.ok(androidResourceStrings(readFileSync(join(ROOT, file), "utf8")).length > 20, `${file} looks empty`);
  }
  assert.match(readFileSync(join(ROOT, `${APP}/res/values/strings_owner.xml`), "utf8"), /<plurals name="owner_import_accepted">/);
});

test("no Compose copy call anywhere in the app takes an English literal", () => {
  const kt = sourceFiles(ROOT).filter((p) => relative(ROOT, p).split(sep).join("/").startsWith(`${APP}/kotlin/`) && p.endsWith(".kt"));
  assert.ok(kt.length > 20, "expected the app's Kotlin sources to be scanned");
  // The design system's copy-carrying calls (also when the literal sits on the next line) and accessibility labels.
  const COPY_CALL = /\b(?:Text|DButton|Note|Title|Lede|Field|Choice|DateRow|Empty)\(\s*"[A-Z]|contentDescription\s*=\s*"[A-Z]/g;
  const hits = [];
  for (const file of kt) {
    const source = readFileSync(file, "utf8");
    for (const m of source.matchAll(COPY_CALL)) {
      const lineStart = source.lastIndexOf("\n", m.index) + 1;
      if (source.slice(lineStart, m.index).trim().startsWith("//")) continue;
      hits.push(`${relative(ROOT, file)}:${source.slice(0, m.index).split("\n").length}`);
    }
  }
  assert.deepEqual(hits, [], "move these strings into a strings*.xml file");
});
