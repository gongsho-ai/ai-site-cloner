# site-cloner — static mirrors, one dir per domain

Clone any site into clean, verified static HTML and host it anywhere. Each
mirror lives in `sites/<domain>/` (git-ignored working data); the committed
source is the tooling, the agent skills, and the config.
No build step; the runtime has no dependencies beyond Node.js 18+ (stdlib only).
Dev tooling (lint/format) installs once via `pnpm install` and needs Node 20.19+.
Commit gate: `git config core.hooksPath .githooks` (runs `pnpm lint` on every commit).

## Requirements

- **Node.js 18+** (stdlib-only runtime; dev tooling needs 20.19+, see `.nvmrc`)
- **pnpm** (provided by the machine) — `pnpm install` once at root for
  lint/format, plus once per skill `scripts/` dir for that skill's deps
- **Skill runtime deps:** cheerio, declared in each skill's
  `scripts/package.json` — nothing global, never system packages
- **Optional, only for the jobs that need them:** Docker (HTTrack re-clones),
  xmllint (strict sitemap check — skipped if absent)

## Layout

- `sites/<domain>/` — one static website per domain (served as-is)
- `serve.js` / `flatten-httrack.js` — local server; HTTrack flattener
- `.agents/skills/` — the pipeline, as agent skills (each with own `package.json`,
  `pnpm-lock.yaml`, install via `pnpm install` in its `scripts/` dir)
- `package.json` — `pnpm serve` / `pnpm flatten` / `pnpm lint` / `pnpm format`
- `AGENTS.md` — working conventions for agents

## Pipeline — which skill to call

Work in order; each skill states its own verify pass, and every pass ends
with the repo gate (`pnpm lint`, fix with `pnpm format`).

1. **Clone** (`site-clone` skill): detects the CMS, then runs each
   stage below as a subagent in order. **Fetch** (`site-fetch`):
   mirror the live site, flatten the multi-host output into
   `sites/<domain>/`.
2. **Clean up** — call the `site-cleanup` skill: move every non-page asset
   under `assets/`, rewrite references, strip feeds/comments/platform tags.
3. **Optimize** — call the `site-optimize` skill: audit dead CSS/JS/meta and
   mergeable style runs, strip what the pages don't need.
4. **SEO** — call the `site-seo` skill: fix titles/descriptions/cards, generate
   `robots.txt`, `sitemap.xml`, `llms.txt`.
5. **Verify** — check-links exit 0, audits clean, serve smoke test all-200.
6. **Record** — `node .agents/skills/site-clone/scripts/write-manifest.mjs sites/<domain>`
   writes the git-ignored `<domain>.manifest.md`: CMS, inventory, every check's output.

## Run locally

```sh
pnpm serve -- --dir sites/bluestranger.com
# open http://127.0.0.1:8000/
```

Options: `--port 8080`, `--host 0.0.0.0`, `--dir sites/<domain>`, `--open`.

## Development

**Setup.** Node 20.19+ and pnpm. Then:

```sh
pnpm install                          # root dev tooling (eslint, prettier)
(cd .agents/skills/<skill>/scripts && pnpm install)   # per-skill deps
git config core.hooksPath .githooks   # pre-commit runs `pnpm lint`
```

**Adding a mirror.** Run the pipeline (`site-clone` skill) against the new
domain. Output lands in git-ignored `sites/<domain>/`; finish with
`write-manifest.mjs` so `<domain>.manifest.md` records the run.

**Adding CMS support.** Add detection markers to
`site-fetch/scripts/detect-cms.mjs`, then add a matching subsection to each
skill's `## CMS specifics` (fetch, cleanup, optimize; seo stays generic
unless a real per-CMS quirk appears).

**Checks.** Every skill verify pass, then `pnpm lint` (`pnpm format` to fix).
Commits use Conventional Commits; the hook enforces the gate.

## Notes

- Each mirror is a point-in-time snapshot; likes keep pointing at the
  live site, while comments, feeds, and search were stripped (bluestranger.com).

## License

MIT — see [LICENSE](./LICENSE).
