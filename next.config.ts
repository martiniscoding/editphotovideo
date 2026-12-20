import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Fully static site: `next build` emits plain HTML/CSS/JS into ./out
  // so it can be hosted free on Cloudflare Pages with no Node server.
  output: "export",
  images: { unoptimized: true },
  // Emit /photo/index.html instead of /photo.html so static hosts serve
  // clean URLs without redirect hops (good for crawl budget + Core Web Vitals).
  trailingSlash: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
