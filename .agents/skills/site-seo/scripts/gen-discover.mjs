#!/usr/bin/env node
// gen-discover.mjs — generate robots.txt + sitemap.xml + llms.txt into a static site dir.
// Usage: node gen-discover.mjs <site-dir> <base-url> [--site-name "Name"]
// Stdlib only: needs no install.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

const [siteDir, baseArg, nameFlag, nameVal] = process.argv.slice(2);
if (!siteDir || !baseArg) {
  console.error('usage: node gen-discover.mjs <site-dir> <base-url> [--site-name "Name"]');
  process.exit(2);
}
const base = baseArg.replace(/\/+$/, "");
let siteName = nameFlag === "--site-name" && nameVal ? nameVal : null;
if (!siteName) {
  try {
    siteName = new URL(base).hostname;
  } catch {
    console.error("invalid base-url (need absolute URL, e.g. https://example.com)");
    process.exit(2);
  }
}

function listHtml(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) listHtml(p, out);
    else if (e.isFile() && e.name.endsWith(".html")) out.push(p);
  }
  return out.sort();
}

// Same page-vs-artifact rule as seo-audit.mjs: skip binaries, feeds, CSS/JS.
function isPage(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return false;
  const head = buf.toString("utf8").trimStart().slice(0, 2000).toLowerCase();
  if (head.startsWith("<?xml") || head.startsWith("<rss") || head.startsWith("<feed")) return false;
  return head.includes("<html") || head.includes("<head") || head.includes("<!doctype");
}

const ENT = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  "#39": "'",
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  ldquo: '"',
  rdquo: '"',
  lsquo: "\u2018",
  rsquo: "\u2019",
};
function decodeEnt(s) {
  return s
    .replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, e) => {
      if (e[0] === "#") {
        const n =
          e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        try {
          return String.fromCodePoint(n);
        } catch {
          return m;
        }
      }
      return ENT[e] ?? m;
    })
    .replace(/<[^>]*>/g, "");
}

function pageUrl(rel) {
  const posix = rel.split(sep).join("/").split("/").map(encodeURIComponent).join("/");
  if (posix === "index.html") return `${base}/`;
  if (posix.endsWith("/index.html")) return `${base}/${posix.slice(0, -"index.html".length)}`;
  return `${base}/${posix}`;
}

function pageTitle(file, rel) {
  const t = readFileSync(file, "utf8")
    .match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]
    ?.trim();
  return (t && decodeEnt(t)) || rel;
}

function pageDesc(file) {
  const tag =
    readFileSync(file, "utf8").match(/<meta[^>]+name=["']description["'][^>]*>/i)?.[0] ?? "";
  return decodeEnt(tag.match(/content=["']([^"']*)["']/i)?.[1]?.trim() ?? "");
}

const esc = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const files = listHtml(siteDir).filter((f) => isPage(readFileSync(f)));
const today = new Date().toISOString().slice(0, 10);

writeFileSync(
  join(siteDir, "robots.txt"),
  `User-agent: *\nAllow: /\n\nSitemap: ${base}/sitemap.xml\n`
);

const urls = files
  .map(
    (f) =>
      `  <url>\n    <loc>${esc(pageUrl(relative(siteDir, f)))}</loc>\n    <lastmod>${today}</lastmod>\n  </url>`
  )
  .join("\n");
writeFileSync(
  join(siteDir, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`
);

const items = files
  .map((f) => {
    const rel = relative(siteDir, f);
    const d = pageDesc(f);
    return `- [${pageTitle(f, rel)}](${pageUrl(rel)})${d ? `: ${d}` : ""}`;
  })
  .join("\n");
writeFileSync(
  join(siteDir, "llms.txt"),
  `# ${siteName}\n\n> Static mirror of ${base}.\n\n## Pages\n\n${items}\n\n## Optional\n\n- [Sitemap](${base}/sitemap.xml): machine-readable URL list\n`
);

console.log(`wrote robots.txt, sitemap.xml (${files.length} urls), llms.txt`);
