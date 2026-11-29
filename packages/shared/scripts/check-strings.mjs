#!/usr/bin/env node
// Banned-word lint over user-facing copy (00 §3.1, 12 §1 and §3, 13 §7.2).
//   node packages/shared/scripts/check-strings.mjs            scan the repo, exit 1 on a violation
//   node packages/shared/scripts/check-strings.mjs --list     also print every allowlisted hit
//
// Scans the strings people read, not identifiers or comments:
//   web      apps/web/src/**/*.{tsx,ts}     JSX text and string/template literals (TypeScript parser);
//                                           .ts holds copy too (summary text, status words, digests)
//   iOS      apps/ios/{MyTailLog,MyTailLogWidgets}/**/*.swift, *.xcstrings, *.strings
//   Android  apps/android/**/src/main/res/values*/strings*.xml and app/src/main/**/*.kt literals
//
// The words are 12 §3's "Never" list, the voice rule against "Oops" (12 §1), and two
// entries of the "instead of" table that only ever mean a verdict ("non-compliant", and
// "Airworthiness" used as a label). The rest of that table ("record", "item", "file"...) is
// style guidance with legitimate uses and stays a review matter. Quoted paper voice (a mechanic's
// "found airworthy"), the 14 CFR 91.417 disclaimer, the owner's own "Ground" squawk label
// and words like "magic link" are allowed through check-strings.allow.json, one reason each.
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const SCRIPT_ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
export const DEFAULT_ALLOWLIST = join(SCRIPT_ROOT, "packages/shared/scripts/check-strings.allow.json");

/** [term, regex source]; matched case-insensitively on word boundaries. */
export const BANNED = [
  ["airworthy", String.raw`\bairworthy\b`],
  // "Airworthiness" as a label (a section or column name, 12 §3 "instead of"). Regulatory nouns such as
  // "airworthiness directive" or "airworthiness certificate" and the disclaimer's "not an airworthiness
  // determination" are fine, so only the bare word as a whole string counts.
  ["Airworthiness (as a label)", String.raw`^\s*airworthiness\s*$`],
  ["legal to fly", String.raw`\blegal(?:ly)? to fly\b`],
  ["compliant", String.raw`\b(?:non-?)?compliant\b`],
  ["grounded", String.raw`\bgrounded\b`],
  ["safe to fly", String.raw`\bsafe to fly\b`],
  ["certified", String.raw`\bcertified\b`],
  ["guaranteed", String.raw`\bguaranteed\b`],
  ["100% accurate", String.raw`100\s?% accurate`],
  ["smart", String.raw`\bsmart\b`],
  ["magic", String.raw`\bmagic(?:al)?\b`],
  ["revolutionary", String.raw`\brevolutionary\b`],
  ["seamless", String.raw`\bseamless(?:ly)?\b`],
  ["effortless", String.raw`\beffortless(?:ly)?\b`],
  ["AI-powered", String.raw`\bAI[- ]powered\b`],
  ["insights", String.raw`\binsights?\b`],
  ["Oops", String.raw`\boops\b`],
];
const PATTERNS = BANNED.map(([term, src]) => [term, new RegExp(src, "i")]);

// ------------------------------------------------------------------ files
const SKIP_DIRS = new Set(["node_modules", ".next", "build", "dist", ".gradle", "test", "tests", "androidTest", "fixtures", "__tests__"]);
function walk(dir, keep, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (!SKIP_DIRS.has(name) && !name.endsWith("Tests") && !name.endsWith("UITests")) walk(p, keep, out);
    } else if (keep(p)) out.push(p);
  }
  return out;
}

export function sourceFiles(root) {
  const web = walk(join(root, "apps/web/src"), (p) => p.endsWith(".tsx") || (p.endsWith(".ts") && !p.endsWith(".d.ts")));
  const ios = ["MyTailLog", "MyTailLogWidgets"].flatMap((d) =>
    walk(join(root, "apps/ios", d), (p) => /\.(swift|xcstrings|strings)$/.test(p)));
  const androidRes = walk(join(root, "apps/android"), (p) => {
    const parts = p.split(sep);
    return /^strings.*\.xml$/.test(parts.at(-1)) && /^values/.test(parts.at(-2) ?? "") && parts.includes("main");
  });
  const androidKt = walk(join(root, "apps/android/app/src/main"), (p) => p.endsWith(".kt"));
  return [...web, ...ios, ...androidRes, ...androidKt];
}

// ------------------------------------------------------------- extraction
let tsModule;
function typescript() {
  tsModule ??= createRequire(join(SCRIPT_ROOT, "apps/web/package.json"))("typescript");
  return tsModule;
}

/** User-visible strings of a TSX or TS file as [{ line, text }]. Imports, type literals and comments are skipped. */
export function tsxStrings(source, fileName = "file.tsx") {
  const ts = typescript();
  const kind = fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, kind);
  const out = [];
  const add = (node, text) => {
    if (text.trim()) out.push({ line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text });
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isLiteralTypeNode(node)) return;
    if (ts.isJsxText(node)) add(node, node.text);
    else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) add(node, node.text);
    else if (ts.isTemplateExpression(node)) {
      add(node.head, node.head.text);
      for (const span of node.templateSpans) add(span.literal, span.literal.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** Double-quoted (and triple-quoted) literals of Swift or Kotlin source, comments removed. */
export function quotedStrings(source) {
  const out = [];
  const lineAt = (i) => source.slice(0, i).split("\n").length;
  const re = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"""([\s\S]*?)"""|"((?:[^"\\\n]|\\.)*)"/g;
  for (let m; (m = re.exec(source)); ) {
    const text = m[1] ?? m[2];
    if (text != null && text.trim()) out.push({ line: lineAt(m.index), text });
  }
  return out;
}

