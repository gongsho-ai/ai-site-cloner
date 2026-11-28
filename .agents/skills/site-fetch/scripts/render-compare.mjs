// render-compare.mjs — Playwright fidelity gate for a static mirror.
// Usage: node render-compare.mjs <site-dir> [--live <base-url>]
// Loads every real page locally in headless Chromium and records console
// errors plus failed local requests. Screenshots land in
// clone-report/<domain>/screenshots/ (git-ignored, never inside the mirror).
// With --live, each live twin loads too for text-parity comparison.
// Exit 0 = local render clean; exit 1 = console errors or failed local refs.
import http from "node:http";
import { promises as fs } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

const siteDir = path.resolve(process.argv[2] ?? "");
if (!siteDir) {
  console.error("usage: node render-compare.mjs <site-dir> [--live <base-url>]");
  process.exit(2);
}
const liveIdx = process.argv.indexOf("--live");
const liveBase = liveIdx >= 0 ? process.argv[liveIdx + 1] : null;
if (liveIdx >= 0 && !liveBase) {
  console.error("usage: node render-compare.mjs <site-dir> [--live <base-url>]");
  process.exit(2);
}
const domain = path.basename(siteDir);
const stateDir = path.resolve(process.cwd(), "clone-report", domain);
const shotsDir = path.join(stateDir, "screenshots");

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

const slugOf = (rel) =>
  rel === "index.html"
    ? "home"
    : rel
        .replace(/\/index\.html$/, "")
        .replace(/\.html$/, "")
        .replace(/\//g, "-");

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

const server = await serve(siteDir);
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;
const browser = await chromium.launch();
const pages = [];
let failures = 0;

for (const file of await walk(siteDir)) {
  if (!(await isRealPage(file))) continue;
  const rel = path.relative(siteDir, file).split(path.sep).join("/");
  const slug = slugOf(rel);
  const route = routeOf(rel);
  const entry = { route, slug, screenshot: `screenshots/${slug}.png` };
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const problems = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") problems.push(`console: ${msg.text()}`.slice(0, 300));
  });
  page.on("pageerror", (err) => problems.push(`pageerror: ${String(err)}`.slice(0, 300)));
  page.on("requestfailed", (req) => {
    if (req.url().startsWith(base)) problems.push(`failed: ${req.url().slice(base.length)}`);
  });
  page.on("response", (res) => {
    if (res.url().startsWith(base) && res.status() >= 400) {
      problems.push(`http-${res.status()}: ${res.url().slice(base.length)}`);
    }
  });
  await page.goto(base + route, { waitUntil: "load", timeout: 20000 });
  await page.waitForTimeout(700);
  entry.localText = await page.evaluate(() => document.body?.innerText.length ?? 0);
  await fs.mkdir(shotsDir, { recursive: true });
  await page.screenshot({ path: path.join(shotsDir, `${slug}.png`) });
  await page.close();
  if (liveBase) {
    const live = await browser.newPage();
    try {
      await live.goto(liveBase + route, { waitUntil: "load", timeout: 20000 });
      await live.waitForTimeout(700);
      entry.liveText = await live.evaluate(() => document.body?.innerText.length ?? 0);
      await live.screenshot({ path: path.join(shotsDir, `${slug}.live.png`) });
      const gap = Math.abs(entry.liveText - entry.localText) / Math.max(entry.liveText, 1);
      if (gap > 0.3) problems.push(`text-gap: local ${entry.localText} vs live ${entry.liveText}`);
    } catch (err) {
      entry.liveError = String(err).split("\n")[0].slice(0, 200);
    }
    await live.close();
  }
  entry.problems = problems;
  if (problems.length) failures += 1;
  pages.push(entry);
  console.log(`${problems.length ? "WARN" : "OK"} ${route} (${entry.localText} chars)`);
  for (const p of problems) console.log(`  ${p}`);
}

await browser.close();
server.close();
await fs.mkdir(stateDir, { recursive: true });
await fs.writeFile(
  path.join(stateDir, "render-compare.json"),
  JSON.stringify({ generatedAt: new Date().toISOString(), domain, pages }, null, 2)
);
console.log(`wrote ${path.join(stateDir, "render-compare.json")} (${pages.length} pages)`);
process.exit(failures ? 1 : 0);
