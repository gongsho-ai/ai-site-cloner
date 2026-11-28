#!/usr/bin/env node
// optimize-audit.mjs — recommend dead-weight removals from a static site mirror.
// Usage: node optimize-audit.mjs <site-dir>
// Read-only: prints SAFE (mechanical) and REVIEW (needs judgment) candidates.
// Exit 0 always — findings are recommendations, not failures.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import * as cheerio from "cheerio";

const siteDir = process.argv[2];
if (!siteDir) {
  console.error("usage: node optimize-audit.mjs <site-dir>");
  process.exit(2);
}
const root = resolve(siteDir);
const rel = (p) =>
  p
    .split(sep)
    .join("/")
    .replace(root.split(sep).join("/") + "/", "");
const absOf = (r) => join(root, ...r.split("/"));
const inAssets = (r) => r === "assets" || r.startsWith("assets/");

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile()) out.push(p);
  }
  return out.sort();
}
const textOf = (abs) => {
  const raw = readFileSync(abs);
  if (raw.subarray(0, 8000).includes(0)) return null;
  return raw.toString("utf8");
};

// Visible-text emoji test, as code-point ranges (a match only suppresses the
// dead-emoji-loader finding, so borderline glyphs stay in the set).
const EMOJI_RANGES = [
  [0x00a9, 0x00ae],
  [0x200d, 0x200d],
  [0x203c, 0x203c],
  [0x2049, 0x2049],
  [0x2122, 0x2122],
  [0x2139, 0x2139],
  [0x2190, 0x21ff],
  [0x2300, 0x23ff],
  [0x231a, 0x231b],
  [0x2328, 0x2328],
  [0x23cf, 0x23cf],
  [0x23e9, 0x23f3],
  [0x25b6, 0x25b6],
  [0x2600, 0x27bf],
  [0x2934, 0x2935],
  [0x2b00, 0x2bff],
  [0x2b05, 0x2b07],
  [0x3030, 0x3030],
  [0x303d, 0x303d],
  [0x3297, 0x3297],
  [0x3299, 0x3299],
  [0xfe0f, 0xfe0f],
  [0x1f300, 0x1faff],
];
const hasEmojiChar = (s) => {
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (EMOJI_RANGES.some(([lo, hi]) => cp >= lo && cp <= hi)) return true;
  }
  return false;
};

