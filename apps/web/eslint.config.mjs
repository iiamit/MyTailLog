import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// Flat config (ESLint 10 / Next 16 — `next lint` was removed). Replaces the old
// .eslintrc.json (`extends: next/core-web-vitals` + the no-empty rule).
export default defineConfig([
  ...nextVitals,
  ...nextTs,
  // Ported from .eslintrc.json: ban silent `catch {}` (the CSP-regression lesson —
  // a swallowed error hid the pdf-worker break; see secure-by-default).
  { rules: { "no-empty": ["error", { allowEmptyCatch: false }] } },
  // The two designs' route trees never import each other (web-gap §5 P2): shared actions, loaders and components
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
