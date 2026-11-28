#!/usr/bin/env node
// detect-cms.mjs — fingerprint which CMS built a static mirror.
// Usage: node detect-cms.mjs <site-dir>   (run from the repo root)
// Merges {cms, detectedAt, detector, evidence} into
// clone-report/<domain>/site-fetch.manifest.json (never inside the mirror).
// Prints `cms=<wordpress|squarespace|ghost|generic>` plus the evidence.
// Exit 0 always — generic is a valid answer, not a failure.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const siteDir = process.argv[2];
if (!siteDir) {
  console.error("usage: node detect-cms.mjs <site-dir>");
  process.exit(2);
}
const root = resolve(siteDir);

function* htmlFiles(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "assets") continue;
      yield* htmlFiles(p);
    } else if (e.isFile() && e.name.endsWith(".html")) yield p;
  }
}

// Mirror pages only: raw mirrors store CSS/JS bundles and feeds under .html
// names, and their innards (e.g. Noticons brand glyphs) are not CMS evidence.
function isPageHtml(text) {
  const head = text.trimStart().slice(0, 2000).toLowerCase();
  if (head.startsWith("<?xml") || head.startsWith("<rss") || head.startsWith("<feed")) return false;
  return head.includes("<html") || head.includes("<head") || head.includes("<!doctype");
}

const RULES = [
  {
    cms: "wordpress",
    markers: [
      /<meta[^>]+name=["']generator["'][^>]+content=["']WordPress/i,
      /wp-json/i,
      /wp-includes\//i,
      /wp-content\//i, // survives cleanup: assets keep their wp-content/ subpaths
      /wp-block-/i, // survives cleanup: block class names stay in markup
      /wp-emoji/i,
      /xmlrpc\.php/i,
    ],
  },
  {
    cms: "squarespace",
    markers: [
      /templateVersion/i,
      /Static\.SQUARESPACE_CONTEXT/i,
      /websiteId/i,
      /squarespace/i, // covers static1.squarespace.com, sqs- classes, sqs bundles
    ],
  },
  {
    cms: "ghost",
    markers: [/<meta[^>]+name=["']generator["'][^>]+content=["']Ghost/i, /\/ghost\/api\//i],
  },
];

const evidence = [];
const counts = new Map(RULES.map((r) => [r.cms, 0]));
let scanned = 0;
for (const file of htmlFiles(root)) {
  if (scanned++ > 50) break; // sample cap: markers repeat everywhere on CMS output
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    continue;
  }
  if (!isPageHtml(text)) continue;
  const short = file.split("/").slice(-2).join("/");
  // Strip <style> blocks first: font icon sets (e.g. Noticons) ship brand
  // glyph names like .noticon-squarespace that are not CMS evidence.
  const scan = text.replace(/<style[\s\S]*?<\/style>/gi, "");
  for (const rule of RULES) {
    for (const re of rule.markers) {
      const m = scan.match(re);
      if (m) {
        counts.set(rule.cms, counts.get(rule.cms) + 1);
        if (evidence.length < 8) evidence.push(`${rule.cms}: ${m[0].slice(0, 80)} (${short})`);
        break;
      }
    }
  }
}
let cms = "generic";
let best = 0;
for (const rule of RULES) {
  if (counts.get(rule.cms) > best) {
    best = counts.get(rule.cms);
    cms = rule.cms;
  }
}

const record = {
  cms,
  detectedAt: new Date().toISOString(),
  detector: "site-fetch/detect-cms.mjs",
  evidence: evidence.slice(0, 8),
};
const stateDir = join(process.cwd(), "clone-report", basename(root));
mkdirSync(stateDir, { recursive: true });
const statePath = join(stateDir, "site-fetch.manifest.json");
let state = {};
try {
  state = JSON.parse(readFileSync(statePath, "utf8"));
} catch {
  /* first writer wins */
}
writeFileSync(statePath, JSON.stringify({ ...state, ...record }, null, 2) + "\n");
console.log(`cms=${cms}`);
for (const e of record.evidence) console.log(`  ${e}`);
console.log(`wrote ${statePath}`);
