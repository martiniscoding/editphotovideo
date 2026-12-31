import type { Metadata } from "next";
import PhotoEditor from "../../../components/editor/PhotoEditor";
import ToolJsonLd from "../../../components/tools/ToolJsonLd";

export const metadata: Metadata = {
  title: "Photo Editor — Crop, Retouch, Export, No Watermark",
  description:
    "Crop a photo to any shape, hide text with a colour-matched brush, adjust colour and export at full resolution. Free, no watermark, nothing uploaded.",
  alternates: { canonical: "/photo/edit/" },
  // Relative on purpose: metadataBase in the root layout resolves it. An
  // absolute URL here would be used as-is and silently ignore the base, so
  // the origin would have to be corrected in every one of these files.
  openGraph: {
    type: "website",
    url: "/photo/edit/",
    title: "Free Photo Editor — No Sign-Up, No Watermark",
    description:
      "Crop, retouch and export photos in your browser. Nothing is uploaded and nothing is watermarked.",
  },
  robots: { index: true, follow: true },
};

export default function PhotoEditPage() {
  return (
    <>
      <ToolJsonLd path="/photo/edit/" />
      <PhotoEditor />
    </>
  );
}
