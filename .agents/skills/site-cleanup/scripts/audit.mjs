#!/usr/bin/env node
// audit.mjs — recommend further removals from an organized static mirror.
// Usage: node audit.mjs <site-dir>
// Read-only: prints SAFE (mechanical) and REVIEW (needs judgment) candidates.
// Exit 0 always — findings are recommendations, not failures.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import * as cheerio from "cheerio";

const siteDir = process.argv[2];
if (!siteDir) {
  console.error("usage: node audit.mjs <site-dir>");
  process.exit(2);
}
const root = resolve(siteDir);
const rel = (p) =>
  p
    .split(sep)
    .join("/")
    .replace(root.split(sep).join("/") + "/", "");
const absOf = (r) => join(root, ...r.split("/"));
const inAssets = (r) => r === "assets" || r.startsWith("assets/");

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile()) out.push(p);
  }
  return out.sort();
}
const textOf = (abs) => {
  const raw = readFileSync(abs);
  if (raw.subarray(0, 8000).includes(0)) return null;
  return raw.toString("utf8");
};

// Resolve one local ref to an absolute target path (null = external/empty/unresolvable).
function resolveRef(pageAbs, raw) {
  if (!raw) return null;
  const u = raw.trim();
  if (u.includes("${")) return null;
  if (/^(data:|mailto:|tel:|javascript:|#)/i.test(u)) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(u) || u.startsWith("//")) return null;
  let clean = u.split("#")[0].split("?")[0];
  try {
    clean = decodeURIComponent(clean);
  } catch {
    /* keep raw */
  }
  if (!clean) return null;
  const abs = clean.startsWith("/") ? join(root, clean) : join(dirname(pageAbs), clean);
  return abs.endsWith(sep) ? join(abs, "index.html") : abs;
}

const files = walk(root);
const htmlFiles = files.filter((f) => f.endsWith(".html"));
const cssFiles = files.filter((f) => f.endsWith(".css"));
// referrers: rel target -> Set of rel referrers
const referrers = new Map();
const note = (t, r) => {
  const k = rel(t);
  if (!referrers.has(k)) referrers.set(k, new Set());
  referrers.get(k).add(r);
};
function collectRefs(pageAbs, text, isCss) {
  const r = rel(pageAbs);
  if (isCss) {
    for (const m of text.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)) {
      const t = resolveRef(pageAbs, m[2]);
      if (t) note(t, r);
    }
    return;
  }
  const $ = cheerio.load(text, { decodeEntities: false });
  const refs = [];
  $("[href]").each((_, el) => refs.push(el.attribs.href));
  $("[src]").each((_, el) => refs.push(el.attribs.src));
  $("[srcset]").each((_, el) => {
    for (const c of el.attribs.srcset.split(",")) {
      const u = c.trim().split(/\s+/)[0];
      if (u) refs.push(u);
    }
  });
  for (const attr of ["poster", "action", "data-src", "data-large-file", "data-orig-file"]) {
    $(`[${attr}]`).each((_, el) => refs.push(el.attribs[attr]));
  }
  $("noscript").each((_, el) => {
    // cheerio keeps noscript content as text: reparse it
    const inner = $(el).html() ?? "";
    if (!/(src|href|srcset)=/.test(inner)) return;
    const $n = cheerio.load(inner, { decodeEntities: false });
    $n("[href]").each((_, e2) => refs.push($n(e2).attr("href")));
    $n("[src]").each((_, e2) => refs.push($n(e2).attr("src")));
  });
  for (const m of text.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)) refs.push(m[2]);
  for (const raw of refs) {
    const t = resolveRef(pageAbs, raw);
    if (t) note(t, r);
  }
}
for (const f of [...htmlFiles, ...cssFiles]) {
  const t = textOf(f);
  if (t !== null) collectRefs(f, t, f.endsWith(".css"));
}

const pages = htmlFiles.map(rel).filter((r) => !inAssets(r));
const inboundPages = (target) =>
  [...(referrers.get(target) ?? [])].filter((r) => r !== target && pages.includes(r));

const safe = []; // {cls, what, why}
const review = []; // {cls, what, why}

// 1. Orphaned assets: files under assets/ nothing references.
for (const f of files.map(rel).filter(inAssets)) {
  if (f === "assets/.site-cleanup.json") continue;
  if (!referrers.has(f))
    safe.push({ cls: "orphan-asset", what: f, why: "0 inbound refs — delete file" });
}

// 2. Sample/placeholder content.
const SAMPLE_RES = [
  [/^hello[\s-]?world/i, "title is Hello World"],
  [/^sample page/i, "title is Sample Page"],
  [/welcome to wordpress/i, "body: Welcome to WordPress"],
  [/just another wordpress/i, "body: Just another WordPress tagline"],
  [/edit or delete it to take the first step/i, "body: default first-post text"],
  [/lorem ipsum/i, "body: lorem ipsum filler"],
];
for (const p of pages) {
  const t = textOf(absOf(p));
  if (t === null) continue;
  const $ = cheerio.load(t, { decodeEntities: false });
  $("script, style, noscript").remove();
  const title = ($("title").first().text() || "").trim();
  const body = $.text().replace(/\s+/g, " ");
  const hits = SAMPLE_RES.filter(([re]) => re.test(title) || re.test(body)).map(([, w]) => w);
  if (!hits.length) continue;
  const n = inboundPages(p).length;
  (n === 0 ? safe : review).push({
    cls: "sample-content",
    what: p,
    why: `sample content (${hits.join("; ")}) — ${n} inbound page link${n === 1 ? "" : "s"} — ${n === 0 ? "delete page (and dir if left empty)" : "delete page + fix inbound links by hand"}`,
  });
}

