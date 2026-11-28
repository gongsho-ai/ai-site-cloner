# AGENTS.md — working conventions for this repo

Static site mirrors (one dir per domain under `sites/`) plus the local
tooling and agent skills that built them. License: MIT (see `LICENSE`).
`sites/` is git-ignored working data (cloned sites land there); the
committed source is the tooling, skills, and config.

## Setup

Requires Node.js (`.nvmrc` pins the major; `engines` in `package.json` is
authoritative) and pnpm, which the machine provides — nothing else is
installed globally, ever. The fetch mirror also needs Docker, with the
agent user in the `docker` group (group changes apply at login only).

```sh
pnpm install                          # root dev tooling (eslint, prettier)
(cd .agents/skills/<skill>/scripts && pnpm install)   # per-skill deps
git config core.hooksPath .githooks   # pre-commit runs `pnpm lint`
```

Each skill keeps its own `package.json` + `pnpm-lock.yaml` + `node_modules`;
never hoist, share, or symlink dependencies between skills.

## Commands

| Command                                                                    | Purpose                                                             |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `pnpm serve -- --dir sites/<domain> [-- --port 8080]`                      | Serve one mirror locally                                            |
| `pnpm flatten -- --main-host <domain> [--src site-httrack]`                | Flatten a fresh HTTrack mirror (dst defaults to `sites/<domain>`)   |
| `pnpm lint`                                                                | eslint + prettier check (whole repo; commit gate, not a stage gate) |
| `pnpm format`                                                              | prettier rewrite (whole repo; then re-verify the site)              |
| `node <skill>/scripts/*-audit.mjs site`                                    | Skill audit passes (read-only)                                      |
| `node .agents/skills/site-cleanup/scripts/check-links.mjs sites/<domain>`  | Link gate, must exit 0                                              |
| `node .agents/skills/site-clone/scripts/write-manifest.mjs sites/<domain>` | Write the git-ignored `clone-report/<domain>/manifest.md` trail     |

## Verify after any change

1. Re-run the skill's own checks (audit clean, check-links exit 0).
2. Serve smoke test: `node .agents/skills/site-cleanup/scripts/smoke.mjs sites/<domain>` (exit 0 = every file 200; the server closes in-process, never `pkill`).
3. No per-stage repo gate. At the end of a pipeline run the orchestrator
   checks formatting scoped to the site only, then repeats 1–2:
   `prettier --check --ignore-path .prettierignore.sites "sites/<domain>/**/*.html"`
   (the `--write` form lives in site-optimize Pass 4; eslint has no
   first-party files to lint inside a mirror).
   (`pnpm lint` stays whole-repo and runs on every commit via `.githooks`.)

## Conventions

- **pnpm only.** No npm fallbacks anywhere, including skill docs.
- **Skills never install system software.** Local `pnpm install` inside a
  skill dir is fine; anything outside it (system packages, toolchains,
  global installs) is the human's job.
- **Stdlib-first tooling, cheerio for HTML.** Project scripts use Node
  stdlib only; skill helpers that parse HTML use cheerio (the house
  standard — no other HTML library).
- **ESM everywhere** (`type: module`), 2-space indent, LF, single quotes
  off (double quotes), semicolons, ~100 col — enforced by
  `.editorconfig`, `.prettierrc`, and `eslint.config.mjs`.
- **Page-relative links** in the mirror (portable across hosts and
  subpaths); never root-relative, never absolute to the origin.
- **Audit-first, SAFE vs REVIEW.** Destructive skill passes report first
  (mechanical vs needs-judgment), apply by hand, re-verify.
- **Commits** use Conventional Commits (`feat/`, `fix/`, `chore/` …).
- **Manifests stay local.** `sites/` and `clone-report/` are git-ignored
  working data; the committed source is tooling, skills, and config.
- **Prove deletions at runtime.** Coverage evidence upgrades REVIEW to
  delete; identical render-gate screenshots prove a removal changed nothing.

## Repo map

