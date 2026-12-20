import type { MetadataRoute } from "next";

// Required by `output: "export"` so Next emits this as a static file.
export const dynamic = "force-static";

const SITE = "https://editphotovideo.com";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        // The video editor is still a placeholder.
        disallow: ["/video/"],
      },
    ],
    sitemap: `${SITE}/sitemap.xml`,
    host: SITE,
  };
}
