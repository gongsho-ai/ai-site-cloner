// flatten.mjs — Pass 3: collapse an HTTrack multi-host mirror into one servable tree.
// Usage: node flatten.mjs <mirror-dir> <site-dir> <main-host>   (run from the repo root)
// Moves main-host contents + asset-host dirs up one level, drops one ../ from
// cross-host refs, strips tracking params, fixes root hrefs, merges
// {main_host, asset_hosts} into clone-report/<domain>/site-fetch.manifest.json
// (never inside the mirror).
// Re-clone safe: an existing destination is first moved aside to <site>-prev.
import {
  existsSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  mkdirSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";

const [mirrorArg, siteArg, mainHost] = process.argv.slice(2);
if (!mirrorArg || !siteArg || !mainHost) {
  console.error("usage: node flatten.mjs <mirror-dir> <site-dir> <main-host>");
  process.exit(2);
}
const mirror = resolve(mirrorArg);
const site = resolve(siteArg);

if (mirror === site) {
  console.error("refusing: source and destination are the same");
  process.exit(2);
}
if (existsSync(site)) {
  const prev = site + "-prev";
  if (existsSync(prev)) {
    console.error(`refusing: ${prev} already exists`);
    process.exit(2);
  }
  renameSync(site, prev);
  console.log(`moved existing ${site} -> ${prev}`);
}
const mainDir = join(mirror, mainHost);
if (!existsSync(mainDir)) {
  console.error(`main host dir missing: ${mainDir}`);
  process.exit(2);
}

mkdirSync(site, { recursive: true });
const SKIP_TOP = new Set([
  "hts-cache",
  "cookies.txt",
  "hts-log.txt",
  "index.html",
  "backblue.gif",
  "fade.gif",
]);
const assetHosts = [];
for (const e of readdirSync(mirror)) {
  if (e === mainHost) continue;
  if (SKIP_TOP.has(e)) {
    console.log(`skip top-level ${e}`);
    continue;
  }
  assetHosts.push(e);
  renameSync(join(mirror, e), join(site, e));
}
for (const e of readdirSync(mainDir)) renameSync(join(mainDir, e), join(site, e));

function* textFiles(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* textFiles(p);
    else if (/\.(html|css|js|xml)$/i.test(e.name)) yield p;
  }
}

const TRACK = /^(utm_[a-z]+|fbclid|gclid|msclkid|replytocom|share|mc_cid|mc_eid)$/i;
function stripTracking(url) {
  const qi = url.indexOf("?");
  if (qi < 0) return url;
  const hi = url.indexOf("#", qi);
  const q = url.slice(qi + 1, hi < 0 ? undefined : hi);
  const kept = q.split("&").filter((kv) => kv && !TRACK.test(kv.split("=")[0]));
  return (
    url.slice(0, qi) + (kept.length ? "?" + kept.join("&") : "") + (hi < 0 ? "" : url.slice(hi))
  );
}

let files = 0,
  refs = 0,
  tracked = 0,
  roots = 0,
  skippedBinary = 0;
for (const f of textFiles(site)) {
  const raw = readFileSync(f);
  if (raw.subarray(0, 8000).includes(0)) {
    skippedBinary++;
    continue;
  } // binary stored as .html/.css: never rewrite
  let s = raw.toString("utf8");
  const before = s;
  for (const h of assetHosts) {
    const re = new RegExp("\\.\\./(?=" + h.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "/)", "g");
    s = s.replace(re, () => {
      refs++;
      return "";
    });
  }
  s = s.replace(/(["'(])([^"'()\s]*\?[^"'()\s]*)\1/g, (m, q, u) => {
    // Only touch URL-like strings: bare "?" and JS ternaries (e.g. e>0?x:y)
    // contain no /, = or & and must never lose their "?".
    if (!/[/=&]/.test(u)) return m;
    const nu = stripTracking(u);
    if (nu !== u) tracked++;
    return q + nu + q;
  });
  s = s.replace(/href="\/#(.*?)"/g, (m, frag) => {
    roots++;
    return `href="index.html#${frag}"`;
  });
  s = s.replace(/href="\/"/g, () => {
    roots++;
    return `href="index.html"`;
  });
  if (s !== before) {
    writeFileSync(f, s);
    files++;
  }
}

const stateDir = join(process.cwd(), "clone-report", basename(site));
mkdirSync(stateDir, { recursive: true });
const statePath = join(stateDir, "site-fetch.manifest.json");
let state = {};
try {
  state = JSON.parse(readFileSync(statePath, "utf8"));
} catch {
  /* first writer wins */
}
writeFileSync(
  statePath,
  JSON.stringify({ ...state, main_host: mainHost, asset_hosts: assetHosts }, null, 2) + "\n"
);
console.log(`wrote ${statePath}`);
console.log(
  `flatten done: ${files} files rewritten, ${refs} cross-host ref fixes, ${tracked} tracking URLs cleaned, ${roots} root-href rewrites, ${skippedBinary} binary skipped`
);
console.log(`asset hosts: ${assetHosts.join(", ")}`);
