import type { Metadata } from "next";
import ToPdf from "../../../components/tools/ToPdf";
import ToolGuides from "../../../components/tools/ToolGuides";
import ToolJsonLd from "../../../components/tools/ToolJsonLd";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  title: "Photos to PDF — Combine Images Into One PDF",
  description:
    "Turn photos and scans into one PDF in your browser. Set the page order, page size, margin and a size limit. Free, no sign-up, no watermark, nothing uploaded.",
  alternates: { canonical: "/photo/pdf/" },
  // Relative on purpose: metadataBase in the root layout resolves it. An
  // absolute URL here would be used as-is and silently ignore the base, so
  // the origin would have to be corrected in every one of these files.
  openGraph: {
    type: "website",
    url: "/photo/pdf/",
    title: "Photos to PDF — Free, No Sign-Up, No Watermark",
    description:
      "Combine images into a single PDF, in order, at the page size you need. Nothing is uploaded.",
  },
  robots: { index: true, follow: true },
};

export default function PhotoToPdfPage() {
  return (
    <>
      <ToolJsonLd path="/photo/pdf/" />
      <ToPdf />
      <ToolGuides path="/photo/pdf/" />
    </>
  );
}
