---
name: site-optimize
description: Strip dead weight from a static HTML mirror so it is clean enough to host — dead CSS/JS, junk meta, dead backend chrome. CMS-agnostic.
---

# Site Optimize

Remove what an organized static mirror (WordPress, Squarespace, or any other
CMS) no longer needs to render on a plain hosting platform: dead head CSS and
scripts, junk meta tags, and dead backend chrome. Audit-first like Pass 5 of
site-cleanup: the script recommends, you apply by hand, then re-verify.

## When to use

- Pages carry far more head markup than they need (20+ scripts, 15+ inline
  style blocks, junk meta) left over from the CMS that built them.
- The mirror is already organized (site-cleanup done); this is the
  hosting-readiness pass.
- Works on any CMS mirror: the registry below names WordPress and Squarespace
  patterns explicitly and falls back to generic mount-absent rules.

## Setup

Helpers live in the skill dir at `<skill-dir>/scripts/`, with dependencies
declared in `scripts/package.json`. The machine provides pnpm — install once
(isolated to the skill dir, nothing global):

```sh
cd <skill-dir>/scripts && pnpm install
```

This leaves `node_modules/` and `pnpm-lock.yaml` in the skill scripts dir.

## Pass 1 — Audit (recommendations for dead weight)

Run any time after site-cleanup; re-run after every pruning round, since each
round orphans new dead code:

```sh
node <skill-dir>/scripts/optimize-audit.mjs <site-dir>
```

Runtime corroboration (headless Chromium, read-only, exit 0 always):

```sh
node <skill-dir>/scripts/collect-coverage.mjs <site-dir>
```

This loads every real page with CSS/JS coverage, scrolls to trigger lazy handlers, and writes `clone-report/<domain>/coverage.json` — per-file used/total bytes across pages. A fully-unused local file corroborates an orphan/dead finding (upgrade REVIEW to delete); it never orders a delete on its own. After deleting, re-run the fetch render gate and byte-compare `clone-report/<domain>/screenshots/` against the pre-delete set — identical pixels prove the removal changed nothing.

The script is read-only (exit 0 always) and prints two groups:

