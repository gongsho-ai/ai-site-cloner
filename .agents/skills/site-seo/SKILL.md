---
name: site-seo
description: Audit and fix SEO/discoverability of static HTML mirrors — titles, meta descriptions, OG/Twitter cards, canonicals, plus robots.txt, sitemap.xml, and llms.txt generation.
---

# Site SEO

## When to use

Use this skill on a static HTML mirror (or any static site directory) to audit
and fix page-level SEO tags and to generate the site-level discoverability
files. Work in four passes: audit, fix, generate, verify.

## Setup

`scripts/seo-audit.mjs` needs its dependency installed; `gen-discover.mjs` is
stdlib-only and runs without installing. Dependencies are declared in
`scripts/package.json`; the machine provides pnpm — install once (isolated
to the skill dir, nothing global):

```sh
cd <skill-dir>/scripts && pnpm install
```

## Audit pass

Run the audit (add `--json` for machine-checkable output):

```sh
node <skill-dir>/scripts/seo-audit.mjs <site-dir> [--json]
```

It exits nonzero when any gap exists. Per real page it checks:

- `<title>` present and non-empty.
- `<meta name="description">` present with non-empty `content`.
- `<link rel="canonical">` present.
- Open Graph required tags as `<meta property="...">` inside `<head>`:
  `og:title`, `og:type`, `og:image`, `og:url`.
- Open Graph recommended: `og:description`.
- X cards as `<meta name="...">` (never `property=`): `twitter:card` is
  required; `twitter:title`, `twitter:description`, `twitter:image` fall back
  to the matching `og:` tag, so a gap is reported only when both are missing.

At site level it checks `/robots.txt`, `/sitemap.xml`, `/llms.txt` exist.

Mirror gotchas (seen in real mirrors): not every `*.html` is a page — skip
stylesheets served as `.html`, feed XML (`feed/*.html`), JS stubs, and JPEG
binaries (JFIF magic) named `.html`. The audit classifies these as
`stylesheet` / `feed-xml` / `non-html` / `binary-image` and reports them as
`SKIP`, never as page gaps. An empty `content=""` counts as missing.

## Fix pass

Edit the real pages to close each reported gap:

- `<title>` in `<head>`, unique per page.
- `<meta name="description" content="...">`, unique per page, non-empty.
- `<link rel="canonical" href="<absolute page URL>">`.
- OG block (all four required plus description):
  `og:title`, `og:type` (`website`, or `article` for posts),
  `og:image` (absolute URL), `og:url` (absolute canonical URL),
  `og:description`. Use `property=`, repeat the `<meta>` element for
  multi-value tags, and add `og:image:width` / `og:image:height` /
  `og:image:alt` where known. Optional: `og:site_name`, `og:locale`.
- X block with `name=`: `twitter:card` (`summary` or `summary_large_image`),
  `twitter:site`, `twitter:title` (≤70 chars), `twitter:description` (≤200),
  `twitter:image` (absolute public HTTPS URL), `twitter:image:alt` (≤420).
  Card images must be JPG/PNG/WEBP/GIF under 5 MB, never SVG
  (large-image 2:1 min 300x157; summary 1:1 min 144x144).
  You may omit `twitter:title` / `twitter:description` / `twitter:image` when
  the matching `og:` tag exists, since X falls back to it.

## Generate pass

Generate the three site-level files (base URL is required):

```sh
node <skill-dir>/scripts/gen-discover.mjs <site-dir> <base-url> [--site-name "Name"]
```

This writes into the site root. Rules it follows (from the verified specs):

- `robots.txt`: UTF-8 plain text with `field: value` lines (`#` comments;
  field names case-insensitive; invalid lines ignored). Uses only the
  Google-supported fields `user-agent`, `allow`, `disallow`, `sitemap` — no
  `crawl-delay`. The `sitemap:` value is an absolute URL, needs no
  `user-agent` group, and multiple values are allowed. Keep the file under
  500 KiB, at the top level; its URL is case-sensitive and applies only to
  the same host/protocol/port. Only the most specific matching `user-agent`
  group applies. (Source: Google robots.txt spec.)
- `sitemap.xml`: minimal `<urlset>` document, one `<url>` per real page
  (artifacts excluded) with absolute `<loc>` and `<lastmod>`.
- `llms.txt`: starts with an H1 site name (the only required section),
  then a `>` blockquote summary, then H2 file-list sections whose items are
  `- [name](url)` with optional `: notes`. Secondary links go under an
  `## Optional` H2. The file covers URLs under its own path; the most
  specific file wins. Optionally add per-page Markdown companions plus
  `rel="alternate" type="text/markdown"` / `rel="describedby"` discovery.
  (Source: llmstxt.org.)

## Verify pass

1. Re-run the audit and require a clean result (exit 0, `clean`):
   `node <skill-dir>/scripts/seo-audit.mjs <site-dir>`
2. Check `sitemap.xml` is well-formed XML:
   `xmllint --noout <site-dir>/sitemap.xml`
   (if xmllint is absent, skip strict validation and say so — this
   skill never installs software to get it).
3. Repo gate: from the repo root run `pnpm lint` (`pnpm format` to fix),
   then re-run step 1.

## CMS specifics

This skill is CMS-agnostic — every check keys off page content, not platform
markers. Known per-CMS wrinkles the audit already handles generically:

- **WordPress**: boilerplate `twitter:description` ("Visit the post for more.")
  and missing descriptions on attachment pages both surface as ordinary gaps.
- **Squarespace / Ghost / Generic**: no special cases; if one appears, add it
  here rather than forking the checks.

## Spec sources

- Open Graph required/optional tags and structured properties: https://ogp.me/
- X Cards markup (`name=`, card types, limits, og: fallback, image rules):
  https://twittercard.com/reference/ (independent mirror of X's markup
  reference; the official docs.x.com/developer.x.com Cards pages were
  unreachable — 404/redirect — when verified)
- robots.txt location, syntax, supported fields, group matching, caching,
  and status-code handling:
  https://developers.google.com/crawling/docs/robots-txt/robots-txt-spec
- llms.txt location, ordering, item format, Optional section, companions:
  https://llmstxt.org/