/** <string>, <item> and <plurals> text of an Android resource file. */
export function androidResourceStrings(source) {
  const out = [];
  const noComments = source.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, " "));
  const re = /<(string|item)\b[^>]*>([\s\S]*?)<\/\1>/g;
  for (let m; (m = re.exec(noComments)); ) {
    const text = m[2].replace(/<!\[CDATA\[|\]\]>/g, "").replace(/\\'/g, "'");
    if (text.trim()) out.push({ line: noComments.slice(0, m.index).split("\n").length, text });
  }
  return out;
}

/** Values of an .xcstrings catalog (source strings and every localization). */
export function xcstringsStrings(source) {
  const out = [];
  const json = JSON.parse(source);
  for (const [key, entry] of Object.entries(json.strings ?? {})) {
    out.push({ line: 1, text: key });
    const visit = (n) => {
      if (n && typeof n === "object") {
        if (typeof n.value === "string") out.push({ line: 1, text: n.value });
        Object.values(n).forEach(visit);
      }
    };
    visit(entry);
  }
  return out;
}

export function stringsOf(file, source) {
  if (file.endsWith(".tsx") || file.endsWith(".ts")) return tsxStrings(source, file);
  if (file.endsWith(".xml")) return androidResourceStrings(source);
  if (file.endsWith(".xcstrings")) return xcstringsStrings(source);
  return quotedStrings(source); // .swift, .kt, .strings
}

// --------------------------------------------------------------- the gate
/** Allowlist entries: { file, text, reason }. `file` is a repo path or a prefix ending in "/"; `text` a regex. */
export function loadAllowlist(path) {
  if (!path || !existsSync(path)) return [];
  const raw = JSON.parse(readFileSync(path, "utf8"));
  const entries = Array.isArray(raw) ? raw : raw.allow ?? [];
  for (const e of entries) {
    if (!e.file || !e.text || !e.reason) throw new Error(`Allowlist entry needs file, text and reason: ${JSON.stringify(e)}`);
  }
  // Reviewed repository patterns, never application or user input.
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
  return entries.map((e) => ({ ...e, re: new RegExp(e.text, "i"), used: 0 }));
}

const fileMatches = (pattern, file) => (pattern.endsWith("/") ? file.startsWith(pattern) : file === pattern);

/** { violations, allowed, stale } for the tree under `root`. Paths are repo-relative with "/". */
export function checkStrings({ root = SCRIPT_ROOT, allowlist = DEFAULT_ALLOWLIST, files } = {}) {
  // Same repository-owned allowlist, supplied directly by the gate tests.
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
  const allow = Array.isArray(allowlist) ? allowlist.map((e) => ({ ...e, re: new RegExp(e.text, "i"), used: 0 })) : loadAllowlist(allowlist);
  const violations = [];
  const allowed = [];
  for (const abs of files ?? sourceFiles(root)) {
    const file = relative(root, abs).split(sep).join("/");
    for (const { line, text: raw } of stringsOf(file, readFileSync(abs, "utf8"))) {
      // JSX text wraps across source lines; match and allowlist the words as rendered.
      const text = raw.replace(/\s+/g, " ").trim();
      for (const [term, re] of PATTERNS) {
        if (!re.test(text)) continue;
        const hit = { file, line, term, text: text.slice(0, 160) };
        const entry = allow.find((e) => fileMatches(e.file, file) && e.re.test(text));
        if (entry) {
          entry.used++;
          allowed.push({ ...hit, reason: entry.reason });
        } else violations.push(hit);
      }
    }
  }
  const stale = allow.filter((e) => e.used === 0).map(({ file, text, reason }) => ({ file, text, reason }));
  return { violations, allowed, stale };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { violations, allowed, stale } = checkStrings();
  if (process.argv.includes("--list")) for (const a of allowed) console.log(`allowed  ${a.file}:${a.line}  "${a.term}"  (${a.reason})`);
  for (const s of stale) console.warn(`::warning file=packages/shared/scripts/check-strings.allow.json::Unused allowlist entry for ${s.file}: /${s.text}/`);
  for (const v of violations) {
    console.error(`::error file=${v.file},line=${v.line}::Banned word "${v.term}" in user-facing copy: ${v.text}`);
  }
  console.log(`check-strings: ${violations.length} violation(s), ${allowed.length} allowlisted, ${stale.length} unused allowlist entr${stale.length === 1 ? "y" : "ies"}.`);
  if (violations.length) {
    console.error("Reword the copy (12-copy-and-voice.md §3) or, for quoted paper voice and required legal text, add an entry with a reason to packages/shared/scripts/check-strings.allow.json.");
    process.exit(1);
  }
}