const SEARCH_UI_SEL = "form[role='search'], .wp-block-search, input[type='search']";
const RTL_RE = /dir\s*=\s*["']rtl["']/i;

const files = walk(root);
const htmlFiles = files.filter((f) => f.endsWith(".html"));
const pages = htmlFiles.map(rel).filter((r) => !inAssets(r));

// Site-wide: is the search-token sampler's output consumed anywhere?
// (The sampler sets --jp-search-* vars; consumption looks like var(--jp-search…).
let jpSearchConsumed = false;
for (const f of files) {
  if (!/\.(html|css|js)$/.test(f)) continue;
  const t = textOf(f);
  if (t !== null && t.includes("var(--jp-search")) jpSearchConsumed = true;
}

// ---- per-page context ------------------------------------------------------
function pageContext(page, text) {
  const $ = cheerio.load(text, { decodeEntities: false });
  const markupClasses = new Set();
  const markupIds = new Set();
  $("*").each((_, el) => {
    if (el.tagName === "script" || el.tagName === "style") return;
    const cls = el.attribs && el.attribs.class;
    if (cls) for (const c of cls.split(/\s+/)) if (c) markupClasses.add(c);
    const id = el.attribs && el.attribs.id;
    if (id) markupIds.add(id);
  });
  const scriptWords = new Set();
  $("script").each((_, el) => {
    const inner = $(el).html() || "";
    for (const m of inner.matchAll(/[A-Za-z0-9_-]+/g)) scriptWords.add(m[0]);
  });
  const $t = cheerio.load(text, { decodeEntities: false });
  $t("script, style, noscript").remove();
  const visibleText = $t.text();
  return {
    page,
    $,
    text,
    markupClasses,
    markupIds,
    scriptWords,
    hasEmojiChar: hasEmojiChar(visibleText),
    hasSearchUI: $(SEARCH_UI_SEL).length > 0,
    ltrOnly: !RTL_RE.test(text),
  };
}
const outerLen = ($, el) => ($.html(el) || "").length;

// ---- inline-CSS helpers ----------------------------------------------------
// Class/id refs in a style block (comments stripped so sourceURL lines and
// hex colors never count as refs).
function cssRefs(css) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const refs = new Set();
  for (const m of clean.matchAll(/\.(-?[_a-zA-Z][_a-zA-Z0-9-]*)/g)) refs.add(m[1]);
  for (const m of clean.matchAll(/#(-?[_a-zA-Z][_a-zA-Z0-9-]*)/g)) {
    if (/^[0-9a-fA-F]{3,4}$|^[0-9a-fA-F]{6}$|^[0-9a-fA-F]{8}$/.test(m[1])) continue;
    refs.add(m[1]);
  }
  return { clean, refs };
}
// True when some selector is anchored to nothing (bare element, :root, [attr]
// alone, * …) — such a block can never be proven dead, so it stays silent.
function hasBareSelector(clean) {
  for (const m of clean.matchAll(/([^{}]+)\{/g)) {
    for (const part of m[1].split(",")) {
      const p = part.trim();
      if (!p || p.startsWith("@")) continue;
      if (!/[.#]/.test(p)) return true;
    }
  }
  return false;
}

// ---- pattern registry -------------------------------------------------------
// Each rule returns per-page findings: { sig, group, reason, action, bytes }.
// Generic rules key off evidence (required markup absent), never names alone.
const RULES = [
  {
    cls: "dead-search-sampler",
    cms: "wordpress",
    check(ctx) {
      const { $ } = ctx;
      const els = $("script#jetpack-search-theme-token-sampler");
      if (!els.length) return [];
      if (ctx.hasSearchUI) return []; // live search on the page: keep it
      const bytes = els.toArray().reduce((n, el) => n + outerLen($, el), 0);
      if (jpSearchConsumed) {
        return [
          {
            sig: "script#jetpack-search-theme-token-sampler",
            group: "REVIEW",
            reason: "no search UI on page but --jp-search-* vars are consumed somewhere",
            action: "confirm the consumer is dead too, then delete the script",
            bytes,
          },
        ];
      }
      return [
        {
          sig: "script#jetpack-search-theme-token-sampler",
          group: "SAFE",
          reason: "no search UI on page and --jp-search-* vars never consumed",
          action: "delete the script block",
          bytes,
        },
      ];
    },
  },
  {
    cls: "dead-rtl-loader",
    cms: "wordpress",
    check(ctx) {
      const { $ } = ctx;
      const els = $("script[src*='rlt-proxy'], script#rlt-proxy-js-after");
      if (!els.length) return [];
      if (!ctx.ltrOnly) return []; // real RTL content: keep it
      const bytes = els.toArray().reduce((n, el) => n + outerLen($, el), 0);
      return [
        {
          sig: "rlt-proxy loader + settings",
          group: "SAFE",
          reason: "RTL proxy script on an LTR-only page (no dir=rtl anywhere)",
          action: "remove the loader together with its -js-after settings block",
          bytes,
        },
      ];
    },
  },
  {
    cls: "dead-emoji-loader",
    cms: "wordpress",
    check(ctx) {
      const { $ } = ctx;
      const els = $(
        "script#wp-emoji-settings, script[src*='wp-emoji-release'], script[src*='concatemoji']"
      );
      if (!els.length) return [];
      if (ctx.hasEmojiChar) return []; // real emoji in visible text: keep it
      const bytes = els.toArray().reduce((n, el) => n + outerLen($, el), 0);
      return [
        {
          sig: "wp-emoji loader + settings",
          group: "SAFE",
          reason: "emoji loader with zero emoji chars in visible text (markup excluded)",
          action:
            "remove the loader together with its settings block " +
            "(companion styles are reported under dead-css)",
          bytes,
        },
      ];
    },
  },
  {
    cls: "dead-onload-shim",
    cms: "generic",
    check(ctx) {
      const { $ } = ctx;
      const out = [];
      const defRe = /function\s+addLoadEvent\s*\(\s*func\s*\)/;
      const cdataRe = /<!\[CDATA\[|\]\]>/;
      const defCount = (ctx.text.match(/function\s+addLoadEvent\s*\(/g) || []).length;
      const callCount = (ctx.text.match(/addLoadEvent\s*\(/g) || []).length;
      const hasCallers = callCount > defCount;
      $("script:not([src])").each((_, el) => {
        const inner = $(el).html() || "";
        if (cdataRe.test(inner)) return; // covered by legacy-cdata-wrapper
        if (!defRe.test(inner)) return;
        if (hasCallers) {
          out.push({
            sig: "legacy addLoadEvent onload shim",
            group: "REVIEW",
            reason:
              "legacy window.onload chainer is called somewhere on the page — confirm callers are dead too",
            action: "remove callers first, then delete this script block",
            bytes: outerLen($, el),
          });
        } else {
          out.push({
            sig: "legacy addLoadEvent onload shim",
            group: "SAFE",
            reason:
              "defines legacy window.onload chainer but never called on page " +
              "(old WP.com head block, CDATA-wrapped upstream)",
            action: "delete the whole script block",
            bytes: outerLen($, el),
          });
        }
      });
      return out;
    },
  },
  {
    cls: "legacy-cdata-wrapper",
    cms: "generic",
    check(ctx) {
      const { $ } = ctx;
      const out = [];
      const shimDefRe = /function\s+addLoadEvent\s*\(\s*func\s*\)/;
      const defCount = (ctx.text.match(/function\s+addLoadEvent\s*\(/g) || []).length;
      const callCount = (ctx.text.match(/addLoadEvent\s*\(/g) || []).length;
      $("script:not([src])").each((_, el) => {
        const inner = $(el).html() || "";
        if (!/<!\[CDATA\[|\]\]>/.test(inner)) return;
        const deadShim = shimDefRe.test(inner) && callCount <= defCount;
        out.push(
          deadShim
            ? {
                sig: "legacy CDATA-wrapped onload shim",
                group: "SAFE",
                reason:
                  "CDATA-wrapped legacy window.onload chainer never called on page — " +
                  "delete the whole block",
                action: "delete the whole script block",
                bytes: outerLen($, el),
              }
            : {
                sig: "legacy CDATA-wrapped script",
                group: "REVIEW",
                reason: "inline script wrapped in legacy CDATA markers (old XHTML comment hack)",
                action:
                  "strip-comments pass removes the markers; delete the whole block " +
                  "only if its code is dead",
                bytes: outerLen($, el),
              }
        );
      });
      return out;
    },
  },
  {
    cls: "remote-login",
    cms: "wordpress",
    check(ctx) {
      const { $ } = ctx;
      const els = $("script#wpcom_remote_login_js, script[src*='remote-login']");
      if (!els.length) return [];
      const bytes = els.toArray().reduce((n, el) => n + outerLen($, el), 0);
      return [
        {
          sig: "wpcom remote-login block",
          group: "REVIEW",
          reason: "remote-login flow needs a live WordPress.com backend; inert in a static mirror",
          action: "delete the block by hand",
          bytes,
        },
      ];
    },
  },
  {
    cls: "actionbar",
    cms: "wordpress",
    check(ctx) {
      const { $ } = ctx;
      const els = $(
        "script#wpcom-actionbar-placeholder-js-extra, script[src*='actionbar'], #actionbar"
      );
      if (!els.length) return [];
      const bytes = els.toArray().reduce((n, el) => n + outerLen($, el), 0);
      return [
        {
          sig: "actionbar extras + chrome",
          group: "REVIEW",
          reason:
            "actionbar config + #actionbar body chrome (hidden until WP login). " +
            "Tradeoff: removing drops reader/login links for logged-in WordPress.com " +
            "users; zero effect for anonymous visitors",
          action: "remove extras + markup together by hand if accepted; never auto-strip",
          bytes,
        },
      ];
    },
  },
  {
    cls: "junk-meta",
    cms: "generic",
    check(ctx) {
      const { $ } = ctx;
      const out = [];
      const push = (els, sig, reason, action) => {
        if (!els.length) return;
        out.push({
          sig,
          group: "SAFE",
          reason,
          action,
          bytes: els.toArray().reduce((n, el) => n + outerLen($, el), 0),
        });
      };
      push(
        $("meta[name='twitter:text:title']"),
        "meta twitter:text:title",
        "nonstandard junk key (never part of X Cards)",
        "delete the tag"
      );
      const emptyAlts = $("meta[property='og:image:alt'], meta[name='twitter:image:alt']").filter(
        (_, el) => !($(el).attr("content") || "").trim()
      );
      push(
        emptyAlts,
        "meta empty og:image:alt / twitter:image:alt",
        "empty content helps nobody",
        "delete the tag (or fill it with real alt text by hand)"
      );
      const boilerplate = $("meta[name='twitter:description']").filter(
        (_, el) => ($(el).attr("content") || "").trim() === "Visit the post for more."
      );
      push(
        boilerplate,
        "meta boilerplate twitter:description",
        "CMS boilerplate ('Visit the post for more.') instead of a real description",
        "delete the tag (falls back to og:description) or write real copy"
      );
      return out;
    },
  },
  {
    cls: "dead-css",
    cms: "generic",
    check(ctx) {
      const { $ } = ctx;
      const out = [];
      $("style").each((_, el) => {
        const id = ($(el).attr("id") || "").trim();
        if (!id.endsWith("-inline-css")) return;
        const { clean, refs } = cssRefs($(el).html() || "");
        if (!refs.size) return; // :root vars / bare-element only: can't prove dead
        const live = [...refs].some((r) => ctx.markupClasses.has(r) || ctx.markupIds.has(r));
        if (live) return;
        if (hasBareSelector(clean)) return; // bare-element selector: stay silent
        const inScript = [...refs].filter((r) => ctx.scriptWords.has(r)).sort();
        const bytes = outerLen($, el);
        if (inScript.length) {
          out.push({
            sig: `style#${id}`,
            group: "REVIEW",
            reason:
              `none of ${refs.size} classes/ids in markup, but ` +
              `${inScript.join(", ")} named in script text — possible dynamic use`,
            action: "confirm no dynamic use (e.g. carousel), then delete the block",
            bytes,
          });
        } else {
          out.push({
            sig: `style#${id}`,
            group: "SAFE",
            reason:
              `zero inbound: none of ${refs.size} classes/ids in markup or scripts, ` +
              "all selectors class/id-anchored",
            action: "delete the style block",
            bytes,
          });
        }
      });
      return out;
    },
  },
];

// Generic dead runtimes: a name pattern selects the candidate, but the finding
// fires only on evidence — the runtime's required markup hooks are absent.
const RUNTIMES = [
  {
    re: /comment-likes?|post-likes|likes-widget|like-runtime/i,
    label: "like runtime",
    hooksSel:
      ".comment-like-link, .comment-likes-widget, .likes-widget, .sd-like, [data-like-count]",
    hooksText: ".comment-like-link / .likes-widget / [data-like-count]",
  },
  {
    re: /jp-search|instant-?search|search-(runtime|bundle|app)\.js/i,
    label: "search runtime",
    hooksSel: SEARCH_UI_SEL,
    hooksText: "search form / .wp-block-search / input[type=search]",
  },
  {
    re: /comments-(runtime|bundle)|comment-app\.js/i,
    label: "comment runtime",
    hooksSel: "#respond, form.comment-form, .commentlist .comment",
    hooksText: "#respond / form.comment-form / rendered comments",
  },
  {
    re: /cart-(runtime|bundle|drawer)|minicart|side-cart/i,
    label: "cart runtime",
    hooksSel: ".cart-drawer, .minicart, [data-cart], form.cart, .widget_shopping_cart",
    hooksText: ".cart-drawer / .minicart / [data-cart]",
  },
];
RULES.push({
  cls: "dead-runtime",
  cms: "generic",
  check(ctx) {
    const { $ } = ctx;
    const out = [];
    const seen = new Set();
    $("script[src], script[id]").each((_, el) => {
      const src = $(el).attr("src") || "";
      const id = $(el).attr("id") || "";
      const base = (src.split("/").pop() || "").split("?")[0];
      for (const rt of RUNTIMES) {
        if (!rt.re.test(src) && !rt.re.test(id)) continue;
        if ($(rt.hooksSel).length > 0) continue; // required markup present: live
        const sig = `${rt.label} (${base || "#" + id})`;
        if (seen.has(sig)) continue;
        seen.add(sig);
        out.push({
          sig,
          group: "REVIEW",
          reason: `runtime included but required markup (${rt.hooksText}) absent on page`,
          action:
            "drop the include together with its settings block, then delete the asset if orphaned",
          bytes: outerLen($, el),
        });
      }
    });
    return out;
  },
});

// Orphaned settings: an inline *-js-before / *-js-extra / *-js-after config
// block whose main script (same id minus the suffix, or a matching src) is
// absent from the page. Removing settings without the loader throws (and an
// orphaned block is dead weight), so this is REVIEW, never auto-strip.
RULES.push({
  cls: "orphan-settings",
  cms: "generic",
  check(ctx) {
    const { $ } = ctx;
    const out = [];
    $("script[id]").each((_, el) => {
      const id = $(el).attr("id") || "";
      const m = id.match(/^(.*)-js-(before|extra|after)$/);
      if (!m) return;
      const base = m[1];
      if ($(`script#${base}-js`).length || $(`script[src*="${base}"]`).length) return;
      out.push({
        sig: `orphaned settings block (#${id})`,
        group: "REVIEW",
        reason: `settings block with no matching main script (#${base}-js or src containing "${base}") on the page`,
        action: "remove the block together with its sourceURL companion line",
        bytes: outerLen($, el),
      });
    });
    return out;
  },
});

// Squarespace entries: provisional — REVIEW-only until verified against a real
// Squarespace export. They fire only on evidence (bundle/marker present with
// no matching markup hooks), never on names alone.
RULES.push({
  cls: "sqsp-bundle",
  cms: "squarespace",
  provisional: true,
  check(ctx) {
    const { $ } = ctx;
    const hooks = "[data-collection-id], [data-sqsp-id], .sqs-layout, .sqs-block, #siteWrapper";
    if ($(hooks).length > 0) return [];
    const out = [];
    $("script[src]").each((_, el) => {
      const src = $(el).attr("src") || "";
      if (!/yui(?:-min)?\.js|yahoo-dom-event|sqs-.*bundle|site-bundle/i.test(src)) return;
      const base = (src.split("/").pop() || "").split("?")[0];
      out.push({
        sig: `YUI/sqs bundle (${base}) [provisional]`,
        group: "REVIEW",
        reason: "Squarespace bundle with no sqs markup hooks on page (provisional rule)",
        action: "verify against a real Squarespace export before trusting this finding",
        bytes: outerLen($, el),
      });
    });
    let ctxBytes = 0;
    $("script:not([src])").each((_, el) => {
      const inner = $(el).html() || "";
      if (/templateVersion|Static\.SQUARESPACE_CONTEXT/.test(inner)) ctxBytes += outerLen($, el);
    });
    if (ctxBytes) {
      out.push({
        sig: "templateVersion / SQUARESPACE_CONTEXT marker [provisional]",
        group: "REVIEW",
        reason: "template context marker with no matching collection markup (provisional rule)",
        action: "verify against a real Squarespace export before trusting this finding",
        bytes: ctxBytes,
      });
    }
    return out;
  },
});

// Mergeable runs: consecutive inline <style> siblings (whitespace text between
// is fine; anything else breaks the run). Merging is order-preserving, so it
// only fires when nothing can change the cascade: no media attributes, no
// @import/@charset, ids unreferenced by scripts.
function styleRuns($) {
  const runs = [];
  let run = [];
  let prev = null;
  const flush = () => {
    if (run.length >= 2) runs.push(run);
    run = [];
  };
  const onlyWhitespaceBetween = (a, b) => {
    let n = a.next;
    while (n && n !== b) {
      if (n.type !== "text" || !/^\s*$/.test(n.data || "")) return false;
      n = n.next;
    }
    return n === b;
  };
  for (const el of $("style").toArray()) {
    if (prev && el.parent === prev.parent && onlyWhitespaceBetween(prev, el)) run.push(el);
    else {
      flush();
      run = [el];
    }
    prev = el;
  }
  flush();
  return runs;
}
RULES.push({
  cls: "mergeable-css",
  cms: "generic",
  check(ctx) {
    const { $ } = ctx;
    const out = [];
    for (const run of styleRuns($)) {
      const ids = run.map((el) => $(el).attr("id") || "");
      const css = run.map((el) => $(el).html() || "");
      const blockers = [];
      if (run.some((el) => $(el).attr("media"))) blockers.push("media attribute present");
      if (run.some((el) => Object.keys(el.attribs || {}).some((a) => a !== "id"))) {
        blockers.push("non-id attributes present");
      }
      if (css.some((c) => /@import|@charset/i.test(c))) blockers.push("@import/@charset present");
      const noId = ids.filter((id) => !id);
      if (noId.length) blockers.push(`${noId.length} block(s) without id`);
      const refd = ids.filter((id) => id && ctx.scriptWords.has(id));
      if (refd.length) blockers.push(`id(s) referenced by scripts: ${refd.join(", ")}`);
      const bytes = run.reduce((n, el) => n + outerLen($, el), 0);
      const sig = `mergeable run: ${run.length} blocks (${ids.filter(Boolean).join(", ") || "untagged"})`;
      if (blockers.length) {
        out.push({
          sig: `${sig} [blocked]`,
          group: "REVIEW",
          reason: `run of ${run.length} adjacent styles not safely mergeable: ${blockers.join("; ")}`,
          action: "merge by hand if the blockers are resolved",
          bytes,
        });
      } else {
        out.push({
          sig,
          group: "REVIEW",
          reason:
            `run of ${run.length} adjacent inline styles, order-preserving merge is ` +
            "cascade-safe (no media, no @import/@charset, ids unreferenced)",
          action:
            "concatenate CSS in document order into one <style>, drop ids and " +
            "sourceURL comments",
          bytes,
        });
      }
    }
    return out;
  },
});

// Dynamic injectors: inline scripts that create link/script/img elements at
// runtime. Static checkers (and naive greps) never see these requests, so a
// removed feature can keep 404ing forever. Fires only on evidence: at least
// one injected site-relative URL that does not resolve to a mirrored file.
// Absolute third-party URLs are skipped (existence cannot be verified).
RULES.push({
  cls: "dynamic-injector",
  cms: "generic",
  check(ctx) {
    const { $, page } = ctx;
    const out = [];
    const seen = new Set();
    $("script:not([src])").each((_, el) => {
      // WP JSON-escapes slashes in inline scripts (\/); normalize for detection
      const inner = ($(el).html() || "").replace(/\\\//g, "/");
      if (
        !/createElement\s*\(\s*["'](link|script|img)\b/i.test(inner) &&
        !/\bnew\s+Image\s*\(/i.test(inner)
      )
        return;
      const missing = [];
      for (const m of inner.matchAll(/["']((?:\/|\.{1,2}\/)[^"'\s?:#]+)/g)) {
        const rawU = m[1].split("?")[0].split("#")[0];
        if (!rawU || seen.has(rawU)) continue;
        seen.add(rawU);
        const tgt = rawU.startsWith("/") ? absOf(rawU.slice(1)) : join(dirname(absOf(page)), rawU);
        if (!existsSync(tgt)) missing.push(rawU);
      }
      if (!missing.length) return;
      out.push({
        sig: `dynamic asset injector (${missing.slice(0, 3).join(", ")}${missing.length > 3 ? ", …" : ""})`,
        group: "REVIEW",
        reason: `inline script injects link/script/img element(s) at runtime whose target(s) are absent from the mirror (${missing.length} missing) — invisible to static link checkers`,
        action: "remove the block if the feature it serves is gone",
        bytes: outerLen($, el),
      });
    });
    return out;
  },
});

// ---- run + aggregate across pages -------------------------------------------
const agg = new Map(); // cls \0 group \0 sig -> { cls, group, sig, reason, action, pages:Set, bytes }
for (const p of pages) {
  const t = textOf(absOf(p));
  if (t === null) continue;
  const ctx = pageContext(p, t);
  for (const rule of RULES) {
    for (const f of rule.check(ctx)) {
      const key = `${rule.cls}\0${f.group}\0${f.sig}`;
      if (!agg.has(key)) {
        agg.set(key, { ...f, cls: rule.cls, pages: new Set(), bytes: 0 });
      }
      const a = agg.get(key);
      a.pages.add(p);
      a.bytes += f.bytes;
    }
  }
}

const kb = (n) => (n / 1024).toFixed(1);
const line = (a) =>
  `  ${a.cls}  ${a.sig} — ${a.reason} — on ${a.pages.size} page${a.pages.size === 1 ? "" : "s"} ` +
  `(~${kb(a.bytes)} KB) — ${a.action}`;

const byClsSig = (x, y) => (x.cls + x.sig).localeCompare(y.cls + y.sig);
const safe = [...agg.values()].filter((a) => a.group === "SAFE").sort(byClsSig);
const review = [...agg.values()].filter((a) => a.group === "REVIEW").sort(byClsSig);
const safeKb = kb(safe.reduce((n, a) => n + a.bytes, 0));

console.log(`OPTIMIZE-AUDIT ${root} — ${pages.length} pages`);
console.log(
  `SAFE (${safe.length} — mechanical, verify then apply by hand, ~${safeKb} KB reclaimable):`
);
for (const a of safe) console.log(line(a));
console.log(`REVIEW (${review.length} — needs judgment, edit pages by hand):`);
for (const a of review) console.log(line(a));
if (!safe.length && !review.length) console.log("clean: nothing to recommend.");
