#!/usr/bin/env node
// organize.mjs — move non-page assets under assets/ and rewrite references.
// Usage: node organize.mjs <site-dir> [--dry-run]   (--dry-run first; refuses to run twice)
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import * as cheerio from "cheerio";

const DROP = new Set([".mirror-info.json"]); // legacy in-tree copy (pre-move mirrors)
const ROOT_META = new Set(["osd.xml", "robots.txt", "favicon.ico"]);
const FONT_EXT = new Set([".ttf", ".otf", ".woff", ".woff2", ".eot"]);
const IMG_EXT = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif", ".svg", ".ico"]);
const ASSET_ONLY_EXT = new Set([...IMG_EXT, ...FONT_EXT, ".mp4", ".webm", ".mp3", ".wav", ".ogg"]);

const dryRun = process.argv.includes("--dry-run");
const siteDir = path.resolve(process.argv.find((a, i) => i > 1 && !a.startsWith("--")) ?? "");
if (!siteDir) {
  console.error("usage: node organize.mjs <site-dir> [--dry-run]");
  process.exit(2);
}

const domain = path.basename(siteDir);
const STATE_DIR = path.resolve(process.cwd(), "clone-report", domain);
const MANIFEST = path.join(STATE_DIR, "site-cleanup.manifest.json");
for (const seen of [
  MANIFEST,
  path.resolve(process.cwd(), `${domain}.clone-report.site-cleanup.manifest.json`), // legacy
  path.join(siteDir, "assets/.site-cleanup.json"), // legacy: pre-move mirrors
]) {
  try {
    await fs.access(seen);
    console.error(`refusing: already organized (${seen} exists)`);
    process.exit(2);
  } catch {
    /* not organized yet */
  }
}

async function walk(dir) {
  const out = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else out.push(p);
  }
  return out;
}

