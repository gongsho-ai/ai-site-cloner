// localize-srcset.mjs — Pass 3: download image variants + discovered images, rewrite to local.
// Usage: node localize-srcset.mjs [site-dir] [main-host]
//   main-host defaults to the main_host in clone-report/<domain>/site-fetch.manifest.json
//   (older layouts — repo-root or in-mirror mirror-info — are still honored).
// For every http(s) image URL on the main host or a known asset host found in
// srcset, data-large-file and data-orig-file attributes — plus social/sharing
// image URLs in meta (og:image, twitter:image, itemprop image/thumbnail) and
// link[rel=image_src]: download the bytes (3 tries), save under the same
// upload dir as <base>__w{W}[h{H}].ext (bare originals keep bare names, .jpeg
// normalized to .jpg, collisions get a short URL hash), dedupe identical bytes,
// and rewrite the reference to the page-relative local path. Off-host URLs,
// non-images, and failed downloads stay live. Idempotent:
// re-runs change nothing. Results are checked by verify-links.mjs.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import * as cheerio from "cheerio";

const IMG_EXTS = new Set([".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif", ".svg", ".ico"]);
const URL_RE = /https?:\/\/[^\s"'<>]+/g;
const ATTRS = ["srcset", "data-large-file", "data-orig-file"];

const root = resolve(process.argv[2] ?? "site");
let host = process.argv[3];
let assetHosts = [];
for (const c of [
  join(process.cwd(), "clone-report", basename(root), "site-fetch.manifest.json"),
  join(process.cwd(), `${basename(root)}.clone-report.mirror-info.manifest.json`), // legacy
  join(root, ".mirror-info.json"), // legacy: pre-move mirrors
]) {
  try {
    const manifest = JSON.parse(readFileSync(c, "utf8"));
    if (!host && manifest.main_host) host = manifest.main_host;
    if (Array.isArray(manifest.asset_hosts)) assetHosts = manifest.asset_hosts;
    break;
  } catch {
    /* try next */
  }
}
if (!host) {
  console.error("usage: node localize-srcset.mjs [site-dir] [main-host]");
  process.exit(2);
}
host = host.toLowerCase();
const allowedHosts = new Set([host, ...assetHosts.map((h) => String(h).toLowerCase())]);

const cache = new Map(); // url -> site-rooted posix rel path, or null (skip/failed)

async function fetchBytes(url) {
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": "site-clone/1.0" },
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  throw last;
}

const unescapeAttr = (s) =>
  s.replaceAll("&amp;", "&").replaceAll("&#038;", "&").replaceAll("&#38;", "&");
const sha8 = (s) => createHash("sha256").update(s).digest("hex").slice(0, 8);

async function targetFor(url) {
  if (cache.has(url)) return cache.get(url);
  let u;
  try {
    u = new URL(url);
  } catch {
    cache.set(url, null);
    return null;
  }
  if (
    (u.protocol !== "http:" && u.protocol !== "https:") ||
    !allowedHosts.has(u.hostname.toLowerCase())
  ) {
    cache.set(url, null);
    return null;
  }
  const rawExt = extname(u.pathname);
  const base = basename(u.pathname, rawExt);
  const ext = rawExt.toLowerCase() === ".jpeg" ? ".jpg" : rawExt.toLowerCase();
  if (!IMG_EXTS.has(rawExt.toLowerCase())) {
    cache.set(url, null);
    return null;
  }
  let done = null;
  try {
    const data = await fetchBytes(url);
    const localDir = join(root, dirname(u.pathname).replace(/^\/+/, ""));
    mkdirSync(localDir, { recursive: true });
    let name;
    if (u.search) {
      const w = u.searchParams.get("w");
      const h = u.searchParams.get("h");
      name =
        w || h
          ? `${base}__w${w ?? ""}${h ? `h${h}` : ""}${ext}`
          : `${base}__q${sha8(u.search.slice(1))}${ext}`;
    } else {
      name = base + ext;
    }
    let dest = join(localDir, name);
    if (existsSync(dest)) {
      if (!readFileSync(dest).equals(data)) {
        // collision: disambiguate by full URL hash
        dest = join(localDir, `${name.slice(0, -ext.length)}__u${sha8(url)}${ext}`);
        writeFileSync(dest, data);
        console.log(`new(collide) ${url} -> ${relative(root, dest)} (${data.length} bytes)`);
      }
    } else {
      writeFileSync(dest, data);
      console.log(`new ${url} -> ${relative(root, dest)} (${data.length} bytes)`);
    }
    done = relative(root, dest).split(sep).join("/");
  } catch (e) {
    console.log(`FAIL ${url}: ${e.message ?? e}`);
  }
  cache.set(url, done);
  return done;
}

function* htmlFiles(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* htmlFiles(p);
    else if (e.name.endsWith(".html")) yield p;
  }
}

let changedPages = 0;
let totalRefs = 0;
for (const file of htmlFiles(root)) {
  const raw = readFileSync(file);
  if (raw.subarray(0, 8000).includes(0)) continue; // binary stored as .html
  const $ = cheerio.load(raw.toString("utf8"), { decodeEntities: false });
  let n = 0;
  const pageDir = dirname(file);
  for (const el of $("[srcset], [data-large-file], [data-orig-file]").toArray()) {
    for (const attr of ATTRS) {
      const val = el.attribs?.[attr];
      if (val == null) continue;
      let out = val;
      for (const m of val.matchAll(URL_RE)) {
        const target = await targetFor(unescapeAttr(m[0]));
        if (!target) continue;
        out = out.replace(m[0], relative(pageDir, join(root, target)).split(sep).join("/"));
        n++;
        totalRefs++;
      }
      if (out !== val) $(el).attr(attr, out);
    }
  }
  // Social/sharing image URLs: meta (og:image, twitter:image, itemprop
  // image/thumbnail) and link[rel=image_src]. Same gate as organize.mjs.
  const rewriteUrlsIn = async (el, attr) => {
    const val = el.attribs?.[attr];
    if (val == null) return;
    let out = val;
    for (const m of val.matchAll(URL_RE)) {
      const target = await targetFor(unescapeAttr(m[0]));
      if (!target) continue;
      out = out.replace(m[0], relative(pageDir, join(root, target)).split(sep).join("/"));
      n++;
      totalRefs++;
    }
    if (out !== val) $(el).attr(attr, out);
  };
  for (const el of $("meta[content]").toArray()) {
    const name = el.attribs?.property ?? el.attribs?.name ?? el.attribs?.itemprop ?? "";
    if (!/og:|twitter:|oembed|image|thumbnail/i.test(name)) continue;
    await rewriteUrlsIn(el, "content");
  }
  for (const el of $("link[rel]").toArray()) {
    if (
      !String(el.attribs?.rel ?? "")
        .split(/\s+/)
        .includes("image_src")
    )
      continue;
    await rewriteUrlsIn(el, "href");
  }
  if (n > 0) {
    writeFileSync(file, $.html());
    changedPages++;
    console.log(`page ${relative(root, file)}: ${n} refs rewritten`);
  }
}

const vals = [...cache.values()];
console.log(
  `done: ${changedPages} pages changed, ${totalRefs} refs localized, ` +
    `${vals.filter(Boolean).length} urls fetched, ${vals.filter((v) => !v).length} failed/skipped`
);