| Class                                                         | Group  | Meaning                                                                                                                                                                                                                                             |
| ------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dead-css` (SAFE)                                             | SAFE   | `<style>` block whose classes/ids appear nowhere in the page markup or scripts — delete the block                                                                                                                                                   |
| `dead-emoji-loader`, `dead-rtl-loader`, `dead-search-sampler` | SAFE   | Loader plus its settings with the guard proven (zero emoji chars in visible text; no `dir=rtl`; no search UI and unconsumed vars) — remove loader together with its settings                                                                        |
| `dead-onload-shim`                                            | SAFE   | Inline legacy `window.onload` chainer (`function addLoadEvent(func)`) defined but never called — delete the whole `<script>` block (REVIEW when callers exist on the page)                                                                          |
| `legacy-cdata-wrapper`                                        | REVIEW | Any inline `<script>` containing CDATA markers (`<![CDATA[` / `]]>`, including `/*`-commented forms) — strip-comments removes the markers; delete the whole block by hand only if its code is dead (dead shim inside reports SAFE)                  |
| `junk-meta`                                                   | SAFE   | Nonstandard keys, empty `content`/`alt` on tags that require values, CMS boilerplate values — delete the tag (or write real copy)                                                                                                                   |
| `dead-css` (REVIEW)                                           | REVIEW | Classes absent from markup but named in script text (possible dynamic use, e.g. carousel) — confirm, then delete                                                                                                                                    |
| `dead-runtime`, `remote-login`                                | REVIEW | Script whose required markup is absent, or backend flow inert without a live CMS — drop the include/block together with its settings                                                                                                                |
| `mergeable-css`                                               | REVIEW | Runs of adjacent inline `<style>` with none of the blockers (no `media`, id-only attrs, no `@import`/`@charset`, ids unreferenced) — concatenate CSS in document order into one `<style id="merged-inline-css">`, drop ids and `sourceURL` comments |
| `dynamic-injector`                                            | REVIEW | Inline script that injects `link`/`script`/`img` at runtime with site-relative target(s) absent from the mirror (invisible to static checkers) — remove the block if the feature it serves is gone                                                  |
| `orphan-settings`                                             | REVIEW | Inline `*-js-before` / `*-js-extra` / `*-js-after` config block whose main script (same id minus suffix, or matching `src`) is absent — remove the block with its `sourceURL` companion line (leaving settings without their loader throws)         |
| `actionbar` / body chrome                                     | REVIEW | Visible chrome (action bars, reader/login links) — removing changes what visitors see; decide explicitly, never auto-strip                                                                                                                          |

Squarespace patterns (`yui`/`sqs` bundles, `templateVersion` markers) follow
the same mount-absent rule but stay REVIEW until proven on a real Squarespace
mirror. Anything the script cannot prove dead stays silent.

Deliberately NOT flagged: scripts with live visible UI, stylesheets with
bare-element selectors (cannot be proven dead), and trackers/orphans (Pass 5
`audit.mjs` territory).

## Pass 2 — Apply (by hand, in dependency order)

Apply the recommendations you accept (delete blocks, drop includes, strip
tags). Rules learned the hard way:

- Remove a loader **together with** its settings block. Removing settings
  without the loader (or vice versa) throws errors or leaves dead weight.
- Keep a `/tmp/<name>-backup` of the tree (no VCS here); moves are in-place.
- After each round, re-run the audit — each round orphans new dead code
  (e.g. removing the emoji loader frees its companion CSS).

## Pass 3 — Strip comments

Remove every comment — HTML comments in pages, CSS comments in `<style>`
and `.css`, JS comments in `<script>` and `.js`. License headers (`/*! … */`)
are always kept. Parse-and-reprint only: no compression, no mangling, no
rule merging (your formatter owns the layout). The dry run is always first:

```sh
node <skill-dir>/scripts/strip-comments.mjs <site-dir> --dry-run
node <skill-dir>/scripts/strip-comments.mjs <site-dir>
```

## Pass 4 — Format the mirror (toward the end, run by hand)

The repo lint gate skips `sites/` (git-ignored working data), so mirror
formatting is a deliberate final step, not a pre-commit check. Run it after
all stripping is done:

```sh
prettier --write --ignore-path .prettierignore.sites "sites/<domain>/**/*.html"
```

`.prettierignore.sites` (repo root) replaces the default ignore files for this
run — that's what lets prettier see past the `sites/` gitignore entry while
still skipping vendor bundles under `assets/` and any `node_modules`. Review
the diff, then re-verify (Pass 5) — formatting must not change rendering, only
whitespace.

Back up first (`cp -r <site-dir> /tmp/<name>-backup`); moves are in-place.
Exit 0 means every file processed, exit 1 lists files that failed to parse
(those are left untouched — report them, don't hand-edit around them).
Comments inside `<noscript>` blocks survive (parsers treat that content as
text); the leftover grep in Pass 5 catches them for hand removal.

## Pass 5 — Verify

1. Re-run `optimize-audit.mjs` until it reports only findings you accept.
2. Confirm no comments remain:
   `grep -rhoE '<!--' <site-dir> --include='*.html' | grep -v 'assets/'`
   must print nothing.
3. `check-links.mjs` (site-cleanup) must exit 0; recount files against the
   pre-apply count minus deletions.
4. Serve smoke test: `node .agents/skills/site-cleanup/scripts/smoke.mjs <site-dir>` — fetches every file, expects all 200 (never `pkill` by pattern; the server closes in-process).
5. Size report: byte delta per page and total, proving the clean-up worked.

Done means: every page's head holds only what renders it; no comments remain
outside license headers; every remaining finding is explicitly accepted;
counts balance; pages render clean.

## CMS specifics

The orchestrator (`site-clone`) passes the detected `cms` value (also
recorded in `clone-report/<domain>/site-fetch.manifest.json`) — follow only the matching
subsection below. The audit's per-rule `cms` tags mirror this split.

- **WordPress**: `dead-emoji-loader`, `dead-rtl-loader`,
  `dead-search-sampler`, `remote-login`, `actionbar`, junk `twitter:*` tags
  and `wp-block-*-inline-css` merge runs.
- **Squarespace**: the provisional `sqsp-bundle` / template-context findings
  (verify against a real export first); `dead-css`, `dead-runtime`,
  `junk-meta`, `mergeable-css`, and `dynamic-injector` apply as-is — they key
  off evidence, not platform names.
- **Ghost / Generic**: only the generic rules (`dead-css`, `dead-runtime`,
  `junk-meta`, `mergeable-css`, `dynamic-injector`).

## Sources and credit

- Approach and ordering rules re-interpreted (in our own words) from the
  [Choice OMG WordPress-to-static playbook](https://landing.choice.marketing/downloads/wordpress-to-static-site-agent-playbook.txt)
  (CC BY 4.0, Choice Online Marketing Group).
- Head-plumbing checklist inspired by [Surreal's WordPress-to-static guide](https://www.surrealcms.com/blog/moving-a-wordpress-site-to-static-html).
- Links stay page-relative: portable across hosts and subpaths alike, unlike
  root-relative URLs, which break under subpaths.
