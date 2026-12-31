import type { Metadata } from "next";
import Watermark from "../../../components/tools/Watermark";
import ToolGuides from "../../../components/tools/ToolGuides";
import ToolJsonLd from "../../../components/tools/ToolJsonLd";

const description =
  "Add a text or logo watermark to one photo or a whole batch — tiled or in a corner — and download a ZIP. Free, no sign-up, nothing uploaded.";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  title: "Add a Watermark to Photos — Batch, Tiled, Text or Logo",
  description,
  alternates: { canonical: "/photo/watermark/" },
  // Relative on purpose: metadataBase in the root layout resolves it. An
  // absolute URL here would be used as-is and silently ignore the base, so
  // the origin would have to be corrected in every one of these files.
  openGraph: {
    type: "website",
    url: "/photo/watermark/",
    title: "Watermark Photos in Batch — Free, No Upload",
    description:
      "Stamp your name or logo on a hundred photos at once, tiled across the frame or tucked in a corner. Runs on your device; the photos are never uploaded.",
  },
  robots: { index: true, follow: true },
};

export default function WatermarkPage() {
  return (
    <>
      <ToolJsonLd path="/photo/watermark/" />
      <Watermark />
      <ToolGuides path="/photo/watermark/" />
    </>
  );
}
