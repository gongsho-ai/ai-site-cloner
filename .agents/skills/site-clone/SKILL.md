---
name: site-clone
description: End-to-end pipeline — detect a mirror's CMS, then cascade fetch, cleanup, optimize, and SEO stages as ordered subagents sharing one pipeline state file.
---

# Site Clone

Take a site from live URL (or raw mirror) to clean, hosted-ready static HTML
by running the stage skills in order as subagents: `site-fetch` →
`site-cleanup` → `site-optimize` → `site-seo`. The orchestrator itself does
no page edits — it detects, delegates, and gates.

## When to use

Use when asked to clone a site end-to-end, or to run the whole pipeline on an
existing mirror. For a single stage, call that stage's skill directly.

## Setup

This skill has no scripts of its own — it orchestrates the stage skills
below, each of which documents its own setup. The shared artifacts are the
per-mirror report files under `clone-report/<domain>/` — `manifest.md` (the
audit trail) plus one state file per skill (`site-fetch.manifest.json`,
`site-cleanup.manifest.json`, …). Each file is named for its skill; the
domain lives in the directory, never in a filename. No tooling state ever
lives inside the mirror.

## Pass 0 — Confirm the CMS

Read `cms` from `clone-report/<domain>/site-fetch.manifest.json` (written by
`site-fetch` at handoff). Only when starting mid-pipeline on a mirror that
lacks it, run detection yourself — the script lives with the first stage:

```sh
node .agents/skills/site-fetch/scripts/detect-cms.mjs sites/<domain>
```

This prints `cms=<wordpress|squarespace|ghost|generic>` with the evidence and
merges into `clone-report/<domain>/site-fetch.manifest.json`:

```json
{
  "cms": "wordpress",
  "detectedAt": "...",
  "detector": "site-fetch/detect-cms.mjs",
  "evidence": ["..."]
}
```

Detection is marker-based (generator tags, `wp-json`/`wp-includes` paths,
`templateVersion`/`SQUARESPACE_CONTEXT`, Ghost markers) over page HTML only —
mislabeled CSS/JS bundles and feeds are skipped, since their innards (e.g.
icon-font brand glyphs) are not CMS evidence. Markers are chosen to survive
cleanup (`wp-content/` asset subpaths, `wp-block-*` classes), so a mid-pipeline
re-run agrees with the handoff value. Generic fallback when nothing
matches — re-run it if the mirror changes CMS families mid-job.

## Pass 1..4 — Cascade (one subagent per stage, in order)

Run exactly one stage at a time, in this order. Give each subagent the site
dir, the `cms` value from `clone-report/<domain>/site-fetch.manifest.json`,
and the previous stage's verify output. Refresh the manifest at the start
(initial snapshot before Pass 1) and after each stage agent finishes,
before starting the next one:

```sh
node .agents/skills/site-clone/scripts/write-manifest.mjs sites/<domain>
```

Start the next stage only when the previous stage reports all checks green;
on red, refresh the manifest, then stop and report to the human instead of
skipping ahead.

1. **Fetch** (`site-fetch`): mirror the live site, flatten, verify links,
   then pass the render gate (`render-compare.mjs` — headless-Chromium
   console/network check with screenshots in
   `clone-report/<domain>/screenshots/`). Output: raw mirror + recon notes.
   Re-runs start clean: delete `sites/<domain>/` and `clone-report/<domain>/`
   before mirroring — never merge a fresh run into stale output. Adopting an
   existing mirror without wiping is only for continuing a halted cascade,
   never for a fresh clone.
2. **Cleanup** (`site-cleanup`): organize assets, rewrite references, trim
   platform chrome. Follow that skill's `## CMS specifics` section for the
   detected CMS.
3. **Optimize** (`site-optimize`): audit dead weight and mergeable CSS, apply
   accepted findings, corroborating deletions with runtime coverage
   (`collect-coverage.mjs`) and proving them with identical render-gate
   screenshots. Same CMS-section rule.
4. **SEO** (`site-seo`): fix tags, generate `robots.txt`/`sitemap.xml`/
   `llms.txt`.

Every stage ends with its own verify pass. No stage skill runs a repo gate.
At the very end, the orchestrator agent runs lint/format scoped to the site
only, then re-verifies (check-links plus the serve smoke test).

## Pass 5 — Record the manifest

The manifest log is appended at the start and after each stage agent
finishes (see Pass 1..4), so the audit trail tracks the run as it happens —
pass `--stage <name>` so each entry says what just finished. Stream it with
`tail -f clone-report/<domain>/manifest.md`; every entry also prints to
stdout, so a container run streams it via docker logs. After the cascade, do
a final append — one log per mirror, so the work can be audited afterwards
without re-running anything:

```sh
node .agents/skills/site-clone/scripts/write-manifest.mjs sites/<domain> --stage seo
# appends clone-report/<domain>/manifest.md (override with --out <path>)
```

Each run re-runs every stage's checks read-only (link check, the three
audits) and appends one timestamped entry: repo commit, CMS + evidence
count, inventory (pages, files, byte totals), which state sidecars exist,
each check's exit code with a one-line summary (full output only on
failure), plus the render-compare, coverage, and screenshot lines. Gaps are
recorded, not hidden — a nonzero check still appends. The log is git-ignored
working data: keep it next to the mirror it describes, don't commit it.

## Done means

`clone-report/<domain>/site-fetch.manifest.json` names the detected CMS;
every stage ran in order with green verifies and a manifest refresh at the
start and after each stage finished; the mirror is clean, linked,
discoverable, and lint-clean, with no tooling state inside it;
`clone-report/<domain>/manifest.md` records the whole run for later audit.

## Sources and credit

- Approach re-interpreted (in our own words) from the
  [Choice OMG WordPress-to-static playbook](https://landing.choice.marketing/downloads/wordpress-to-static-site-agent-playbook.txt)
  (CC BY 4.0, Choice Online Marketing Group).
- Head-plumbing checklist inspired by [Surreal's WordPress-to-static guide](https://www.surrealcms.com/blog/moving-a-wordpress-site-to-static-html).
