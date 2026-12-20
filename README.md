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
- JSON-LD (`WebSite`, `Organization`, `WebApplication` with a zero-price offer):
  also `src/app/layout.tsx`
- `src/app/sitemap.ts`, `src/app/robots.ts`, `src/app/manifest.ts`
- Social preview image is generated at build time by
  `src/app/opengraph-image.tsx`. It is emitted without a file extension, so
  `public/_headers` declares its content type.

`/photo` and `/video` are `noindex` and excluded from the sitemap until they
hold a real editor.
