---
name: site-cleanup
description: Reorganize a cloned static mirror so pages keep clean URLs and every non-page asset lives under assets/.
---

# Site Cleanup

Reorganize a cloned static mirror (e.g. httrack/wordpress.com output) so that page
routes keep clean URLs and every non-page asset moves under `assets/` with
sensible subfolders — no stray host-named folders left at the site root.

## User requirements

MUST: after organizing, the site root holds only page-route dirs/files plus
`assets/` (plus dotfiles/root metadata like `osd.xml`); EVERY non-page asset
lives under `assets/` in type-based subfolders (`css/` `js/` `fonts/` `img/`
`icons/` `xml/` `misc/`). A stray host-named folder at root is a failure.

## When to use

- The site root is cluttered with mirror artifacts: host-named dirs (`s2.wp.com`,
  `stats.wp.com`, `wp-content`, `_static`, `i`, `pixel.wp.com`, …), hashed
  filenames (`beach6410.jpg`, `style.min5202.css`), or binaries mislabeled as
  `.html` (CSS/JS bundles, JS snippets).
- Pages must keep their clean URLs (`about/`, `2025/05/26/hello-world/`, feeds).
- You want moves (never copies), reference rewriting, and a verifiable result.
- You want recommendations on what else can go (sample content, empty
  comments, trackers, dead widgets) — see Pass 5.

Out of scope: mirrors that need server-side behavior (comment endpoints,
admin-ajax, remote-login flows) — those references are reported, not fixed.

## CMS specifics

The orchestrator (`site-clone`) passes the detected `cms` value (also
recorded in `clone-report/<domain>/site-fetch.manifest.json`) — follow only the matching
subsection below, fall back to Generic.

- **WordPress**: Pass 4 trim and the Pass 5 `tracker` / `empty-comments`
  classes are written for it (feeds, `comments/`, `osd.xml`, opensearch,
  EditURI, shortlink, oEmbed, generator, bilmur, platform `article:publisher`;
  comment forms posting to `wp-comments-post.php`).
- **Squarespace**: skip the Pass 4 feed/comment/osd deletions (no
  equivalent); strip Squarespace platform chrome instead
  (`templateVersion` / `SQUARESPACE_CONTEXT` blocks only when the audit
  flags them dead) and keep `/search` links live.
- **Ghost**: keep `/feed/` (real content syndication, not platform chrome)
  unless the owner says otherwise; exclude `/ghost/` admin paths at fetch
  time; otherwise audit-driven.
- **Generic**: skip Pass 4 deletions entirely; rely on the Pass 5 audit's
  SAFE/REVIEW findings.

## Setup

The helpers live in the skill dir at `<skill-dir>/scripts/`, with
dependencies declared in `scripts/package.json`. The machine provides pnpm —
install once (isolated to the skill dir, nothing global):

```sh
cd <skill-dir>/scripts && pnpm install
```

This leaves `node_modules/` and `pnpm-lock.yaml` in the skill scripts dir.

All commands below assume the mirror lives in `<site-dir>` (e.g. `./sites/bluestranger.com`).
Moves are in-place and destructive — back up first when the tree has no VCS:

```sh
cp -r <site-dir> /tmp/<name>-backup
```

## Pass 1 — Plan (inventory + target scheme preview)

1. Inventory the mirror: total bytes/file count, top-level entries, and per-dir
   file types. Note page routes (real HTML/RSS) vs asset-host dirs vs metadata
   (e.g. `osd.xml` stays at root like `robots.txt`; fetch-stage
   provenance lives in `clone-report/<domain>/site-fetch.manifest.json`,
   which organize leaves in place — nothing tooling-made stays in the
   tree itself).
2. Preview the target scheme — **this dry run is always the first step** and
   changes nothing:

```sh
node <skill-dir>/scripts/organize.mjs <site-dir> --dry-run
```

Expected target layout (subpaths below the old host dir are preserved):

