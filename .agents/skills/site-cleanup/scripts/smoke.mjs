// smoke.mjs — pkill-free serve smoke test for a static mirror.
// Usage: node smoke.mjs <site-dir>
// Serves the tree on an ephemeral localhost port in-process, GETs every
// file, and expects 200 for all of them. The server closes before exit, so
// there is no background process to stop — never pkill by pattern around
// this script. Exit 0 = all 200; exit 1 lists the failures.
import http from "node:http";
import { promises as fs } from "node:fs";
import path from "node:path";

const siteDir = path.resolve(process.argv[2] ?? "");
if (!siteDir) {
  console.error("usage: node smoke.mjs <site-dir>");
  process.exit(2);
}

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
  ".eot": "application/vnd.ms-fontobject",
};

async function walk(dir, out = []) {
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await walk(p, out);
    else out.push(p);
  }
  return out;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://local");
    let p = decodeURIComponent(url.pathname);
    if (p.endsWith("/")) p += "index.html";
    let file = path.join(siteDir, p);
    try {
      if ((await fs.stat(file)).isDirectory()) file = path.join(file, "index.html");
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
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
    res.end(buf);
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("not found");
  }
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const files = await walk(siteDir);
const bad = [];
for (const file of files) {
  const rel = path.relative(siteDir, file).split(path.sep).join("/");
  const route = rel.endsWith("/index.html") ? `/${rel.slice(0, -10)}` : `/${rel}`;
  const res = await fetch(base + route);
  await res.arrayBuffer();
  if (res.status !== 200) bad.push(`${res.status} ${rel}`);
}
server.close();

if (bad.length) {
  console.error(`SMOKE FAIL: ${bad.length}/${files.length} non-200`);
  for (const b of bad) console.error(`  ${b}`);
  process.exit(1);
}
console.log(`SMOKE OK: ${files.length} files, all 200`);
