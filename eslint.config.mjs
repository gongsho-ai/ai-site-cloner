// Repo lint: ESLint recommended rules for all first-party scripts
// (root tooling + every skill's scripts/). Vendor code under site/assets/
// is excluded — never lint or reformat third-party bundles.
// Run from the repo root: `pnpm lint` (fix style with `pnpm format`).
import js from "@eslint/js";

export default [
  js.configs.recommended,
  {
    ignores: ["sites/**/assets/**"],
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
        fetch: "readonly",
        process: "readonly",
        setInterval: "readonly",
        setTimeout: "readonly",
      },
    },
  },
];
