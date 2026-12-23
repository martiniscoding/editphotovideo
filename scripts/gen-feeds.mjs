#!/usr/bin/env node
/* Builds /feed.xml, /atom.xml and /feed.json into public/, where `next build`
   copies them verbatim into out/.

   Why a prebuild script and not a route: `output: "export"` rules out anything
   that needs a server, and while a Route Handler marked `force-static` would
   work, it would put three more entries in the app router purely to emit text.
   Writing the files before the build keeps them out of the route graph
   entirely and makes them trivially inspectable on disk.

   This file deliberately re-reads the MDX with gray-matter rather than
   importing src/lib/content.ts: it runs under plain Node, outside the
   TypeScript build, and a second shallow reader is cheaper than a build step
   to compile the first one. Author data is shared through authors.json so
   there is no duplicated list of names. */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import matter from "gray-matter";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BLOG_DIR = path.join(ROOT, "src", "content", "blog");
const PUBLIC_DIR = path.join(ROOT, "public");

// Single source of truth for the origin: src/lib/site.ts. This script is
// plain ESM and cannot import a .ts module, so it reads the constant out
// of the file. Changing the domain stays a one-line edit in site.ts.
const SITE = (() => {
  const src = fs.readFileSync(path.join(ROOT, "src", "lib", "site.ts"), "utf8");
  const m = src.match(/export const SITE = "([^"]+)"/);
  if (!m) throw new Error("gen-feeds: could not read SITE from src/lib/site.ts");
  return m[1];
})();
const TITLE = "EPV — Photo and Video Guides";
const DESCRIPTION =
  "Practical guides to compressing, converting and editing photos and video in the browser. Free, no sign-up, nothing uploaded.";
const LANG = "en";
/** How many items a feed reader gets. Older items stay on /blog/archive/. */
const LIMIT = 20;

const authors = JSON.parse(
  fs.readFileSync(path.join(ROOT, "src", "content", "authors.json"), "utf8"),
);
const authorBySlug = new Map(authors.map((a) => [a.slug, a]));

const MIME_BY_EXT = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
};

/* RSS requires a real type and a real byte length on <enclosure>; both were
   hardcoded ("image/svg+xml", length 0), so both were wrong for any cover
   that was not an SVG and the length was wrong for all of them. Read from the
   file that is actually on disk, and emit nothing when it is missing rather
   than advertising an enclosure that does not resolve. */
