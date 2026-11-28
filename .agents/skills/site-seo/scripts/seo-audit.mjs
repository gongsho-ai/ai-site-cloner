#!/usr/bin/env node
// seo-audit.mjs — report SEO/discoverability gaps in a static HTML mirror.
// Usage: node seo-audit.mjs <site-dir> [--json]
// Exit 0 = clean, 1 = gaps found, 2 = usage error.
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, relative } from "node:path";
import * as cheerio from "cheerio";

const [siteDir, flag] = process.argv.slice(2);
if (!siteDir) {
  console.error("usage: node seo-audit.mjs <site-dir> [--json]");
  process.exit(2);
}
const asJson = flag === "--json";

function listHtml(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) listHtml(p, out);
    else if (e.isFile() && e.name.endsWith(".html")) out.push(p);
  }
  return out.sort();
}

// Classify: real page vs non-HTML artifact wearing .html
// (stylesheets, feed XML, JS stubs, JPEG binaries). Only pages are audited.
function classify(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)
    return "binary-image";
  const sample = buf.toString("utf8").trimStart().slice(0, 2000);
  const head = sample.toLowerCase();
  if (head.startsWith("<?xml") || head.startsWith("<rss") || head.startsWith("<feed"))
    return "feed-xml";
  if (!head.includes("<html") && !head.includes("<head") && !head.includes("<!doctype")) {
    if (/^(@import|@media|:root|[\w\s.,#*:()[\]"=-]+\{)/.test(sample)) return "stylesheet";
    return "non-html";
  }
  return "page";
}

function auditPage(file) {
  const gaps = [];
  const src = readFileSync(file, "utf8");
  const $ = cheerio.load(src);
  // A missing <head> falls back to the whole document (cheerio always
  // materializes a head element, so test the source, not the tree).
  const scope = /<head[\s>]/i.test(src) ? $("head").first() : $.root();
  if (!scope.find("title").first().text().trim()) gaps.push("missing-title");
  const byName = new Map();
  const byProp = new Map();
  scope.find("meta").each((_, el) => {
    const c = ($(el).attr("content") ?? "").trim();
    const n = $(el).attr("name");
    const p = $(el).attr("property");
    if (n && !byName.has(n.toLowerCase())) byName.set(n.toLowerCase(), c);
    if (p && !byProp.has(p.toLowerCase())) byProp.set(p.toLowerCase(), c);
  });
  const has = (map, k) => (map.get(k) ?? "") !== "";
  if (!has(byName, "description")) gaps.push("missing-meta-description");
  if (!(scope.find('link[rel="canonical"]').first().attr("href") ?? "").trim()) {
    gaps.push("missing-canonical");
  }
  for (const t of ["og:title", "og:type", "og:image", "og:url"]) {
    if (!has(byProp, t)) gaps.push(`missing-${t}`);
  }
  if (!has(byProp, "og:description")) gaps.push("missing-og:description");
  // X cards use name= (not property=); title/description/image fall back to og:.
  if (!has(byName, "twitter:card")) gaps.push("missing-twitter:card");
  if (!has(byName, "twitter:title") && !has(byProp, "og:title")) gaps.push("missing-twitter:title");
  if (!has(byName, "twitter:description") && !has(byProp, "og:description")) {
    gaps.push("missing-twitter:description");
  }
  if (!has(byName, "twitter:image") && !has(byProp, "og:image")) gaps.push("missing-twitter:image");
  return gaps;
}

const pages = [];
const skipped = [];
let gapCount = 0;
for (const f of listHtml(siteDir)) {
  const rel = relative(siteDir, f);
  const kind = classify(readFileSync(f));
  if (kind !== "page") {
    skipped.push({ file: rel, reason: kind });
    continue;
  }
  const gaps = auditPage(f);
  gapCount += gaps.length;
  pages.push({ file: rel, gaps });
}
const site = {};
for (const f of ["robots.txt", "sitemap.xml", "llms.txt"]) {
  const ok = existsSync(join(siteDir, f));
  site[f] = ok ? "present" : "missing";
  if (!ok) gapCount += 1;
}

if (asJson) {
  console.log(JSON.stringify({ pages, skipped, site, gaps: gapCount }, null, 2));
} else {
  for (const p of pages)
    console.log(p.gaps.length ? `GAP ${p.file}: ${p.gaps.join(", ")}` : `OK ${p.file}`);
  for (const s of skipped) console.log(`SKIP ${s.file} (${s.reason})`);
  for (const [k, v] of Object.entries(site))
    console.log(`${v === "present" ? "OK" : "GAP"} /${k}: ${v}`);
  console.log(gapCount ? `${gapCount} gap(s)` : "clean");
}
process.exit(gapCount ? 1 : 0);
