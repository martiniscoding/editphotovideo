# EPV — editphotovideo.com

A free photo and video editor that runs entirely in the browser. No backend,
no accounts, no uploads, no watermark.

This repository currently contains the landing page. The editors at `/photo`
and `/video` are placeholders.

## Stack

- **Next.js 16** (App Router) built with `output: "export"` — the build is a
  folder of static files, so hosting costs nothing and there is no server to run.
- **Tailwind CSS v4** with the palette defined in `src/app/globals.css`.
- **TypeScript**, strict.

## Commands

```bash
npm run dev     # local dev server
npm run build   # static export into ./out
npm run lint
```

## Deploying free

Point Cloudflare Pages at this repo:

- Build command: `npm run build`
- Output directory: `out`

`public/_headers` carries the security and caching headers, and has the
`Cross-Origin-Opener-Policy` / `Cross-Origin-Embedder-Policy` pair commented
out — uncomment it when the video editor needs `SharedArrayBuffer` for
multi-threaded `ffmpeg.wasm`.

Cloudflare Pages is the pick over Vercel and GitHub Pages: unlimited bandwidth
on the free plan (the WASM bundles are large), and `_headers` support that
GitHub Pages does not have. Check the current free-tier terms before you commit.

## SEO

- Metadata, Open Graph and Twitter cards: `src/app/layout.tsx`
- Site-wide JSON-LD (`WebSite`, `Organization`, `WebApplication` with a
  zero-price offer): also `src/app/layout.tsx`
- Per-tool JSON-LD: `src/components/tools/ToolJsonLd.tsx`. Every tool page
  gets its own `WebApplication` (zero-price `Offer`, `isAccessibleForFree`)
  and a `BreadcrumbList`; each hub gets an `ItemList` of the tools under it.
  All of it is built from the `TOOLS` catalogue in `src/lib/site.ts` and
  references `#org`, `#website` and `#app` by `@id` rather than restating
  them, so there is one description of the publisher in the graph.
  `scripts/check-links.mjs` fails the build if a built tool page is missing
  either node, or is missing from its hub's list.
- `src/app/sitemap.ts`, `src/app/robots.ts`, `src/app/manifest.ts`
- Social preview image is generated at build time by
  `src/app/opengraph-image.tsx`. It is emitted without a file extension, so
  `public/_headers` declares its content type.

Link to the hubs as `/photo/` and `/video/`, with the trailing slash.
`next.config.ts` sets `trailingSlash: true`, so `/photo` is a 308 — and these
are the links in the nav, the footer, the hero and the CTA band, which makes a
missing slash the most repeated redirect on the site.

Tool-page titles must fit 60 characters *including* the ` | EPV` the root
layout's title template appends, and descriptions belong in the 120-158 band
`src/lib/seo-check.ts` scores articles against.

### Sitemap lastmod

`src/app/sitemap.ts` derives `<lastmod>` rather than stamping `new Date()`.
Articles use their frontmatter `updated ?? date`; hand-built pages use the last
commit that touched their source file (`src/lib/lastmod.ts`, which shells out to
`git log -1 --format=%cI` and falls back to the file's mtime where git is not
available). A sitemap whose lastmod is always "now" tells Google the whole site
changed on every deploy, and Google's answer to that is to stop believing the
field — which costs exactly the recrawl signal it exists to give.

## Content

Articles are MDX in `src/content/blog/`, one file per article, named
`<slug>.mdx`. Authors live in `src/content/authors.json` (typed and wrapped by
`src/content/authors.ts`, and read directly by the feed script).

Frontmatter is validated at build time by `src/lib/content.ts`. Bad data fails
the build with the file, the line and the offending key in the message — there
is no path where a malformed article ships with an empty `<title>`. Required:
`title`, `slug` (must match the filename), `description` (50-200 chars), `date`,
`author`, `category` (from a closed list), `tags`, `cover` (`path`, `alt`,
`width`, `height`), `draft`, `featured`. Optional: `updated`, `faq`, `howTo`,
`relatedTools`.