function enclosureFor(coverPath) {
  if (!coverPath) return null;
  const ext = path.extname(coverPath).toLowerCase();
  const type = MIME_BY_EXT[ext];
  if (!type) return null;
  const file = path.join(PUBLIC_DIR, coverPath.replace(/^\//, ""));
  let length;
  try {
    length = fs.statSync(file).size;
  } catch {
    return null;
  }
  return { url: `${SITE}${coverPath}`, type, length };
}

function esc(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function iso(value) {
  return new Date(value).toISOString();
}

function rfc822(value) {
  return new Date(value).toUTCString();
}

function readPosts() {
  if (!fs.existsSync(BLOG_DIR)) return [];
  return fs
    .readdirSync(BLOG_DIR)
    .filter((f) => f.endsWith(".mdx"))
    .map((f) => {
      /* gen-feeds runs before next build, so a YAML syntax error surfaces
         here first — and js-yaml throws a stack trace that never names the
         file. src/lib/content.ts has good messages; this path bypasses them
         entirely, so it has to say which file and which line itself. */
      try {
        const { data, content } = matter(
          fs.readFileSync(path.join(BLOG_DIR, f), "utf8"),
        );
        return { fm: data, body: content };
      } catch (err) {
        const where = err?.mark?.line != null ? `:${err.mark.line + 1}` : "";
        const why = err?.reason ?? err?.message ?? String(err);
        throw new Error(
          `Invalid YAML frontmatter in src/content/blog/${f}${where}: ${why}\n` +
            `Quote any frontmatter value containing a colon — YAML reads "a: text: more" as a nested mapping.`,
        );
      }
    })
    .filter((p) => p.fm && p.fm.draft !== true)
    .map((p) => {
      const fm = p.fm;
      const date = fm.date instanceof Date ? fm.date.toISOString() : String(fm.date);
      const updated =
        fm.updated instanceof Date
          ? fm.updated.toISOString()
          : fm.updated
            ? String(fm.updated)
            : date;
      const author = authorBySlug.get(fm.author);
      if (!author) {
        throw new Error(
          `gen-feeds: ${fm.slug} names author "${fm.author}", which is not in authors.json.`,
        );
      }
      return {
        title: String(fm.title),
        slug: String(fm.slug),
        url: `${SITE}/blog/${fm.slug}/`,
        description: String(fm.description),
        date,
        updated,
        author,
        category: String(fm.category),
        tags: Array.isArray(fm.tags) ? fm.tags.map(String) : [],
        image: fm.cover?.path ? `${SITE}${fm.cover.path}` : undefined,
        enclosure: enclosureFor(fm.cover?.path),
      };
    })
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
    .slice(0, LIMIT);
}

/* The feed-level timestamp is the newest revision, not the newest publication
   date: posts are sorted by `date`, so taking posts[0] under-reported
   freshness by a week whenever an older article had been updated more
   recently. Clamped to now, because a post dated in the future (a scheduled
   draft, a typo) otherwise produces a feed claiming to have been built in
   2029, which readers' aggregators will either reject or sort to the top
   forever. */
function feedTimestamp(posts) {
  const now = Date.now();
  const newest = posts.reduce((max, p) => {
    const t = Date.parse(p.updated ?? p.date);
    return Number.isNaN(t) ? max : Math.max(max, t);
  }, 0);
  return new Date(newest === 0 ? now : Math.min(newest, now));
}

function rss(posts) {
  const items = posts
    .map(
      (p) => `    <item>
      <title>${esc(p.title)}</title>
      <link>${esc(p.url)}</link>
      <guid isPermaLink="true">${esc(p.url)}</guid>
      <description>${esc(p.description)}</description>
      <pubDate>${rfc822(p.date)}</pubDate>
      <dc:creator>${esc(p.author.name)}</dc:creator>
      <category>${esc(p.category)}</category>${
        p.enclosure
          ? `\n      <enclosure url="${esc(p.enclosure.url)}" type="${p.enclosure.type}" length="${p.enclosure.length}"/>`
          : ""
      }
    </item>`,
    )
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>${esc(TITLE)}</title>
    <link>${SITE}/blog/</link>
    <description>${esc(DESCRIPTION)}</description>
    <language>${LANG}</language>
    <lastBuildDate>${rfc822(feedTimestamp(posts))}</lastBuildDate>
    <atom:link href="${SITE}/feed.xml" rel="self" type="application/rss+xml"/>
${items}
  </channel>
</rss>
`;
}

function atom(posts) {
  const entries = posts
    .map(
      (p) => `  <entry>
    <title>${esc(p.title)}</title>
    <link href="${esc(p.url)}" rel="alternate" type="text/html"/>
    <id>${esc(p.url)}</id>
    <published>${iso(p.date)}</published>
    <updated>${iso(p.updated)}</updated>
    <author><name>${esc(p.author.name)}</name><uri>${SITE}/authors/${esc(p.author.slug)}/</uri></author>
    <category term="${esc(p.category)}"/>
    <summary type="text">${esc(p.description)}</summary>
  </entry>`,
    )
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="${LANG}">
  <title>${esc(TITLE)}</title>
  <subtitle>${esc(DESCRIPTION)}</subtitle>
  <link href="${SITE}/atom.xml" rel="self" type="application/atom+xml"/>
  <link href="${SITE}/blog/" rel="alternate" type="text/html"/>
  <id>${SITE}/</id>
  <updated>${iso(feedTimestamp(posts))}</updated>
${entries}
</feed>
`;
}

/** JSON Feed 1.1 — https://www.jsonfeed.org/version/1.1/ */
function jsonFeed(posts) {
  return `${JSON.stringify(
    {
      version: "https://jsonfeed.org/version/1.1",
      title: TITLE,
      home_page_url: `${SITE}/blog/`,
      feed_url: `${SITE}/feed.json`,
      description: DESCRIPTION,
      language: LANG,
      items: posts.map((p) => ({
        id: p.url,
        url: p.url,
        title: p.title,
        summary: p.description,
        content_text: p.description,
        image: p.image,
        date_published: iso(p.date),
        date_modified: iso(p.updated),
        authors: [
          { name: p.author.name, url: `${SITE}/authors/${p.author.slug}/` },
        ],
        tags: [p.category, ...p.tags],
      })),
    },
    null,
    2,
  )}\n`;
}

const posts = readPosts();
fs.mkdirSync(PUBLIC_DIR, { recursive: true });
fs.writeFileSync(path.join(PUBLIC_DIR, "feed.xml"), rss(posts));
fs.writeFileSync(path.join(PUBLIC_DIR, "atom.xml"), atom(posts));
fs.writeFileSync(path.join(PUBLIC_DIR, "feed.json"), jsonFeed(posts));

console.log(
  `gen-feeds: wrote feed.xml, atom.xml and feed.json with ${posts.length} item(s).`,
);
