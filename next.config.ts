import type { NextConfig } from "next";
import createMDX from "@next/mdx";

/* `next dev` sets NODE_ENV=development, `next build` sets production. The
   explicit opt-in exists so the dashboard can be built deliberately if anyone
   ever needs to debug its production bundle. */
const includeAdmin =
  process.env.NODE_ENV !== "production" || process.env.EPV_BUILD_ADMIN === "1";

const nextConfig: NextConfig = {
  // Fully static site: `next build` emits plain HTML/CSS/JS into ./out
  // so it can be hosted free on Cloudflare Pages with no Node server.
  output: "export",
  images: { unoptimized: true },
  // Emit /photo/index.html instead of /photo.html so static hosts serve
  // clean URLs without redirect hops (good for crawl budget + Core Web Vitals).
  trailingSlash: true,
  /* Lets the MDX loader claim .mdx; the articles live in src/content and are
     pulled in by /blog/[slug], so no .mdx file is itself a route.

     The ".admin.tsx" suffix is the mechanism that keeps the authoring
     dashboard out of production. src/app/admin/page.admin.tsx is only a route
     when that suffix is in this list, so in a production build the route does
     not exist, nothing imports the Dashboard component, and no admin chunk is
     ever emitted. That is strictly better than building the payload and then
     trying to hunt it down afterwards: Turbopack names chunks by content hash
     at the chunks/ root, so there is no stable path to delete.

     scripts/strip-admin.mjs still runs after the build and greps out/ for a
     dashboard marker, as a verification step rather than a cleanup step. */
  pageExtensions: [
    "ts",
    "tsx",
    "js",
    "jsx",
    "md",
    "mdx",
    ...(includeAdmin ? ["admin.tsx"] : []),
  ],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

// Turbopack cannot receive JavaScript functions across the Rust boundary, so
// every remark/rehype plugin is named by string with serializable options —
// see guides/mdx.md, "Using Plugins with Turbopack".
const withMDX = createMDX({
  options: {
    remarkPlugins: [
      // The YAML block is the article's frontmatter. src/lib/content.ts reads
      // it with gray-matter; here it only needs to be parsed out of the body
      // instead of rendering as a thematic break.
      ["remark-frontmatter", ["yaml"]],
      "remark-gfm",
    ],
    rehypePlugins: [
      "rehype-slug",
      ["rehype-autolink-headings", { behavior: "wrap" }],
    ],
  },
});

export default withMDX(nextConfig);
