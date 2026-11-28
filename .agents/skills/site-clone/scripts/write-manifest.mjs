#!/usr/bin/env node
// write-manifest.mjs — record what the pipeline did to a mirror, for later audit.
// Usage: node write-manifest.mjs <site-dir> [--out <path>]
// Runs every stage's checks read-only, collates inventory + results into one
// Markdown file. Default output: clone-report/<domain>/manifest.md
// (never inside the mirror).
// Exit 0 = manifest written (even with gaps found — they are recorded, not hidden).
import { execFile, execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILLS = path.resolve(HERE, "..", "..");
const siteDir = path.resolve(process.argv.find((a, i) => i > 1 && !a.startsWith("--")) ?? "");
if (!siteDir) {
  console.error("usage: node write-manifest.mjs <site-dir> [--out <path>]");
  process.exit(2);
}
const outIdx = process.argv.indexOf("--out");
const domain = path.basename(siteDir);
const stateDir = path.resolve(process.cwd(), "clone-report", domain);
const outPath =
  outIdx >= 0 && process.argv[outIdx + 1]
    ? path.resolve(process.argv[outIdx + 1])
    : path.join(stateDir, "manifest.md");
await fs.mkdir(path.dirname(outPath), { recursive: true });

function run(nodeScript, args) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [nodeScript, ...args],
      { maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => {
        resolve({
          cmd: `node ${path.basename(nodeScript)} ${args.join(" ")}`.trim(),
          code: err ? (err.code ?? 1) : 0,
          out: (stdout + stderr).trim(),
        });
      }
    );
  });
}

async function walk(dir, out = []) {
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await walk(p, out);
    else out.push(p);
  }
  return out;
}

const files = await walk(siteDir);
const pages = files.filter((f) => f.endsWith("index.html"));
const byTop = new Map();
let bytes = 0;
for (const f of files) {
  const st = await fs.stat(f);
  bytes += st.size;
  const top = path.relative(siteDir, path.dirname(f)).split(path.sep)[0] || "(root)";
  byTop.set(top, (byTop.get(top) ?? 0) + 1);
}

let pipeline = { cms: "unknown (detection not run)", detectedAt: null, evidence: [] };
let pipelineSource = "none found";
for (const candidate of [
  path.join(stateDir, "site-fetch.manifest.json"),
  path.resolve(process.cwd(), `${domain}.clone-report.pipeline.manifest.json`), // legacy
  path.join(siteDir, ".pipeline.json"), // legacy: pre-move mirrors
]) {
  try {
    pipeline = JSON.parse(await fs.readFile(candidate, "utf8"));
    pipelineSource = path.basename(candidate);
    break;
  } catch {
    /* try next */
  }
}

const checks = [
  ["check-links", path.join(SKILLS, "site-cleanup", "scripts", "check-links.mjs"), [siteDir]],
  ["cleanup-audit", path.join(SKILLS, "site-cleanup", "scripts", "audit.mjs"), [siteDir]],
  [
    "optimize-audit",
    path.join(SKILLS, "site-optimize", "scripts", "optimize-audit.mjs"),
    [siteDir],
  ],
  ["seo-audit", path.join(SKILLS, "site-seo", "scripts", "seo-audit.mjs"), [siteDir]],
];
const results = [];
for (const [name, script, args] of checks) {
  try {
    await fs.access(script);
  } catch {
    results.push({ name, code: 2, out: "script not found (skill not installed?)" });
    continue;
  }
  results.push({ name, ...(await run(script, args)) });
}

let git = "unknown (not a git repo or git unavailable)";
try {
  const rev = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
  let dirty = "";
  try {
    execFileSync("git", ["diff", "--quiet"], { stdio: "ignore" });
  } catch {
    dirty = " (dirty worktree)";
  }
  git = `${rev}${dirty}`;
} catch {
  /* keep default */
}

const kb = (n) => (n / 1024).toFixed(1);
const lines = [];
lines.push(`# Manifest — ${domain}`, "");
lines.push(`Generated: ${new Date().toISOString()} (repo commit: ${git})`, "");
lines.push(`Source CMS: \`${pipeline.cms}\` (detected ${pipeline.detectedAt ?? "n/a"})`, "");
if (pipeline.evidence && pipeline.evidence.length) {
  lines.push("Detection evidence:", ...pipeline.evidence.map((e) => `- ${e}`), "");
}
lines.push(`State files (clone-report/${domain}/, git-ignored — never inside the mirror):`, "");
for (const sidecar of [
  "site-fetch.manifest.json",
  "site-cleanup.manifest.json",
  "render-compare.json",
  "coverage.json",
]) {
  try {
    const st = await fs.stat(path.join(stateDir, sidecar));
    lines.push(`- \`${sidecar}\` present (${kb(st.size)} KB)`);
  } catch {
    lines.push(`- \`${sidecar}\` absent`);
  }
}
lines.push(`- pipeline read from \`${pipelineSource}\``, "");
lines.push("## Inventory", "");
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
lines.push(`- Pages: ${pages.length}, files: ${files.length}, total: ${kb(bytes)} KB`);
for (const [top, n] of [...byTop].sort()) lines.push(`- \`${top}/\`: ${plural(n, "file")}`);
lines.push("");
for (const r of results) {
  lines.push(`## ${r.name} (exit ${r.code})`, "", "```", r.out || "(no output)", "```", "");
}
try {
  const rc = JSON.parse(await fs.readFile(path.join(stateDir, "render-compare.json"), "utf8"));
  const bad = rc.pages.filter((p) => p.problems?.length);
  lines.push(
    `## render-compare (${rc.pages.length} pages, ${bad.length} with problems)`,
    "",
    ...rc.pages.map(
      (p) => `- ${p.problems?.length ? "WARN" : "OK"} ${p.route} (${p.localText} chars)`
    ),
    ""
  );
} catch {
  lines.push("## render-compare", "", "not run (no render-compare.json)", "");
}
try {
  const cov = JSON.parse(await fs.readFile(path.join(stateDir, "coverage.json"), "utf8"));
  const unused = cov.files.filter((f) => f.used === 0);
  lines.push(
    `## coverage (${cov.pageCount} pages, ${cov.files.length} local css/js files)`,
    "",
    ...cov.files.map((f) => `- ${f.pct}% ${f.file} (${f.used}/${f.total}B)`),
    unused.length
      ? `- FULLY-UNUSED: ${unused.map((f) => f.file).join(", ")}`
      : "- no fully-unused files",
    ""
  );
} catch {
  lines.push("## coverage", "", "not run (no coverage.json)", "");
}
try {
  const shots = (await fs.readdir(path.join(stateDir, "screenshots"))).filter((f) =>
    f.endsWith(".png")
  );
  lines.push(`Screenshots: ${shots.length} PNGs in \`clone-report/${domain}/screenshots/\``, "");
} catch {
  lines.push("Screenshots: none", "");
}
lines.push(
  "_Serve smoke test (all pages + local refs 200, no 404s) is manual — see the skill verify passes._",
  ""
);
await fs.writeFile(outPath, lines.join("\n"));
console.log(`wrote ${outPath} (${results.filter((r) => r.code !== 0).length} check(s) non-zero)`);