```text
<site-dir>/
  index.html  osd.xml  about/  2025/  … (page routes unchanged)
  assets/
    css/  js/  fonts/  img/  icons/  xml/  misc/
```

Review the printed moves, drops, and per-page rewrite counts before proceeding.
The dry run also prints the expected post-apply file count — save it for Pass 3.

## Pass 2 — Apply (move assets, rewrite references)

```sh
node <skill-dir>/scripts/organize.mjs <site-dir>
```

The script refuses to run twice on an already-organized tree (it stops when
`clone-report/<domain>/site-cleanup.manifest.json` exists) and records every
move, dedupe, drop, and rewrite in that manifest. It moves files with rename (never copy), dedupes
byte-identical files to one target (sha256), and rewrites these reference
classes in every HTML/RSS page, inline `<style>`, and moved CSS file:

| Class                                                         | Handling                                                                                                |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `href` / `src` (incl. `link` rel variants, icons, feeds)      | Rewritten to new relative path                                                                          |
| `srcset`                                                      | Each candidate URL rewritten, descriptors kept                                                          |
| `data-*` image attrs (`data-orig-file`, `data-large-file`, …) | Rewritten; absolute origin URLs matched by path suffix                                                  |
| Inline `style=""` and `<style>` blocks                        | `url()` rewritten per page depth                                                                        |
| CSS `url()` (incl. CSS stored as `.html`)                     | Resolved against old location, re-emitted relative to new; `data:` URIs and `#fragment` masks untouched |
| Tracked queries (`?m=`, `?ver=`, `?w=`, bare numerics)        | Preserved — only the path portion is rewritten                                                          |
| `_static` bundle refs (`file.html??payload`)                  | Path mapped to sniffed `.css`/`.js` target; `??` bundle query dropped                                   |
| Hashed names (`beach6410.jpg`)                                | Absolute/base-name refs (`beach.jpg?w=…`) aliased to the hashed file                                    |
| `<noscript>` content                                          | Inner HTML reparsed and rewritten like page HTML                                                        |
| `meta` og:/twitter: content, ld+json logo/url                 | Absolute and `\/`-escaped forms rewritten                                                               |

Deliberately NOT rewritten (left for the verify pass to report): JS-string
asset URLs, JS-built `link.href`/`script.src`, protocol-relative third-party
hosts, iframe/payment endpoints, and referenced-but-absent files (all reported
as warnings — stub or drop them by hand).

## Pass 3 — Verify (conservation, links, smoke test)

1. File-count conservation (moves, not copies):
   `find <site-dir> -type f | wc -l` must equal the dry-run prediction
   (original count − dropped − deduped + 1 manifest).
2. Link resolution: `node <skill-dir>/scripts/check-links.mjs <site-dir>` —
   must exit 0. As a backstop, grep for stale host dirs outside `assets/`
   (filter absolute URLs first, since live third-party links legitimately
   contain host names, then filter already-moved `assets/` paths):
   `grep -rhoE '(src|href)="[^"]*"' <site-dir> --include='*.html' | grep -vE 'https?://' | grep -vE '="(\.\./|\./)*assets/' | grep -E 'wp-content|s2\.wp\.com|_static|stats\.wp\.com|pixel\.wp\.com|/i/noticons'`
   must print nothing (adjust host names to your mirror).
3. Serve smoke test: `node <skill-dir>/scripts/smoke.mjs <site-dir>` — serves
   the tree on an ephemeral port in-process, GETs every file, expects all 200.
   The server closes before exit, so there is nothing to stop afterwards:
   never `pkill` by pattern around this script. A human eyeball check
   (`node serve.js --dir <site-dir>`, open `/`, one subpage, one feed) is
   optional and separate.

## Pass 4 — Trim (optional; for owners who will regenerate feeds/comments/search later)

1. Delete: root `feed/`, root `comments/`, every per-page `*/feed/` dir, root
   `osd.xml`, and `assets/xml/` (verify it holds only the opensearch chain
   first).
