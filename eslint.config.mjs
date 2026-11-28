// Repo lint: ESLint recommended rules for all first-party scripts
// (root tooling + every skill's scripts/). Vendor code under site/assets/
// is excluded — never lint or reformat third-party bundles. Stage-1
// (pre-organize) mirrors keep vendor bundles under dotted CDN host dirs
// (e.g. sites/<domain>/static1.squarespace.com/…); those are excluded too.
// WordPress.com stage-1 mirrors keep vendor bundles under upstream
// wp-content/ and _static/ dirs; those are excluded too.
// Run from the repo root: `pnpm lint` (fix style with `pnpm format`).
import js from "@eslint/js";

export default [
  js.configs.recommended,
  {
    ignores: [
      "sites/**/assets/**",
      "sites/*/*.*/**",
      "sites/*/wp-content/**",
      "sites/*/_static/**",
    ],
  },
  {
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: {
        AbortSignal: "readonly",
        Buffer: "readonly",
        URL: "readonly",
        URLSearchParams: "readonly",
        clearTimeout: "readonly",
        console: "readonly",
        // Browser-context only: page.evaluate() callbacks in Playwright scripts.
        document: "readonly",
        fetch: "readonly",
        process: "readonly",
        setInterval: "readonly",
        setTimeout: "readonly",
        window: "readonly",
      },
    },
  },
];
