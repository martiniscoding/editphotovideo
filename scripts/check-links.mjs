#!/usr/bin/env node
/**
 * Internal-link integrity check for the static export in ./out.
 *
 * Why this exists, and why it is not a crawler:
 *
 * A reachability crawl asks "can a robot get to every page by some path".
 * That invariant is too weak to protect what we care about. The blog is
 * linked from the nav, the footer, the homepage AND from ToolGuides on the
 * tool pages, so deleting any one of those leaves the graph connected and a
 * crawl still reports everything green — while the site quietly loses the
 * single highest-equity internal link it has. Redundancy that saves the
 * graph is the same redundancy that hides the regression.
 *
 * So this asserts NAMED EDGES: specific links that must exist on specific
 * pages, each one a thing someone decided was worth having. It also keeps
 * the cheap global checks (no dangling link, every sitemap URL reachable),
 * because those are still worth having — they are just not sufficient.
 *
 * Run: node scripts/check-links.mjs      (after `npm run build`)
 * Exits 1 and names every failure. No browser, no dependency.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "out");

if (!fs.existsSync(OUT)) {
  console.error("check-links: ./out does not exist — run `npm run build` first.");
  process.exit(1);
}

/** Resolve a site-absolute URL to the file a static host would serve. */
function fileFor(url) {
  const clean = url.split("#")[0].split("?")[0];
  if (!clean.startsWith("/")) return null;
  const direct = path.join(OUT, clean);
  // A path with an extension is served as that file (e.g. /vendor/x/LICENSE).
  if (fs.existsSync(direct) && fs.statSync(direct).isFile()) return direct;
  const indexed = path.join(OUT, clean, "index.html");
  return fs.existsSync(indexed) ? indexed : null;
}

/** A page's HTML with <script> bodies removed, so RSC payloads can't fake a link. */
function visibleHtml(url) {
  const f = fileFor(url);
  if (!f || !f.endsWith(".html")) return null;
  return fs.readFileSync(f, "utf8").replace(/<script[^>]*>[\s\S]*?<\/script>/g, "");
}

