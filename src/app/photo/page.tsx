import type { Metadata } from "next";
import ToolHub from "../../components/ToolHub";
import { ToolHubJsonLd } from "../../components/tools/ToolJsonLd";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  title: "Free Photo Editing Tools — Crop, Resize, Blur",
  description:
    "Pick a photo tool and start straight away: crop, resize, convert, compress, add text, blur a face or cut out a background. Nothing is uploaded.",
  alternates: { canonical: "/photo/" },
  // Relative on purpose: metadataBase in the root layout resolves it. An
  // absolute URL here would be used as-is and silently ignore the base, so
  // the origin would have to be corrected in every one of these files.
  openGraph: {
    type: "website",
    url: "/photo/",
    title: "Free Photo Editing Tools — No Sign-Up, No Watermark",
    description:
      "Crop, resize, blur, add text and export photos in your browser. Nothing is uploaded.",
  },
  robots: { index: true, follow: true },
};

export default function PhotoPage() {
  return (
    <>
      <ToolHubJsonLd kind="photo" />
      <ToolHub />
    </>
  );
}
