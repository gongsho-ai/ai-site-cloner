#!/usr/bin/env node
// Flatten an HTTrack multi-host mirror into ./site.
//
// HTTrack stores each host in its own directory:
//
//     <mirror-dir>/<main-host>/...   (pages + same-domain assets)
//     <mirror-dir>/s2.wp.com/...      (CDN assets)
//     ...
//
// This moves everything up one level so the site is servable from ./dst
// and drops one "../" level from cross-host references to match:
//
//     node flatten-httrack.js --main-host example.com [--src site-httrack] [--dst sites/example.com]
import { promises as fs } from "node:fs";
import path from "node:path";

const USAGE =
  "Usage: node flatten-httrack.js --main-host <host> [--src site-httrack] [--dst sites/<host>]";
const REWRITE_EXTS = new Set([".html", ".css", ".js", ".xml"]);
const SKIP_TOP_DIRS = new Set(["hts-cache"]);

function parseArgs(argv) {
  const args = { src: "site-httrack", dst: null, mainHost: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") continue; // end-of-options separator (e.g. `pnpm flatten -- --help`)
    if (a === "--src" || a === "--dst" || a === "--main-host") {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      args[a.slice(2).replace(/-(.)/g, (_, c) => c.toUpperCase())] = v;
    } else if (a === "--help" || a === "-h") {
      console.log(USAGE);
      process.exit(0);
    } else throw new Error(`unknown argument: ${a}`);
  }
  if (!args.mainHost) throw new Error("--main-host is required");
  if (!args.dst) args.dst = `sites/${args.mainHost}`;
  return args;
}

const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

let args;
try {
  args = parseArgs(process.argv.slice(2));
} catch (err) {
  console.error(`error: ${err.message}`);
  console.log(USAGE);
  process.exit(1);
}
const MAIN_HOST = args.mainHost;
const src = path.resolve(args.src);
const main = path.join(src, MAIN_HOST);
try {
  if (!(await fs.stat(main)).isDirectory()) throw new Error("not a dir");
} catch {
  fail(`not an httrack mirror: ${main} missing`);
}

const top = await fs.readdir(src, { withFileTypes: true });
const others = top
  .filter((e) => e.isDirectory() && e.name !== MAIN_HOST && !SKIP_TOP_DIRS.has(e.name))
  .map((e) => e.name)
  .sort();
if (path.resolve(args.dst) === src) fail("src and dst must differ");
try {
  await fs.stat(args.dst);
  fail(`dst exists: move it aside first (rm -rf ${args.dst})`);
} catch (err) {
  if (err.code !== "ENOENT") throw err;
}
await fs.mkdir(args.dst, { recursive: true });

for (const name of await fs.readdir(main)) {
  await fs.rename(path.join(main, name), path.join(args.dst, name));
}
for (const name of others) {
  await fs.rename(path.join(src, name), path.join(args.dst, name));
}

const hostAlt = others.map(escapeRe).join("|");
const pat = new RegExp(`(?<![\\w.])(?<dots>(?:\\.\\./)*)(?<host>${hostAlt})/`, "g");
let rewrote = 0;

async function* walk(dir) {
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else yield p;
  }
}

for await (const p of walk(args.dst)) {
  if (!REWRITE_EXTS.has(path.extname(p).toLowerCase())) continue;
  const text = await fs.readFile(p, "utf8");
  const fixed = text.replace(pat, (...a) => {
    const g = a.at(-1);
    const n = (g.dots.match(/\.\.\//g) ?? []).length;
    return "../".repeat(Math.max(0, n - 1)) + g.host + "/";
  });
  if (fixed !== text) {
    await fs.writeFile(p, fixed);
    rewrote++;
  }
}

const info = {
  tool: "httrack",
  main_host: MAIN_HOST,
  asset_hosts: others,
  flattened_at: new Date().toISOString(),
};
await fs.writeFile(path.join(args.dst, ".mirror-info.json"), JSON.stringify(info, null, 2));

const leftovers = (await fs.readdir(src)).sort();
console.log(
  `moved ${MAIN_HOST} + ${others.length} host dirs -> ${args.dst}/ (${rewrote} files rewritten)`
);
console.log(`leftover in ${args.src} (safe to delete): ${leftovers}`);
process.exit(0);
