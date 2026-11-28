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
- **Sandbox note:** the agent sandbox has no pnpm — validate with plain
  `node` there (`node --check`, run the audit scripts directly); the
  `pnpm` steps run on the human's machine.
