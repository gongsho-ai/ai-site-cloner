---
name: site-fetch
description: Fetch a live site into a clean verified static mirror (recon, mirror, flatten, verify). First stage of the site-clone pipeline.
---

# Site Fetch

Fetch a website into clean, verified static HTML using four passes: recon, mirror, flatten/clean, verify. This is stage 1 of the `site-clone` pipeline — it hands a raw mirror plus recon notes to `site-cleanup`.

## When to use

Use when asked to clone, mirror, snapshot, or archive a site as servable static HTML. Do not use for live editing, CMS migration, or content behind logins.

## Setup

Helpers are Node.js scripts with dependencies declared in `scripts/package.json`. The machine provides pnpm — install once (isolated to the skill dir, nothing global):

```sh
cd <skill-dir>/scripts && pnpm install
```

## Pass 1 — Recon

1. Enumerate content pages: fetch `/sitemap.xml` (plus sitemap-index children) and the homepage `/` — sitemaps often omit the root. Record every URL with its canonical mapping in `inventory.txt`.
2. Fingerprint the stack: note the `Server` header, generator meta tags, and framework markers (e.g. Squarespace 7.1 `templateVersion`/`websiteId`, YUI/sqs markers).
3. Test whether JS is required: `curl` a few pages with the default user agent, strip scripts, and confirm the full rendered text is present. If content needs JS, stop and report — this skill mirrors static HTML only.
4. Inventory asset hosts AND extensions: list every CDN/media/font host referenced, and every asset file extension seen (images, css, js, fonts, video). The extension list drives the Pass 2 allow rules.
5. Check for walls: a default-UA `curl` should return HTTP 200; send a small burst (10 quick requests) to detect rate limiting; confirm there is no password wall, bot check, or auth gate.

## Pass 2 — Mirror (HTTrack in Docker)

Mirror with HTTrack via Docker. Last match wins, so deny-all comes first. Never use `-it` (fails without a TTY); never use `--max-files` (it caps per-file bytes, not file count, and cancels assets):

```sh
mkdir -p site-httrack # host dir must exist or docker creates it as root
docker run --rm --entrypoint httrack \
  --user "$(id -u):$(id -g)" \
  -v "$(pwd)/site-httrack":/output \
  ralfbs/httrack:latest \
  "<seed-url-1>" "<seed-url-2>" \
  -O /output \
  "-*" \
  "+example.com/*" \
  "+*.cdn-host.com/*.jpg*" "+*.cdn-host.com/*.jpeg*" \
  "+*.cdn-host.com/*.png*" "+*.cdn-host.com/*.gif*" \
  "+*.cdn-host.com/*.svg*" "+*.cdn-host.com/*.webp*" \
  "+*.cdn-host.com/*.css*" "+*.cdn-host.com/*.js*" \
  "+*.cdn-host.com/*.woff*" "+*.cdn-host.com/*.woff2*" \
  "+*.cdn-host.com/*.ttf*" "+*.cdn-host.com/*.eot*" \
  "+*.cdn-host.com/*.ico*" "+*.cdn-host.com/*.json*" \
  "-*report_url*" \
  --depth=4 --ext-depth=2 --max-size=2000000000 -v
```

Filter rules (order matters):

- `"-*"` first: deny everything, then allow selectively.
- Bare-domain allow `+example.com/*` matches the apex host only.
- CDN/subdomain assets need per-extension wildcards (`+*.cdn.com/*.ext*` for each extension found in recon); bare patterns do not match subdomains.
- Add host-specific allows as needed (e.g. `+*.gravatar.com/*.js*`).
- Late denies after the allows exclude trackers (e.g. `-*report_url*`).
- Caps: `--depth=4 --ext-depth=2` scope the crawl; `--max-size=2000000000` (2GB) is the whole-mirror byte budget — raise it for very large sites, never size it near the expected total. Optional: `--max-time=3600` bounds runaway runs.
- Seed explicit page URLs from `inventory.txt`, one argument per URL. Verify each seed first; drop dead seeds (a live 404 seed fails its branch).
- Video: only add `*.mp4*`/`*.webm*` allows and video-CDN hosts when recon shows video; video files are huge.

## Pass 3 — Flatten / clean

HTTrack stores each host in its own directory. Flatten into a single servable tree with the shipped script (it also handles the re-clone swap):

```sh
node <skill-dir>/scripts/flatten.mjs site-httrack site <main-host>
```

What it does: moves the main-host contents plus each asset-host directory up one level into the destination; drops one `../` level from cross-host references; strips tracking query params; rewrites complete-value `href="/"` and `"/#frag"` to the local root; skips binary files (NUL byte in the first 8KB) so binaries HTTrack stored as `*/index.html` are never corrupted; merges `{main_host, asset_hosts}` into `clone-report/<domain>/site-fetch.manifest.json` (never inside the mirror); refuses to run when source and destination are the same. Top-level HTTrack files (`hts-cache`, `index.html`, `cookies.txt`) are left in the mirror dir — delete it (`rm -rf site-httrack`) after verifying, plus `site-prev` once the new tree checks out.

