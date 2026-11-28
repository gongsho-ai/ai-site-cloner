// verify-links.mjs — fail on broken local links in a static mirror.
// Usage: node verify-links.mjs <site-dir>
// Uses the established cheerio HTML parser; exits 1 listing broken targets.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import * as cheerio from "cheerio";

const root = resolve(process.argv[2] ?? "site");

function* htmlFiles(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* htmlFiles(p);
    else if (e.name.endsWith(".html")) yield p;
  }
}

const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#|data:)/i;
const broken = [];

function decode(ref) {
  try {
    return decodeURIComponent(ref);
  } catch {
    return ref;
  }
}

for (const file of htmlFiles(root)) {
  const raw = readFileSync(file);
  if (raw.subarray(0, 8000).includes(0)) continue; // binary stored as .html
  const $ = cheerio.load(raw.toString("utf8"));
  const refs = [];
  $("[href]").each((_, el) => refs.push(el.attribs.href));
  $("[src]").each((_, el) => refs.push(el.attribs.src));
  $("[srcset]").each((_, el) => {
    for (const c of el.attribs.srcset.split(",")) refs.push(c.trim().split(/\s+/)[0]);
  });
  for (const attr of ["poster", "action", "data-src", "data-large-file", "data-orig-file"]) {
    $(`[${attr}]`).each((_, el) => refs.push(el.attribs[attr]));
  }
  for (const ref of refs) {
    if (!ref || ref.includes("${")) continue; // JS template placeholder, never requested literally
    if (EXTERNAL.test(ref)) continue;
    const clean = decode(ref.split("#")[0].split("?")[0]);
    if (!clean) continue;
    const abs = clean.startsWith("/") ? join(root, clean) : join(dirname(file), clean);
    const target = abs.endsWith(sep) ? join(abs, "index.html") : abs;
    if (!existsSync(target) && !existsSync(target + ".html")) broken.push(`${file} -> ${ref}`);
  }
}

if (broken.length) {
  console.error(`Broken local links: ${broken.length}`);
  for (const b of broken) console.error(`  ${b}`);
  process.exit(1);
}
console.log("OK: all local links resolve.");
