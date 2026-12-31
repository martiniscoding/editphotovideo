import type { Metadata } from "next";
import Resize from "../../../components/tools/Resize";
import ToolGuides from "../../../components/tools/ToolGuides";
import ToolJsonLd from "../../../components/tools/ToolJsonLd";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  title: "Resize an Image — Exact Pixels or a Percentage",
  description:
    "Resize an image to exact pixels, a percentage, or a longest side. See the output size before you download. Free, no sign-up, and nothing is uploaded.",
  alternates: { canonical: "/photo/resize/" },
  // Relative on purpose: metadataBase in the root layout resolves it. An
  // absolute URL here would be used as-is and silently ignore the base, so
  // the origin would have to be corrected in every one of these files.
  openGraph: {
    type: "website",
    url: "/photo/resize/",
    title: "Resize an Image Online — Free, No Upload",
    description:
      "Width and height, a percentage, or a longest side — with the real file size shown before you download. Runs on your device.",
  },
  robots: { index: true, follow: true },
};

export default function ResizePage() {
  return (
    <>
      <ToolJsonLd path="/photo/resize/" />
      <Resize />
      <ToolGuides path="/photo/resize/" />
    </>
  );
}