```text
.
├── AGENTS.md / README.md / LICENSE        docs & license
├── package.json, pnpm-lock.yaml            root dev tooling (eslint, prettier)
├── eslint.config.mjs, .prettierrc, .prettierignore, .editorconfig, .nvmrc
├── serve.js                                static file server (stdlib only)
├── flatten-httrack.js                      multi-host mirror flattener (stdlib only; --main-host)
├── .githooks/pre-commit                    commit gate (runs pnpm lint)
├── .agents/skills/
│   ├── site-clone/          orchestrator: SKILL.md + write-manifest.mjs (stdlib only, no install)
│   ├── site-fetch/          mirror + flatten + render gate (cheerio, playwright)
│   ├── site-cleanup/        organize + check-links + audit (cheerio)
│   ├── site-optimize/       optimize-audit + strip-comments + coverage (cheerio, terser, clean-css, playwright)
│   └── site-seo/            seo-audit + gen-discover (cheerio; gen-discover is stdlib-only)
├── sites/<domain>/          git-ignored mirrors (no tooling state inside)
└── clone-report/<domain>/   git-ignored reports: manifest.md + state JSON + screenshots/
```

## Script reference

| Script                                                            | Purpose                                                            | In → Out                                      |
| ----------------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------- |
| `site-fetch/scripts/detect-cms.mjs <site-dir>`                    | Fingerprint the CMS from page markup                               | mirror → `cms=<…>`, writes clone-report state |
| `site-clone/scripts/write-manifest.mjs <site-dir>`                | Re-run all checks, write the audit trail                           | mirror → `clone-report/<domain>/manifest.md`  |
| `site-fetch/scripts/render-compare.mjs <site-dir> [--live <url>]` | Fidelity gate: console/network errors + screenshots                | mirror → screenshots + render-compare.json    |
| `site-fetch/scripts/flatten.mjs <src> <dst> <main-host>`          | Flatten a raw HTTrack mirror                                       | mirror dir → servable tree + state file       |
| `site-fetch/scripts/verify-links.mjs <site-dir>`                  | Link gate (fetch stage)                                            | exit 0 = all local links resolve              |
| `site-fetch/scripts/serve-local.mjs <site-dir>`                   | Verify-time server (sniffs magic bytes for extensionless binaries) | serves on :8000                               |
| `site-fetch/scripts/localize-srcset.mjs <site-dir> <main-host>`   | Download `srcset`/responsive variants into the tree                | remote URLs → local files                     |
| `site-cleanup/scripts/organize.mjs <site-dir> [--dry-run]`        | Move assets under `assets/`, rewrite refs                          | mirror → organized mirror + manifest          |
| `site-cleanup/scripts/check-links.mjs <site-dir>`                 | Link gate, exit 0 = all local refs resolve                         | —                                             |
| `site-cleanup/scripts/smoke.mjs <site-dir>`                       | Serve smoke: every file 200 (closes in-process, never `pkill`)     | exit 0 = all 200                              |
| `site-cleanup/scripts/audit.mjs <site-dir>`                       | Recommend further removals (orphans, samples, trackers)            | SAFE vs REVIEW report                         |
| `site-optimize/scripts/optimize-audit.mjs <site-dir>`             | Recommend dead-weight + mergeable-CSS removal                      | SAFE vs REVIEW report                         |
| `site-optimize/scripts/collect-coverage.mjs <site-dir>`           | Runtime CSS/JS usage evidence (read-only)                          | mirror → coverage.json                        |
| `site-optimize/scripts/strip-comments.mjs <site-dir> [--dry-run]` | Strip all comments (HTML/CSS/JS, keeps `/*!`)                      | mirror → comment-free mirror                  |
| `site-seo/scripts/seo-audit.mjs <site-dir> [--json]`              | SEO gaps (titles, descriptions, OG/Twitter, canonicals)            | exit 0 = clean                                |
| `site-seo/scripts/gen-discover.mjs <site-dir> <base-url>`         | Write `robots.txt` + `sitemap.xml` + `llms.txt`                    | —                                             |
| `serve.js [--dir …]`                                              | General local static server                                        | serves any dir                                |
| `flatten-httrack.js --main-host …`                                | Root-level HTTrack flattener (stdlib)                              | mirror dir → `sites/<domain>`                 |