Then handle dangling same-origin links (pages HTTrack never mirrors, e.g. `/search`, redirect-to-file URLs): download genuinely downloadable targets into the tree and rewrite the link, otherwise absolutize the link back to `https://` so it stays live.

Then localize responsive variants — HTTrack 3.49 does not parse `srcset`, so run the shipped script:

```sh
node <skill-dir>/scripts/localize-srcset.mjs site <main-host>
```

What it covers: every same-origin image URL in `srcset`, `data-large-file`, and `data-orig-file` attributes — downloads each variant into the same upload directory as `<base>__w{W}[h{H}].ext` (bare originals keep bare names), dedupes identical bytes, and rewrites each reference to the page-relative local path. Idempotent: re-runs change nothing. What stays live: foreign-host URLs (CDN, gravatar), non-image URLs, and failed downloads.

## Pass 4 — Verify

1. Link resolution: `node <skill-dir>/scripts/verify-links.mjs site` — fails on any broken local link; fix or re-mirror before proceeding.
2. Serve test: `node .agents/skills/site-cleanup/scripts/smoke.mjs <site-dir>` — ephemeral in-process server, GETs every file, expects all 200, closes before exit (never `pkill` by pattern). For the `Content-Type` check on extensionless binaries, a human opens `node <skill-dir>/scripts/serve-local.mjs site` at `http://127.0.0.1:8000/` and clicks through key pages.
3. Empty-file repair: `find site -type f -size 0` — re-download every zero-byte file (fetch with retries), then re-run steps 1–2.
4. Render gate: `node <skill-dir>/scripts/render-compare.mjs <site-dir>` — loads every real page in headless Chromium, fails on console errors or failed local requests (catches what static checkers miss, e.g. importmap JSON URLs); screenshots land in `clone-report/<domain>/screenshots/`, summary in `clone-report/<domain>/render-compare.json`. Add `--live <base-url>` for live-twin text parity. Fix or drop the offending include, then re-run.
5. Record page/asset counts, failures, and links left live in `clone-report/<domain>/site-fetch.manifest.json` (merge into the existing keys — keep `cms` and mirror info intact).
6. Hand off: detect the CMS and record it for downstream stages —
   `node <skill-dir>/scripts/detect-cms.mjs <site-dir>` merges
   `{cms, detectedAt, detector, evidence}` into
   `clone-report/<domain>/site-fetch.manifest.json`.
   The orchestrator and later stages read `cms` from there. No tooling
   state ever lives inside the mirror — the servable tree stays clean.

## CMS specifics

Recon fingerprints differ per CMS; adjust seeds, filters, and exclusions
accordingly. The orchestrator (`site-clone`) passes the detected `cms` value —
follow only the matching section, fall back to Generic.

- **WordPress**: generator meta, `wp-json`, `wp-includes`, `wp-emoji`,
  `xmlrpc.php`. Exclude `wp-admin`, `wp-login`, `xmlrpc`, `wp-json`,
  `/feed/`, `/comments/`, `replytocom=` at mirror time.
- **Squarespace**: `templateVersion` / `websiteId` markers,
  `Static.SQUARESPACE_CONTEXT`, `sqs-` bundles, YUI markers. Exclude
  `/config`, `?format=json` collection variants (same content, extra URLs).
- **Ghost**: generator Ghost, `/ghost/` admin (exclude it), JSON API under
  `/ghost/api/`.
- **Generic**: no recognized markers — mirror conservatively (deny-first
  filters, small depth), rely on the sitemap + crawl for coverage, and let
  the downstream audits flag leftovers.

## Scope rules

- Same-origin HTML only: mirror HTML pages from the target host; other hosts' HTML stays live.
- Assets anywhere: images, CSS, JS, and fonts may be mirrored from any allowed host.
- External links stay live: off-site links, meta/discovery links, feeds, search, comments, and like buttons keep pointing at the live site.

## Failure modes (learned the hard way)

- Flood: default-accept filters + external depth once pulled 101MB across 40+ hosts. The deny-first rule set above is what prevents a repeat.
- `--max-files` is not a file-count cap (it limits per-file bytes for non-HTML) — never use it; the 2000-byte default in old recipes cancels every asset.
- `--max-size` is the whole-mirror byte budget, not per-file — size it above the expected mirror (default 2GB here).
- Empty downloads: HTTrack occasionally writes 0-byte image files; Pass 4 step 3 exists for exactly this.
- Binaries named `*.html`: query-string assets land as `<name>.jpg|png/index.html`; never UTF-8 rewrite them (flatten.mjs skips NUL-containing files) and serve them by magic bytes.
- 404 seeds: verify each seed URL first; drop dead seeds (e.g. a `/blog/...` URL that 404s live) so they don't fail the run.
- Docker permission denied: the daemon socket is `root:docker`, so the agent user must be in the `docker` group (`getent group docker` should list you). Group changes apply at login only — a running agent session keeps its old groups; restart the session, or prefix one-shot commands with `newgrp docker`.
