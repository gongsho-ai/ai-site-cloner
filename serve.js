#!/usr/bin/env node
// Local mode: serve one static mirror over HTTP (mirrors live in ./sites/<domain>).
//
// Usage:
//     node serve.js [--dir sites/example.com] [--host 127.0.0.1] [--port 8000] [--open]
//
// Stdlib only. Serves directory indexes (so /about/ works), redirects
// /about to /about/, and disables caching so edits show immediately.
import { createServer } from "node:http";
import { createReadStream, promises as fs } from "node:fs";
import { execFile } from "node:child_process";
import path from "node:path";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".eot": "application/vnd.ms-fontobject",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
};

function parseArgs(argv) {
  const args = { dir: "site", host: "127.0.0.1", port: 8000, open: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") continue; // end-of-options separator (e.g. `pnpm serve -- --port 8080`)
    if (a === "--open") args.open = true;
    else if (a === "--dir" || a === "--host" || a === "--port") {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      args[a.slice(2)] = a === "--port" ? Number(v) : v;
    } else if (a === "--help" || a === "-h") {
      console.log("Usage: node serve.js [--dir site] [--host 127.0.0.1] [--port 8000] [--open]");
      process.exit(0);
    } else throw new Error(`unknown argument: ${a}`);
  }
  if (!Number.isInteger(args.port)) throw new Error("--port must be an integer");
  return args;
}

function openBrowser(url) {
  const cmd =
    process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  execFile(cmd, args, (err) => {
    if (err) console.error(`could not open browser: ${err.message}`);
  });
}

let args;
try {
  args = parseArgs(process.argv.slice(2));
} catch (err) {
  console.error(`error: ${err.message}`);
  console.log("Usage: node serve.js [--dir site] [--host 127.0.0.1] [--port 8000] [--open]");
  process.exit(1);
}
const root = path.resolve(args.dir);
try {
  if (!(await fs.stat(root)).isDirectory()) throw new Error("not a directory");
} catch {
  console.error(`directory not found: ${root}`);
  process.exit(1);
}

const server = createServer(async (req, res) => {
  const send = (code, body, type = "text/plain; charset=utf-8") => {
    res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store, must-revalidate" });
    res.end(req.method === "HEAD" ? null : body);
  };
  try {
    if (req.method !== "GET" && req.method !== "HEAD") return send(405, "method not allowed\n");
    const url = new URL(req.url ?? "/", "http://x");
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return send(400, "bad request\n");
    }
    const abs = path.normalize(path.join(root, pathname));
    if (abs !== root && !abs.startsWith(root + path.sep)) return send(403, "forbidden\n");
    let st;
    try {
      st = await fs.stat(abs);
    } catch {
      return send(404, "not found\n");
    }
    if (st.isDirectory()) {
      if (!pathname.endsWith("/")) {
        res.writeHead(301, {
          Location: pathname + "/" + url.search,
          "Cache-Control": "no-store, must-revalidate",
        });
        res.end();
        return;
      }
      const index = path.join(abs, "index.html");
      try {
        if (!(await fs.stat(index)).isFile()) throw new Error("no index");
      } catch {
        return send(404, "not found\n");
      }
      res.writeHead(200, {
        "Content-Type": MIME[".html"],
        "Cache-Control": "no-store, must-revalidate",
      });
      if (req.method === "HEAD") return res.end();
      createReadStream(index).pipe(res);
      return;
    }
    if (!st.isFile()) return send(404, "not found\n");
    const type = MIME[path.extname(abs).toLowerCase()] ?? "application/octet-stream";
    res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store, must-revalidate" });
    if (req.method === "HEAD") return res.end();
    createReadStream(abs).pipe(res);
  } catch (err) {
    if (!res.headersSent) send(500, "internal error\n");
    console.error(err);
  }
});

server.on("request", (req, res) =>
  res.on("finish", () =>
    console.log(`${req.socket.remoteAddress} "${req.method} ${req.url}" ${res.statusCode}`)
  )
);

server.listen(args.port, args.host, () => {
  const url = `http://${args.host}:${server.address().port}/`;
  console.log(`serving ${root} at ${url}  (Ctrl-C to stop)`);
  if (args.open) setTimeout(() => openBrowser(url), 500);
});
process.on("SIGINT", () => {
  console.log("\nstopped");
  process.exit(0);
});