function hrefsOn(url) {
  const h = visibleHtml(url);
  if (h === null) return null;
  return new Set([...h.matchAll(/href="(\/[^"]*)"/g)].map((m) => m[1]));
}

const failures = [];
const checks = [];
function assert(label, ok, detail = "") {
  checks.push(label);
  if (!ok) failures.push(`${label}${detail ? ` — ${detail}` : ""}`);
}

// ---------------------------------------------------------------------------
// NAMED EDGES. Each entry is a link someone decided was worth having, on a
// page where it carries weight. Losing any one of these is a real regression
// even while every page stays reachable by another route.
// ---------------------------------------------------------------------------
const NAMED_EDGES = [
  // The homepage link is the highest-equity internal link on the site.
  { from: "/", to: "/blog/", why: "homepage must link to the blog index" },
  { from: "/photo/", to: "/blog/", why: "photo hub must link to the blog (footer)" },
  { from: "/video/", to: "/blog/", why: "video hub must link to the blog (footer)" },
  // Reverse direction: the blog must send equity back to the tools.
  { from: "/blog/", to: "/", why: "blog must link back to the homepage" },
];

for (const { from, to, why } of NAMED_EDGES) {
  const hrefs = hrefsOn(from);
  if (hrefs === null) {
    assert(`edge ${from} -> ${to}`, false, `${from} is not a built page`);
    continue;
  }
  assert(`edge ${from} -> ${to}`, hrefs.has(to), why);
}

// The homepage must link to actual articles, not merely to the index. This is
// the edge that a reachability crawl cannot see the loss of.
const MIN_HOMEPAGE_ARTICLES = 3;
{
  const hrefs = hrefsOn("/") ?? new Set();
  const articles = [...hrefs].filter(
    (h) => /^\/blog\/[^/]+\/$/.test(h) && !/^\/blog\/(page|tag|category|archive)\//.test(h),
  );
  assert(
    `homepage links to >= ${MIN_HOMEPAGE_ARTICLES} articles`,
    articles.length >= MIN_HOMEPAGE_ARTICLES,
    `found ${articles.length}: ${articles.join(", ") || "none"}`,
  );
}

// Every article must link to at least one tool page — the articles exist to
// send readers to the tools, so an article that links to none is dead weight.
{
  const slugs = fs
    .readdirSync(path.join(OUT, "blog"), { withFileTypes: true })
    // Only directories that actually hold a rendered page. public/blog/ is
    // copied into out/blog/, so asset folders (covers, author avatars) sit
    // alongside the articles and would otherwise be mistaken for them.
    .filter((d) => d.isDirectory() && !["page", "tag", "category", "archive"].includes(d.name))
    .filter((d) => fs.existsSync(path.join(OUT, "blog", d.name, "index.html")))
    .map((d) => `/blog/${d.name}/`);
  assert("at least one article is built", slugs.length > 0, `found ${slugs.length}`);
  for (const s of slugs) {
    const hrefs = hrefsOn(s) ?? new Set();
    const tools = [...hrefs].filter((h) => /^\/(photo|video)\/[a-z-]*\/$/.test(h));
    assert(`${s} links to a tool page`, tools.length > 0, "links to no /photo/ or /video/ tool");
  }
}

// ---------------------------------------------------------------------------
// STRUCTURED DATA ON THE TOOL PAGES.
//
// Same reasoning as the named edges: the per-tool WebApplication node and the
// breadcrumb are added by one component, so the way they go missing is not a
// bad node — it is a new tool page shipped without the component on it. That
// is invisible in review and invisible in the browser, and it is only visible
// here, where every built tool page is enumerated rather than sampled.
//
// It also closes the loop the hub ItemList opens: a tool page that exists but
// is not in its hub's list is a page nothing declares as part of the product.
// ---------------------------------------------------------------------------
{
  /** The ld+json payloads on a page, parsed. Unparseable is a failure. */
  const jsonLdOn = (url) => {
    const f = fileFor(url);
    if (!f || !f.endsWith(".html")) return null;
    const html = fs.readFileSync(f, "utf8");
    const out = [];
    for (const m of html.matchAll(
      /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g,
    )) {
      try {
        out.push(JSON.parse(m[1]));
      } catch {
        return "unparseable";
      }
    }
    return out;
  };
  const typesOn = (url) => {
    const blobs = jsonLdOn(url);
    if (blobs === null || blobs === "unparseable") return blobs;
    return blobs.flatMap((b) => (b["@graph"] ?? [b]).map((n) => n["@type"]));
  };
  const nodesOn = (url) => {
    const blobs = jsonLdOn(url);
    if (blobs === null || blobs === "unparseable") return [];
    return blobs.flatMap((b) => b["@graph"] ?? [b]);
  };

  const hubs = { "/photo/": [], "/video/": [] };
  for (const hub of Object.keys(hubs)) {
    const dir = path.join(OUT, hub);
    if (!fs.existsSync(dir)) continue;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const url = `${hub}${e.name}/`;
      const f = fileFor(url);
      if (!f) continue;
      // The unlisted workbench is noindex on purpose and is not a product
      // page; it is excluded here the same way it is excluded from sitemap.ts.
      if (/<meta name="robots" content="[^"]*noindex/.test(fs.readFileSync(f, "utf8"))) continue;
      hubs[hub].push(url);
    }
  }

  for (const [hub, tools] of Object.entries(hubs)) {
    assert(`${hub} has tool pages under it`, tools.length > 0, `found ${tools.length}`);

    for (const url of tools) {
      const types = typesOn(url);
      assert(`${url} structured data parses`, types !== "unparseable");
      if (types === "unparseable" || types === null) continue;
      // By @id, not by @type: the root layout's own @graph puts a
      // WebApplication on every page in the site, so a type check here would
      // pass on a tool page carrying no node of its own at all.
      const app = nodesOn(url).find((n) => n["@id"]?.endsWith(`${url}#app`));
      assert(
        `${url} declares its own WebApplication`,
        Boolean(app),
        "missing <ToolJsonLd path=... /> on the page",
      );
      assert(
        `${url} declares a BreadcrumbList`,
        types.includes("BreadcrumbList"),
        "missing <ToolJsonLd path=... /> on the page",
      );
      assert(
        `${url} prices its app at zero`,
        app?.isAccessibleForFree === true && app?.offers?.price === "0",
        "a free tool that does not say so in the graph reads as an unpriced one",
      );
    }

    const list = nodesOn(hub).find((n) => n["@type"] === "ItemList");
    assert(`${hub} publishes an ItemList`, Boolean(list));
    if (!list) continue;
    const listed = new Set((list.itemListElement ?? []).map((i) => new URL(i.url).pathname));
    const absent = tools.filter((t) => !listed.has(t));
    assert(
      `${hub} ItemList covers every tool under it`,
      absent.length === 0,
      `not listed: ${absent.join(", ")}`,
    );
  }
}

// ---------------------------------------------------------------------------
// GLOBAL CHECKS. Necessary, not sufficient.
// ---------------------------------------------------------------------------

// No dangling internal link anywhere in the build.
{
  const dangling = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".html")) {
        const rel = "/" + path.relative(OUT, p).replace(/index\.html$/, "");
        const html = fs.readFileSync(p, "utf8").replace(/<script[^>]*>[\s\S]*?<\/script>/g, "");
        for (const m of html.matchAll(/href="(\/[^"]*)"/g)) {
          const h = m[1].split("#")[0].split("?")[0];
          if (h.startsWith("/_next") || /\.(css|js|woff2?|png|svg|jpg|webp|xml|json|webmanifest|txt)$/.test(h)) continue;
          if (!fileFor(h)) dangling.push(`${rel} -> ${h}`);
        }
      }
    }
  };
  walk(OUT);
  assert("no dangling internal links", dangling.length === 0, [...new Set(dangling)].join("; "));
}

// Every sitemap URL must resolve to a real file. A sitemap entry that 404s is
// the worst single outcome here.
{
  const xml = fs.readFileSync(path.join(OUT, "sitemap.xml"), "utf8");
  const locs = [...xml.matchAll(/<loc>https:\/\/[^/]+([^<]*)<\/loc>/g)].map((m) => m[1]);
  const missing = locs.filter((u) => !fileFor(u));
  assert(`all ${locs.length} sitemap URLs resolve`, missing.length === 0, missing.join(", "));
}

// ---------------------------------------------------------------------------
if (failures.length) {
  console.error(`check-links: ${failures.length} of ${checks.length} checks FAILED\n`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  console.error("");
  process.exit(1);
}
console.log(`check-links: ${checks.length} checks passed — named edges intact, no dangling links, sitemap resolves.`);