Quote any frontmatter string containing a colon. YAML reads `a: some text: more`
as a nested mapping, and that fails as a parse error before validation gets a
chance to say anything useful.

Drafts (`draft: true`) are visible in `next dev` and excluded from `next build`.

### Routes

| Route | Source |
| --- | --- |
| `/blog/` | `src/app/blog/page.tsx` |
| `/blog/page/N/` | `src/app/blog/page/[page]/page.tsx` (page 1 canonicalises to `/blog/`) |
| `/blog/<slug>/` | `src/app/blog/[slug]/page.tsx` |
| `/blog/category/<c>/` | `src/app/blog/category/[category]/page.tsx` |
| `/blog/tag/<t>/` | `src/app/blog/tag/[tag]/page.tsx` |
| `/blog/archive/` | `src/app/blog/archive/page.tsx` - every article, flat |
| `/authors/<slug>/` | `src/app/authors/[slug]/page.tsx` |

Internal linking is a graph, not a hand-maintained list: `src/lib/links.ts`
scores related articles from shared tags, category and tool targets, and
`src/lib/site.ts` holds the tool catalogue that articles link into. Adding an
article rewires the graph with no edits elsewhere.

### Feeds

`/feed.xml` (RSS 2.0), `/atom.xml` and `/feed.json` (JSON Feed 1.1) are written
into `public/` by `scripts/gen-feeds.mjs` before `next build` copies them into
`out/`. They are generated, so they are gitignored. A static export has no
server, so a prebuild script is the honest way to produce them. Regenerate on
demand with `npm run feeds`.

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Next dev server only |
| `npm run admin` | Dev server **and** the local authoring API, from one process |
| `npm run feeds` | Regenerate the three feed files into `public/` |
| `npm run build` | `gen-feeds` -> `next build` -> `strip-admin` |
| `npm run lint` | ESLint |

## The admin dashboard

`npm run admin` starts `next dev` and `scripts/admin-server.mjs` together, then
open **http://localhost:3000/admin/**.

The dashboard lists posts, creates and edits them, uploads cover images into
`public/blog/`, and scores the draft live against a built-in SEO checklist
(title and description length, slug quality, h1 uniqueness, heading hierarchy,
word count, keyword placement, internal and external link counts, image alt
coverage, Flesch reading ease).

It is local-only, and three things keep it that way:

1. `scripts/admin-server.mjs` binds **127.0.0.1**, not `0.0.0.0`, so it is not
   reachable from the network. Every path is resolved and checked to be inside
   its allowed directory, and every request must carry an `Origin` belonging to
   the dev server - without that, any site you happen to have open could POST to
   localhost and rewrite your articles.
2. `/admin` is `noindex, nofollow`, and `robots.ts` disallows it.
3. `npm run build` runs `scripts/strip-admin.mjs`, which deletes `out/admin` and
   the route's chunks after the export and **fails the build** if the directory
   survives. Nothing under `/admin` is ever deployed.

Ports are fixed so the Origin allowlist can be exact: dev on 3000, admin API on
4873. Override with `EPV_DEV_PORT` / `EPV_ADMIN_PORT`.

## Writing an article

1. `npm run admin`, open `/admin/`, click **New post**.
2. Fill in the title - the slug follows it until you edit the slug by hand.
3. Write the body in MDX. Start headings at `##`: the `<h1>` is the frontmatter
   title, and a second h1 is flagged by the SEO panel.
4. Link to at least one tool page. An article that never sends the reader to a
   tool has not finished its job.
5. Add `faq` and/or `howTo` where they are genuine - they emit `FAQPage` and
   `HowTo` structured data, and Google drops rich results when the visible page
   and the markup disagree, so both are rendered on the page as well.
6. Leave `draft: true` until it is ready; set `updated` only on a real revision.
7. `npm run build` to confirm it validates.