2. Strip whole-line head tags (one tag per line in these mirrors; report
   per-file removal counts): `<link rel="alternate"
type="application/rss+xml">`, `<link rel="search"
type="application/opensearchdescription+xml">`, `<link rel="EditURI">`,
   `<link rel="shortlink">`, `<link rel="alternate"
type="application/(json|xml)+oembed">`, `<meta name="generator"
content="WordPress.com">`, `<meta id="bilmur">` (WordPress.com analytics
   blob), `<meta property="article:publisher"
content="https://www.facebook.com/WordPresscom">` (generic platform page,
   not the author's).
3. Drop `<link rel="dns-prefetch">` and `<link rel="preconnect">` hints
   pointing at platform/CDN hosts ONLY after proving no non-hint
   references to those hosts remain:
   `grep -rhE '(src|href)="https?://[^"]*"' <site-dir> --include='*.html' | grep -vE 'dns-prefetch|preconnect' | grep -oE 'https?://[^/"]+' | sort -u`
   must show none of the hinted hosts. Hint tags are performance-only:
   removing them never breaks rendering. (Proven on a Squarespace
   mirror: 34 preconnects removed across 17 pages, all checks green.)
4. KEEP (real SEO/social/functional metadata): canonical, description,
   robots, viewport, charset, `og:*`, `twitter:*`, article
   published/modified times, icons, stylesheets, modulepreload, local
   prefetch hints. Rule of thumb: anything pointing at live WordPress.com
   infrastructure goes; genuine page metadata stays.
5. Verify after trim: leftover grep for local refs matching
   `feed|comments|osd|opensearch` must be empty (apart from resolving asset
   filenames under `assets/`); re-run check-links (must exit 0); recount
   files; re-run the serve smoke test (fetch pages plus all local refs,
   expect all 200, no 404s).

## Pass 5 — Audit (recommendations for what else to remove)

Run any time after Pass 2 — and re-run after Pass 4 or any pruning round,
since each round orphans new assets (e.g. stripping comment forms orphans
the comments runtime):

```sh
node <skill-dir>/scripts/audit.mjs <site-dir>
```

The script is read-only (exit 0 always) and prints two groups:

| Class                          | Group  | Meaning                                                                                                                                                       |
| ------------------------------ | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `orphan-asset`                 | SAFE   | File under `assets/` with zero inbound refs — verify, then delete                                                                                             |
| `sample-content` (0 inbound)   | SAFE   | Placeholder page (Hello World, Sample Page, lorem ipsum…) nothing links to — delete page, remove dir if left empty                                            |
| `sample-content` (inbound > 0) | REVIEW | Placeholder page others link to — delete page + fix inbound links by hand                                                                                     |
| `empty-comments`               | REVIEW | Comment form with zero rendered comments, posting at a live backend — strip the comments block by hand                                                        |
| `tracker`                      | REVIEW | Analytics/beacon include (bilmur, stats, tracking pixel) — drop the include in each listed page, then delete the asset if orphaned                            |
| `dead-widget`                  | REVIEW | Script whose required markup is absent on the including page (e.g. instant-search JS with no search UI) — drop the include, then delete the asset if orphaned |
| `empty-dir`                    | SAFE   | Directory with no files — remove                                                                                                                              |

Deliberately NOT flagged (judgment calls — decide yourself): scripts with
visible UI on the page (like buttons, carousels/related-posts with matching
markup), hovercard/avatar enhancers, and the WordPress action bar.

Apply the recommendations you accept by hand (delete files, drop includes,
strip blocks), then re-verify: re-run `audit.mjs` until it reports only
findings you accept, re-run check-links (must exit 0), recount files, and
re-run the serve smoke test (fetch pages plus all local refs, expect all
200, no 404s).

Done means: root holds only page-route dirs, `assets/`, and root metadata;
every non-page asset is under `assets/`; counts balance; pages render clean
(plus optional trim applied: no feeds/comments/opensearch remnants; plus
audit reviewed: every remaining finding is explicitly accepted).
