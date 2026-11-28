#!/usr/bin/env node
// strip-comments.mjs — remove every comment from a static mirror: HTML
// comments in pages, CSS comments in <style> and .css, JS comments in
// <script> and .js. License headers (/*! ... */) are always kept.
// Parse-and-reprint only: no compression, no mangling, no rule merging —
// comments go, code stays equivalent (your formatter owns the layout).
// Usage: node strip-comments.mjs <site-dir> [--dry-run]
// Destructive in place (back up first); --dry-run only reports.
// Exit 0 = all files processed, 1 = some files failed (listed, left untouched).
import { promises as fs } from "node:fs";
import path from "node:path";
import { minify as minifyHtml } from "html-minifier-terser";
import { minify as minifyJs } from "terser";
import CleanCSS from "clean-css";

const dryRun = process.argv.includes("--dry-run");
const siteDir = path.resolve(process.argv.find((a, i) => i > 1 && !a.startsWith("--")) ?? "");
if (!siteDir) {
  console.error("usage: node strip-comments.mjs <site-dir> [--dry-run]");
  process.exit(2);
}

const LICENSE_RE = /^!|@preserve|@license|@cc_on/i;
const HTML_OPTS = {
  removeComments: true,
  // SSI / conditional / knockout markers are code, not comments — keep them
  // on mirrors that have them (this mirror has none; verified before adding).
  ignoreCustomComments: [/^#/, /^\[if[\s\S]*\]>/, /\[endif\]$/, /^ko\b/, /^\/ko$/],
  collapseWhitespace: false,
  decodeEntities: false,
  keepClosingSlash: true,
  minifyCSS: { level: { 1: { specialComments: "all" } } },
  minifyJS: { compress: false, mangle: false, format: { comments: LICENSE_RE } },
};
// compress:false + mangle:false = strip comments, reprint code, nothing else
const JS_OPTS = { compress: false, mangle: false, format: { comments: LICENSE_RE } };
const CSS_OPTS = { level: { 1: { specialComments: "all" } } };

async function walk(dir) {
  const out = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else out.push(p);
  }
  return out;
}
const isBinary = (buf) => buf.subarray(0, 8000).includes(0);
const stripBom = (t) => (t.charCodeAt(0) === 0xfeff ? ["\uFEFF", t.slice(1)] : ["", t]);

let changed = 0;
let saved = 0;
const failures = [];

for (const abs of await walk(siteDir)) {
  const rel = path.relative(siteDir, abs);
  const ext = path.extname(abs).toLowerCase();
  const raw = await fs.readFile(abs);
  if (isBinary(raw)) continue;
  const inAssets = rel.split(path.sep).includes("assets");
  const kind =
    ext === ".html" && !inAssets ? "html" : ext === ".js" ? "js" : ext === ".css" ? "css" : null;
  if (!kind) continue;
  const [bom, text] = stripBom(raw.toString("utf8"));
  let next;
  try {
    if (kind === "html") next = await minifyHtml(text, HTML_OPTS);
    else if (kind === "js") {
      const out = await minifyJs(text, JS_OPTS);
      if (out.error) throw out.error;
      if (out.code == null) throw new Error("empty minifier output");
      next = out.code;
    } else {
      const out = new CleanCSS(CSS_OPTS).minify(text);
      if (out.errors.length) throw new Error(out.errors.join("; "));
      next = out.styles;
    }
  } catch (err) {
    failures.push(`${rel}: ${(err && err.message) || err}`);
    continue;
  }
  if (next === undefined || next === text) continue;
  changed++;
  saved += Buffer.byteLength(text) - Buffer.byteLength(next);
  if (!dryRun) await fs.writeFile(abs, bom + next);
}

console.log(
  `${dryRun ? "DRY RUN — " : ""}${changed} file(s) stripped, ~${(saved / 1024).toFixed(1)} KB reclaimable`
);
if (failures.length) {
  console.error(`failed (${failures.length}):`);
  for (const f of failures) console.error(`  ${f}`);
  process.exit(1);
}
