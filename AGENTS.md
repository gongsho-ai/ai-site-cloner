# AGENTS.md — working conventions for this repo

Static site mirrors (one dir per domain under `sites/`) plus the local
tooling and agent skills that built them. License: MIT (see `LICENSE`).
`sites/` is git-ignored working data (cloned sites land there); the
committed source is the tooling, skills, and config.

## Setup

Requires Node.js (`.nvmrc` pins the major; `engines` in `package.json` is
authoritative) and pnpm, which the machine provides — nothing else is
installed globally, ever.

```sh
pnpm install                          # root dev tooling (eslint, prettier)
(cd .agents/skills/<skill>/scripts && pnpm install)   # per-skill deps
git config core.hooksPath .githooks   # pre-commit runs `pnpm lint`
```

Each skill keeps its own `package.json` + `pnpm-lock.yaml` + `node_modules`;
never hoist, share, or symlink dependencies between skills.

## Commands

| Command                                                                    | Purpose                                                           |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `pnpm serve -- --dir sites/<domain> [-- --port 8080]`                      | Serve one mirror locally                                          |
| `pnpm flatten -- --main-host <domain> [--src site-httrack]`                | Flatten a fresh HTTrack mirror (dst defaults to `sites/<domain>`) |
| `pnpm lint`                                                                | eslint + prettier check (whole repo)                              |
| `pnpm format`                                                              | prettier rewrite (then re-run the checks below)                   |
| `node <skill>/scripts/*-audit.mjs site`                                    | Skill audit passes (read-only)                                    |
| `node .agents/skills/site-cleanup/scripts/check-links.mjs sites/<domain>`  | Link gate, must exit 0                                            |
| `node .agents/skills/site-clone/scripts/write-manifest.mjs sites/<domain>` | Write the git-ignored `<domain>.manifest.md` audit trail          |

## Verify after any change

1. Re-run the skill's own checks (audit clean, check-links exit 0).
2. Serve smoke test: every page plus all local refs return 200, no 404s.
3. `pnpm lint` from the repo root (`pnpm format` to fix, then repeat 1–2).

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
- **Manifests stay local.** `sites/` and `*.manifest.md` are git-ignored
  working data; the committed source is tooling, skills, and config.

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
│   ├── site-clone/          orchestrator: SKILL.md + detect-cms.mjs + write-manifest.mjs (stdlib only, no install)
│   ├── site-fetch/          mirror + flatten (cheerio)
│   ├── site-cleanup/        organize + check-links + audit (cheerio)
│   ├── site-optimize/       optimize-audit + strip-comments (cheerio, terser, clean-css)
│   └── site-seo/            seo-audit + gen-discover (cheerio; gen-discover is stdlib-only)
├── sites/<domain>/          git-ignored mirrors + .pipeline.json (cms + evidence)
└── <domain>.manifest.md     git-ignored audit trails (inventory + every check's output)
```

## Script reference

| Script                                                            | Purpose                                                            | In → Out                                         |
| ----------------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------ |
| `site-fetch/scripts/detect-cms.mjs <site-dir>`                    | Fingerprint the CMS from page markup                               | mirror → `cms=<…>`, writes `.pipeline.json`      |
| `site-clone/scripts/write-manifest.mjs <site-dir>`                | Re-run all checks, write the audit trail                           | mirror → `<domain>.manifest.md`                  |
| `site-fetch/scripts/flatten.mjs <src> <dst> <main-host>`          | Flatten a raw HTTrack mirror                                       | mirror dir → servable tree + `.mirror-info.json` |
| `site-fetch/scripts/verify-links.mjs <site-dir>`                  | Link gate (fetch stage)                                            | exit 0 = all local links resolve                 |
| `site-fetch/scripts/serve-local.mjs <site-dir>`                   | Verify-time server (sniffs magic bytes for extensionless binaries) | serves on :8000                                  |
| `site-fetch/scripts/localize-srcset.mjs`                          | Download `srcset`/responsive variants into the tree                | remote URLs → local files                        |
| `site-cleanup/scripts/organize.mjs <site-dir> [--dry-run]`        | Move assets under `assets/`, rewrite refs                          | mirror → organized mirror + manifest             |
| `site-cleanup/scripts/check-links.mjs <site-dir>`                 | Link gate, exit 0 = all local refs resolve                         | —                                                |
| `site-cleanup/scripts/audit.mjs <site-dir>`                       | Recommend further removals (orphans, samples, trackers)            | SAFE vs REVIEW report                            |
| `site-optimize/scripts/optimize-audit.mjs <site-dir>`             | Recommend dead-weight + mergeable-CSS removal                      | SAFE vs REVIEW report                            |
| `site-optimize/scripts/strip-comments.mjs <site-dir> [--dry-run]` | Strip all comments (HTML/CSS/JS, keeps `/*!`)                      | mirror → comment-free mirror                     |
| `site-seo/scripts/seo-audit.mjs <site-dir> [--json]`              | SEO gaps (titles, descriptions, OG/Twitter, canonicals)            | exit 0 = clean                                   |
| `site-seo/scripts/gen-discover.mjs <site-dir> <base-url>`         | Write `robots.txt` + `sitemap.xml` + `llms.txt`                    | —                                                |
| `serve.js [--dir …]`                                              | General local static server                                        | serves any dir                                   |
| `flatten-httrack.js --main-host …`                                | Root-level HTTrack flattener (stdlib)                              | mirror dir → `sites/<domain>`                    |
