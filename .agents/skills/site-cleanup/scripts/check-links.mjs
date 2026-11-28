#!/usr/bin/env node
// check-links.mjs — resolve-based local link checker for a static mirror.
// Usage: node check-links.mjs <site-dir>
// Exit 0 = all local refs resolve, 1 = broken refs listed, 2 = usage error.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import * as cheerio from "cheerio";

const siteDir = process.argv[2];
if (!siteDir) {
  console.error("usage: node check-links.mjs <site-dir>");
  process.exit(2);
}
const root = resolve(siteDir);
const broken = [];
let checked = 0;

function check(pageAbs, raw) {
  if (!raw) return;
  const u = raw.trim();
  if (u.includes("${")) return; // JS template placeholder, never requested literally
  if (/^(data:|mailto:|tel:|javascript:|#)/i.test(u)) return;
  if (/^[a-z][a-z0-9+.-]*:/i.test(u) || u.startsWith("//")) return;
  let clean = u.split("#")[0].split("?")[0];
  try {
    clean = decodeURIComponent(clean);
  } catch {
    /* keep raw */
  }
  if (!clean) return;
  const abs = clean.startsWith("/") ? join(root, clean) : join(dirname(pageAbs), clean);
  const target = abs.endsWith(sep) ? join(abs, "index.html") : abs;
  checked++;
  if (!existsSync(target)) broken.push(`${rel(pageAbs)} -> ${raw}`);
}
const rel = (p) =>
  p
    .split(sep)
    .join("/")
    .replace(root.split(sep).join("/") + "/", "");

function checkCssUrls(pageAbs, text) {
  for (const m of text.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)) check(pageAbs, m[2]);
}

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile() && (e.name.endsWith(".html") || e.name.endsWith(".css"))) out.push(p);
  }
  return out.sort();
}

for (const file of walk(root)) {
  const raw = readFileSync(file);
  if (raw.subarray(0, 8000).includes(0)) continue; // binary stored as .html
  const text = raw.toString("utf8");
  if (file.endsWith(".css")) {
    checkCssUrls(file, text);
    continue;
  }
  const $ = cheerio.load(text, { decodeEntities: false });
  const refs = [];
  $("[href]").each((_, el) => refs.push(el.attribs.href));
  $("[src]").each((_, el) => refs.push(el.attribs.src));
  $("[srcset]").each((_, el) => {
    for (const c of el.attribs.srcset.split(",")) refs.push(c.trim().split(/\s+/)[0]);
  });
  for (const attr of ["poster", "action", "data-src", "data-large-file", "data-orig-file"]) {
    $(`[${attr}]`).each((_, el) => refs.push(el.attribs[attr]));
  }
  $("noscript").each((_, el) => {
    const inner = $(el).html() ?? "";
    if (!/(src|href|srcset)=/.test(inner)) return;
    const $n = cheerio.load(inner, { decodeEntities: false });
    $n("[href]").each((_, e2) => refs.push($n(e2).attr("href")));
    $n("[src]").each((_, e2) => refs.push($n(e2).attr("src")));
  });
  for (const r of refs) check(file, r);
  checkCssUrls(file, text); // inline <style> and style= attributes
}

if (broken.length) {
  console.error(`Broken local links: ${broken.length}`);
  for (const b of broken) console.error(`  ${b}`);
  process.exit(1);
}
console.log(`OK: all local links resolve (${checked} checked).`);
