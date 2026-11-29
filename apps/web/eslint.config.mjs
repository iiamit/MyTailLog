import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// The D type scale (01 §5, src/ui/tokens.css --type-*-size): an arbitrary size in app/(v2) must be one of these, and
// Tailwind's own size steps (text-sm, text-xl, …) are not used there; prefer the role classes (text-body, text-small,
// text-caption, text-heading, …). 24px is the tablet board title (03 §15). WEB-24.
const TYPE_SCALE_PX = [12, 13, 14, 15, 16, 17, 20, 22, 24, 30];
const OFF_SCALE = `(^|[\\s:"'\`])text-(\\[(?!(${TYPE_SCALE_PX.join("|")})px\\])\\d+(\\.\\d+)?(px|rem|em)\\]|xs|sm|base|lg|xl|[2-9]xl)(?=$|[\\s!"'\`])`;
const offScaleMessage = "Off-scale type: use a type role (text-body, text-small, text-caption, text-heading, …) or a size on the D scale (01 §5).";

// Flat config (ESLint 10 / Next 16 — `next lint` was removed). Replaces the old
// .eslintrc.json (`extends: next/core-web-vitals` + the no-empty rule).
export default defineConfig([
  ...nextVitals,
  ...nextTs,
  // Ported from .eslintrc.json: ban silent `catch {}` (the CSP-regression lesson —
  // a swallowed error hid the pdf-worker break; see secure-by-default).
  { rules: { "no-empty": ["error", { allowEmptyCatch: false }] } },
  {
    files: ["src/app/\\(v2\\)/**/*.tsx", "src/app/\\(v2\\)/**/*.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        { selector: `Literal[value=/${OFF_SCALE}/]`, message: offScaleMessage },
        { selector: `TemplateElement[value.raw=/${OFF_SCALE}/]`, message: offScaleMessage },
      ],
    },
  },
  // The two designs' route trees never import each other: shared actions, loaders and components
  // live in lib/ or components/, so either tree can be retired without breaking the other. test/v2-cross-imports
  // checks the same rule over every file.
  {
    files: ["src/app/[(]v2[)]/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [{ group: ["@/app/(v1)/**", "**/(v1)/**"], message: "The new design must not import from the current design's tree; move shared code into lib/ or components/." }] }],
    },
  },
  {
    files: ["src/app/[(]v1[)]/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [{ group: ["@/app/(v2)/**", "**/(v2)/**"], message: "The current design must not import from the new design's tree; move shared code into lib/ or components/." }] }],
    },
  },
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts"]),
]);