// Content sniff: httrack mirrors store CSS/JS/RSS under .html names.
function sniff(text, ext) {
  const head = text.slice(0, 2000).replace(/^(\s|\/\*[\s\S]*?\*\/)+/, "");
  if (/<\?xml|<(rss|feed|urlset)[\s>]/.test(head)) return "xml";
  if (/<!doctype html|<html[\s>]/i.test(head)) return "html";
  if (/^[\s\S]{0,500}@charset|^[\w\s\-#.:,>~*[\]()="']{0,200}\{[^;{}]{0,200}:/.test(head))
    return "css";
  if (
    /^\s*(import |export |const |let |var |function |\/\*|\(function|!function|window\.|wpcom_|["']use strict)/m.test(
      head
    )
  )
    return "js";
  return (
    { ".css": "css", ".js": "js", ".xml": "xml", ".html": "html", ".htm": "html" }[ext] ?? "bin"
  );
}
const unhash = (b) => b.replace(/^(.+?)[0-9a-f]{4,}(\.[^.]+)$/i, "$1$2"); // beach6410.jpg -> beach.jpg

const files = await walk(siteDir);
const moves = []; // {from rel, to rel, reason}
const pages = []; // rel paths of HTML/XML pages (stay, get rewritten)
const textual = new Set(); // rel paths whose bytes get rewritten (pages + moved css)
const seen = new Map(); // sha256 -> to-rel (dedupe identical files)
const dropped = [];

for (const abs of files) {
  const rel = path.relative(siteDir, abs);
  const base = path.basename(rel);
  if (DROP.has(base)) {
    dropped.push({ rel, action: "drop" });
    continue;
  }
  const buf = await fs.readFile(abs);
  const isText = !buf.subarray(0, 8000).includes(0);
  const text = isText ? buf.toString("utf8") : "";
  const kind = isText ? sniff(text, path.extname(rel).toLowerCase()) : "bin";
  const top = rel.split(path.sep)[0];

  if (kind === "html" || kind === "xml") {
    if (ASSET_ONLY_EXT.has(path.extname(base).toLowerCase())) {
      /* asset ext (svg/img/font/media): never a page */
    } else if (top === "_static" || base.startsWith("remote-login")) {
      /* mislabeled asset: fall through */
    } else if (!top.includes(".")) {
      pages.push(rel);
      textual.add(rel);
      continue;
    } // page route or root
    else if (kind === "xml" && top !== "feed" && top !== "comments") {
      /* asset xml: fall through */
    } else {
      pages.push(rel);
      textual.add(rel);
      continue;
    }
  }
  if (!rel.includes(path.sep) && (ROOT_META.has(base) || kind === "html")) {
    // root index.html / osd.xml stay
    if (kind === "html" || kind === "xml") {
      pages.push(rel);
      textual.add(rel);
    }
    continue;
  }
  // Asset -> bucket under assets/, preserving subpath below the host dir.
  const sub = rel.includes(path.sep) ? rel.slice(top.length + 1) : base;
  let ext = path.extname(base).toLowerCase();
  let fixed = base;
  if ((kind === "css" || kind === "js") && ext === ".html") {
    ext = kind === "css" ? ".css" : ".js";
    fixed = base.replace(/\.html$/i, ext);
  }
  let bucket = "misc";
  if (kind === "css") bucket = "css";
  else if (kind === "js") bucket = "js";
  else if (
    FONT_EXT.has(ext) ||
    /(^|\/)fonts?\//.test(rel) ||
    (ext === ".svg" && /noticon|font/i.test(rel))
  )
    bucket = "fonts";
  else if (IMG_EXT.has(ext)) bucket = ext === ".ico" ? "icons" : "img";
  else if (kind === "xml") bucket = "xml";
  let to = path.join(
    "assets",
    bucket,
    rel.includes(path.sep) ? path.join(top, path.dirname(sub), fixed) : fixed
  );
  if (!rel.includes(path.sep) && kind === "js") to = path.join("assets", "js", "vendor", fixed); // root-level JS snippet
  const hash = createHash("sha256").update(buf).digest("hex");
  if (seen.has(hash)) {
    moves.push({ from: rel, to: seen.get(hash), deduped: true });
    continue;
  }
  seen.set(hash, to);
  moves.push({ from: rel, to, deduped: false });
  if (kind === "css") textual.add(to);
}

// Old-reference keys -> new root-relative target (forward slashes).
const keyFor = (p) => p.split(path.sep).join("/");
const urlMap = new Map();
for (const m of moves) {
  const to = keyFor(m.to);
  urlMap.set(keyFor(m.from), to);
  const alias = unhash(path.basename(m.from));
  if (alias !== path.basename(m.from))
    urlMap.set(keyFor(path.join(path.dirname(m.from), alias)), to);
}

// Rewrite one URL: map path portion, preserve query+fragment (tracked queries survive).
function relativize(hit, fromDir) {
  let r = path.posix.relative("/" + fromDir, "/" + hit);
  if (!r.startsWith(".")) r = "./" + r;
  return r;
}
// Absolute URL -> new relative path when its path matches a moved file (any origin host).
function mapAbsolute(u, fromDir) {
  const plain = u.replace(/\\\//g, "/");
  let ap;
  try {
    ap = new URL(plain).pathname.replace(/^\//, "");
  } catch {
    return u;
  }
  const hit = urlMap.get(ap) ?? urlMap.get(unhash(ap));
  if (!hit) return u;
  const rel = relativize(hit, fromDir);
  return u.includes("\\/") ? rel.replace(/\//g, "\\/") : rel;
}
function mapUrl(raw, fromPageDir) {
  if (!raw || /^(data:|#|mailto:|tel:|javascript:)/i.test(raw.trim())) return raw;
  let frag = "",
    query = "",
    p = raw.trim();
  const hi = p.indexOf("#");
  if (hi >= 0) {
    frag = p.slice(hi);
    p = p.slice(0, hi);
  }
  const qi = p.indexOf("?");
  if (qi >= 0) {
    query = p.slice(qi);
    p = p.slice(0, qi);
  }
  if (/^https?:\/\//i.test(p)) {
    // absolute: match by path against moved files
    const mapped = mapAbsolute(p, fromPageDir);
    return mapped === p ? raw : mapped + query + frag;
  }
  if (p.startsWith("//")) return raw; // protocol-relative third party
  if (p === "" && query) return raw;
  const abs = path.posix.normalize(path.posix.join(fromPageDir, p));
  const hit = urlMap.get(abs) ?? urlMap.get(unhash(abs));
  if (!hit) return raw;
  if (query.startsWith("??") || (query.startsWith("?") && p.includes("??"))) query = ""; // _static bundle payload
  let rel = path.posix.relative("/" + fromPageDir, "/" + hit);
  if (!rel.startsWith(".")) rel = "./" + rel;
  return rel + query + frag;
}
const rewriteSrcset = (v, d) =>
  v
    .split(",")
    .map((c) => {
      const [u, ...desc] = c.trim().split(/\s+/);
      return u ? [mapUrl(u, d), ...desc].join(" ") : c;
    })
    .join(", ");
const rewriteCss = (css, d) =>
  css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (m, q, u) =>
    u.startsWith("data:") || u.startsWith("#") ? m : `url(${q}${mapUrl(u, d)}${q})`
  );

const rewrites = []; // {file, count}
const ABS = /https?:(\\\/\\\/|\/\/)[^"\s<>\\]*(?:\\.[^"\s<>\\]*)*/g;
async function rewriteHtml(rel, getText, setText) {
  const dir = path.posix.dirname(keyFor(rel));
  const src = getText();
  if (/^\s*(<\?xml|<(rss|feed|urlset)[\s>])/.test(src)) {
    // RSS/XML: text-level only, never reparse
    const fixed = src.replace(ABS, (u) => mapAbsolute(u, dir));
    if (fixed !== src) {
      setText(fixed);
      rewrites.push({ file: keyFor(rel), count: "xml-urls" });
    }
    return;
  }
  const $ = cheerio.load(src, { decodeEntities: false });
  let n = 0;
  const fix = (el, attr, fn) => {
    const v = $(el).attr(attr);
    if (v == null) return;
    const nv = fn(v);
    if (nv !== v) {
      $(el).attr(attr, nv);
      n++;
    }
  };
  $("[href]").each((_, el) => fix(el, "href", (v) => mapUrl(v, dir)));
  $("[src]").each((_, el) => fix(el, "src", (v) => mapUrl(v, dir)));
  $("[srcset]").each((_, el) => fix(el, "srcset", (v) => rewriteSrcset(v, dir)));
  // Social/sharing image metas (og:image, twitter:image, itemprop image/thumbnailUrl…).
  // itemprop matters: WordPress/Squarespace emit image metas without property/name.
  $("meta[content]").each((_, el) =>
    fix(el, "content", (v) =>
      /og:|twitter:|oembed|image|thumbnail/i.test(
        $(el).attr("property") || $(el).attr("name") || $(el).attr("itemprop") || ""
      )
        ? mapUrl(v, dir)
        : v
    )
  );
  $("*").each((_, el) => {
    // data-* file attrs + inline style url()
    for (const a of Object.keys(el.attribs ?? {})) {
      if (
        a.startsWith("data-") &&
        /\.(jpg|jpeg|png|gif|webp|avif|svg|css|js|ico)(\?|$)/i.test(el.attribs[a])
      )
        fix(el, a, (v) => mapUrl(v, dir));
      if (a === "style" && /url\(/i.test(el.attribs[a])) fix(el, a, (v) => rewriteCss(v, dir));
    }
  });
  $("style").each((_, el) => {
    const t = $(el).html() ?? "";
    const nt = rewriteCss(t, dir);
    if (nt !== t) {
      $(el).text(nt);
      n++;
    }
  });
  $("noscript").each((_, el) => {
    // cheerio keeps noscript content as text: reparse it
    const inner = $(el).html() ?? "";
    if (!/(src|href|srcset)=/.test(inner)) return;
    const $n = cheerio.load(inner, { decodeEntities: false });
    let changed = false;
    const nfix = (e2, attr, fn) => {
      const v = $n(e2).attr(attr);
      if (v == null) return;
      const nv = fn(v);
      if (nv !== v) {
        $n(e2).attr(attr, nv);
        changed = true;
        n++;
      }
    };
    $n("[href]").each((_, e2) => nfix(e2, "href", (v) => mapUrl(v, dir)));
    $n("[src]").each((_, e2) => nfix(e2, "src", (v) => mapUrl(v, dir)));
    $n("[srcset]").each((_, e2) => nfix(e2, "srcset", (v) => rewriteSrcset(v, dir)));
    if (changed) $(el).html($n("body").html() ?? inner);
  });
  let html = $.html();
  const fixed = html.replace(ABS, (u) => mapAbsolute(u, dir)); // ld+json + any absolute text URL
  if (fixed !== html) {
    html = fixed;
    n++;
  }
  if (n > 0) {
    setText(html);
    rewrites.push({ file: keyFor(rel), count: n });
  }
}

if (dryRun) {
  console.log(`DRY RUN — ${files.length} files scanned in ${siteDir}`);
  console.log(`pages (stay, rewrite refs): ${pages.length}`);
  for (const m of moves)
    console.log(`move  ${keyFor(m.from)} -> ${keyFor(m.to)}${m.deduped ? "  [dedupe]" : ""}`);
  for (const d of dropped) console.log(`drop  ${keyFor(d.rel)}`);
  for (const rel of pages) {
    const text = await fs.readFile(path.join(siteDir, rel), "utf8");
    const before = rewrites.length;
    await rewriteHtml(
      rel,
      () => text,
      () => {}
    );
    const made = rewrites.length - before;
    const label = made ? rewrites.pop().count : 0;
    rewrites.length = before;
    console.log(`refs  ${keyFor(rel)}: ${label} rewritten`);
  }
  const deduped = moves.filter((m) => m.deduped).length;
  console.log(
    `verify after apply: file count must be ${files.length - dropped.length - deduped} (${files.length} scanned - ${dropped.length} dropped - ${deduped} deduped; manifest lives at the repo root)`
  );
  process.exit(0);
}

// APPLY: move (never copy), then rewrite.
for (const m of moves.filter((m) => !m.deduped)) {
  await fs.mkdir(path.dirname(path.join(siteDir, m.to)), { recursive: true });
  await fs.rename(path.join(siteDir, m.from), path.join(siteDir, m.to));
}
for (const m of moves.filter((m) => m.deduped)) await fs.unlink(path.join(siteDir, m.from));
for (const d of dropped) await fs.unlink(path.join(siteDir, d.rel));
for (const rel of pages) {
  const abs = path.join(siteDir, rel);
  const text = await fs.readFile(abs, "utf8");
  let next = null;
  await rewriteHtml(
    rel,
    () => text,
    (t) => {
      next = t;
    }
  );
  if (next !== null) await fs.writeFile(abs, next);
}
for (const rel of [...textual].filter((t) => !pages.includes(t))) {
  // moved CSS files
  const abs = path.join(siteDir, rel);
  try {
    const css = await fs.readFile(abs, "utf8");
    const dir = path.posix.dirname(keyFor(rel));
    const orig = moves.find((m) => keyFor(m.to) === keyFor(rel));
    const oldDir = orig ? path.posix.dirname(keyFor(orig.from)) : dir;
    // resolve old-relative urls against the file's ORIGINAL dir, emit new-relative.
    // Always re-emit: the CSS file itself moved, so even unmoved targets need
    // a recomputed relative path.
    const fixed = css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (m0, q, u) => {
      if (u.startsWith("data:") || u.startsWith("#") || /^(https?:)?\/\//.test(u)) return m0;
      const oldAbs = path.posix.normalize(path.posix.join(oldDir, u.split(/[?#]/)[0]));
      const hit = urlMap.get(oldAbs) ?? urlMap.get(unhash(oldAbs)) ?? oldAbs;
      let r = path.posix.relative("/" + dir, "/" + hit);
      if (!r.startsWith(".")) r = "./" + r;
      const nu = `url(${q}${r}${u.slice(u.split(/[?#]/)[0].length)}${q})`;
      return nu === m0 ? m0 : nu;
    });
    if (fixed !== css) {
      await fs.writeFile(abs, fixed);
      rewrites.push({ file: keyFor(rel), count: "css-url()" });
    }
  } catch {
    /* binary or unreadable: skip */
  }
}
// Prune dirs left empty by the moves, deepest first (rmdir fails unless empty).
const empties = new Set();
for (const m of moves) {
  let d = path.dirname(m.from);
  while (d && d !== ".") {
    empties.add(d);
    d = path.dirname(d);
  }
}
for (const d of [...empties].sort((a, b) => b.length - a.length)) {
  try {
    await fs.rmdir(path.join(siteDir, d));
  } catch {
    /* non-empty: keep */
  }
}
await fs.mkdir(STATE_DIR, { recursive: true });
await fs.writeFile(MANIFEST, JSON.stringify({ version: 1, moves, dropped, rewrites }, null, 2));
// The fetch state file stays: write-manifest reads cms/evidence from it downstream.
console.log(
  `organized: ${moves.filter((m) => !m.deduped).length} moved, ${moves.filter((m) => m.deduped).length} deduped, ${dropped.length} dropped, ${rewrites.length} files rewritten`
);
