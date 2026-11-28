// collect-coverage.mjs — Playwright runtime usage evidence for dead-code review.
// Usage: node collect-coverage.mjs <site-dir>
// Loads every real page locally with CSS+JS coverage, scrolls to trigger lazy
// handlers, and maps used/total bytes back to local asset files. Read-only:
// writes clone-report/<domain>/coverage.json and exits 0 always. Pair with
// optimize-audit.mjs — a 0%-used local file corroborates an orphan/dead
// finding, never a delete order on its own.
import http from "node:http";
import { promises as fs } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const siteDir = path.resolve(process.argv[2] ?? "");
if (!siteDir) {
  console.error("usage: node collect-coverage.mjs <site-dir>");
  process.exit(2);
}
const domain = path.basename(siteDir);
const stateDir = path.resolve(process.cwd(), "clone-report", domain);

async function walk(dir, out = []) {
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await walk(p, out);
    else if (e.name.endsWith(".html")) out.push(p);
  }
  return out;
}

async function isRealPage(file) {
  const rel = path.relative(siteDir, file);
  if (rel.split(path.sep).includes("assets")) return false;
  const buf = await fs.readFile(file);
  if (buf.subarray(0, 8000).includes(0)) return false; // binary as .html
  const head = buf.subarray(0, 16000).toString("utf8").toLowerCase();
  if (!head.includes("<html")) return false;
  if (head.includes("<rss") || head.includes("<feed")) return false;
  return true;
}

const routeOf = (rel) =>
  rel === "index.html" ? "/" : `/${rel.replace(/\/index\.html$/, "/").replace(/\.html$/, "")}`;

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

function serve(root) {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://local");
      let p = decodeURIComponent(url.pathname);
      if (p.endsWith("/")) p += "index.html";
      let file = path.join(root, p);
      try {
        const st = await fs.stat(file);
        if (st.isDirectory()) file = path.join(file, "index.html");
      } catch {
        for (const cand of [file + ".html", path.join(file, "index.html")]) {
          try {
            await fs.stat(cand);
            file = cand;
            break;
          } catch {
            /* next candidate */
          }
        }
      }
      const buf = await fs.readFile(file);
      res.writeHead(200, {
        "content-type": TYPES[path.extname(file)] ?? "application/octet-stream",
      });
      res.end(buf);
    } catch {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("not found");
    }
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function usedBytes(entry) {
  let used = 0;
  for (const r of entry.ranges) used += r.end - r.start;
  return Math.min(used, entry.text.length);
}

const server = await serve(siteDir);
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;
const browser = await chromium.launch();
const files = new Map(); // rel path -> { total, used, pages }
let pageCount = 0;

for (const file of await walk(siteDir)) {
  if (!(await isRealPage(file))) continue;
  const rel = path.relative(siteDir, file).split(path.sep).join("/");
  pageCount += 1;
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await Promise.all([page.coverage.startCSSCoverage(), page.coverage.startJSCoverage()]);
  await page.goto(base + routeOf(rel), { waitUntil: "load", timeout: 20000 });
  await page.evaluate(async () => {
    const h = document.body?.scrollHeight ?? 0;
    for (let y = 0; y <= h; y += 800) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 60));
    }
    window.scrollTo(0, 0);
  });
  await page.waitForTimeout(500);
  const [css, js] = await Promise.all([
    page.coverage.stopCSSCoverage(),
    page.coverage.stopJSCoverage(),
  ]);
  await page.close();
  const seen = new Map(); // local file -> { used, total } summed for this page
  for (const entry of [...css, ...js]) {
    let pathname;
    try {
      const url = new URL(entry.url);
      if (url.host !== `127.0.0.1:${port}`) continue;
      pathname = decodeURIComponent(url.pathname).replace(/^\//, "");
    } catch {
      continue;
    }
    if (!/\.(css|js)$/.test(pathname)) continue; // page inline blocks are not files
    const total = entry.text?.length ?? 0;
    if (!total) continue;
    const prev = seen.get(pathname) ?? { used: 0, total: 0 };
    prev.used += usedBytes(entry);
    prev.total += total;
    seen.set(pathname, prev);
  }
  for (const [pathname, v] of seen) {
    const prev = files.get(pathname) ?? { total: v.total, used: 0, pages: 0 };
    prev.total = Math.max(prev.total, v.total);
    prev.used = Math.max(prev.used, Math.min(v.used, v.total));
    prev.pages += 1;
    files.set(pathname, prev);
  }
}

await browser.close();
server.close();

const rows = [...files.entries()]
  .map(([rel, v]) => ({ file: rel, ...v, pct: Math.round((100 * v.used) / v.total) }))
  .sort((a, b) => a.pct - b.pct || a.file.localeCompare(b.file));
await fs.mkdir(stateDir, { recursive: true });
await fs.writeFile(
  path.join(stateDir, "coverage.json"),
  JSON.stringify({ generatedAt: new Date().toISOString(), domain, pageCount, files: rows }, null, 2)
);
const unused = rows.filter((r) => r.used === 0);
console.log(`COVERAGE ${domain} — ${pageCount} pages, ${rows.length} local css/js files`);
for (const r of rows) {
  console.log(
    `  ${String(r.pct).padStart(3)}% ${r.file} (${r.used}/${r.total}B, ${r.pages} pages)`
  );
}
if (unused.length) {
  console.log(
    `FULLY-UNUSED (${unused.length} — corroborates orphan/dead findings, review before delete):`
  );
  for (const r of unused) console.log(`  ${r.file}`);
} else {
  console.log("no fully-unused local css/js files.");
}
