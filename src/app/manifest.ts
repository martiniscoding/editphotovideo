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
    theme_color: "#ffffff",
    categories: ["photo", "video", "productivity", "utilities"],
    /* Raster, not SVG: the mark is drawn artwork rather than geometry, and
       both sizes sit on white because an installed icon with a transparent
       ground is composited on whatever the launcher picks. */
    icons: [
      { src: "/epv-mark-192.png", sizes: "192x192", type: "image/png" },
      { src: "/epv-mark-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