// 3. Empty comment sections: form present, zero rendered comments.
for (const p of pages) {
  const t = textOf(absOf(p));
  if (t === null || !/comment/i.test(t)) continue;
  const $ = cheerio.load(t, { decodeEntities: false });
  const block = $("#respond, form.comment-form").first();
  if (!block.length) continue;
  const nComments = $(".commentlist .comment, .wp-block-comment").length;
  if (nComments > 0) continue;
  const form = block.is("form") ? block : block.find("form").first();
  const action = form.attr("action") || "(no form action)";
  review.push({
    cls: "empty-comments",
    what: p,
    why: `comment form, 0 comments, posts to ${action} — strip the comments block by hand`,
  });
}

// 4+5. Per-page include audit: trackers + widgets whose required markup is absent.
const TRACKERS = [
  [/bilmur/i, "WordPress.com analytics beacon"],
  [/stats\.wp\.com/i, "WP stats beacon"],
  [/pixel\.wp\.com/i, "tracking pixel"],
];
const WIDGETS = [
  {
    re: /jp-search/i,
    need: ($) => $("form[role='search'], .wp-block-search, input[type='search']").length > 0,
    why: "instant-search JS but no search UI on page",
  },
  {
    re: /jetpack-comments/i,
    need: ($) => $("#respond, form.comment-form").length > 0,
    why: "comments runtime but no comment form on page (re-run after stripping forms)",
  },
];
const trackerHits = new Map(); // asset rel -> {why, pages:Set}
const widgetHits = new Map(); // asset rel -> {why, pages:Set}
for (const p of pages) {
  const t = textOf(absOf(p));
  if (t === null) continue;
  const $ = cheerio.load(t, { decodeEntities: false });
  const urls = [];
  $("script[src], img[src], link[href]").each((_, el) =>
    urls.push(el.attribs.src ?? el.attribs.href)
  );
  $("noscript").each((_, el) => {
    // tracking pixels hide in <noscript>
    const inner = $(el).html() ?? "";
    if (!/(src|href)=/.test(inner)) return;
    const $n = cheerio.load(inner, { decodeEntities: false });
    $n("script[src], img[src], link[href]").each((_, e2) =>
      urls.push($n(e2).attr("src") ?? $n(e2).attr("href"))
    );
  });
  for (const u of urls) {
    if (!u) continue;
    const hit = TRACKERS.find(([re]) => re.test(u));
    if (hit) {
      const tgt = resolveRef(absOf(p), u);
      const key = tgt ? rel(tgt) : u;
      if (!trackerHits.has(key)) trackerHits.set(key, { why: hit[1], pages: new Set() });
      trackerHits.get(key).pages.add(p);
    }
    for (const w of WIDGETS) {
      if (!w.re.test(u) || w.need($)) continue;
      const tgt = resolveRef(absOf(p), u);
      const key = (tgt ? rel(tgt) : u).split("?")[0];
      if (!widgetHits.has(key)) widgetHits.set(key, { why: w.why, pages: new Set() });
      widgetHits.get(key).pages.add(p);
    }
  }
}
for (const [asset, { why, pages: ps }] of [...trackerHits].sort()) {
  review.push({
    cls: "tracker",
    what: asset,
    why: `${why} — included by ${ps.size} page${ps.size === 1 ? "" : "s"} — drop the include in each, then delete asset if orphaned`,
  });
}
for (const [asset, { why, pages: ps }] of [...widgetHits].sort()) {
  review.push({
    cls: "dead-widget",
    what: asset,
    why: `${why} — dead on ${ps.size} page${ps.size === 1 ? "" : "s"} — drop the include in each, then delete asset if orphaned`,
  });
}

// 6. Empty dirs.
for (const d of new Set(files.map((f) => rel(dirname(f))))) {
  if (d === "." || d === "assets") continue;
  try {
    if (readdirSync(absOf(d)).length === 0)
      safe.push({ cls: "empty-dir", what: d + "/", why: "no files — remove dir" });
  } catch {
    /* gone */
  }
}

const nAssets = files.map(rel).filter(inAssets).length;
console.log(`AUDIT ${root} — ${pages.length} pages, ${nAssets} assets`);
console.log(`SAFE (${safe.length} — mechanical, verify then delete):`);
for (const f of safe) console.log(`  ${f.cls}  ${f.what} — ${f.why}`);
console.log(`REVIEW (${review.length} — needs judgment, edit pages by hand):`);
for (const f of review) console.log(`  ${f.cls}  ${f.what} — ${f.why}`);
if (!safe.length && !review.length) console.log("clean: nothing to recommend.");
