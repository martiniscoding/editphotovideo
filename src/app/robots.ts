import type { MetadataRoute } from "next";
import { SITE } from "../lib/site";

// Required by `output: "export"` so Next emits this as a static file.
export const dynamic = "force-static";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        // The admin dashboard is a local-only authoring tool and the build
        // deletes out/admin before deploy. This is belt and braces: if a stray
        // copy is ever served, it still should not be crawled.
        disallow: ["/admin", "/admin/"],
      },
    ],
    // Feeds are not sitemaps and do not belong in this list — Google reads a
    // feed as a supplementary sitemap only when it is submitted as one, and
    // listing it here would have it parsed as XML sitemap and rejected. They
    // are advertised with <link rel="alternate"> instead.
    sitemap: `${SITE}/sitemap.xml`,
    host: SITE,
  };
}
