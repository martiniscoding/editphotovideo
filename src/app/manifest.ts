import type { MetadataRoute } from "next";

// Required by `output: "export"` so Next emits this as a static file.
export const dynamic = "force-static";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "EPV — Free Photo and Video Editor",
    short_name: "EPV",
    description:
      "Edit photos and video free in your browser. No sign-up, no watermark, no upload.",
    start_url: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#0a0a0a",
    categories: ["photo", "video", "productivity", "utilities"],
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }],
  };
}
