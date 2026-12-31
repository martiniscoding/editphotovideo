import type { Metadata } from "next";
import Rotate from "../../../components/tools/Rotate";
import ToolGuides from "../../../components/tools/ToolGuides";
import ToolJsonLd from "../../../components/tools/ToolJsonLd";

export const metadata: Metadata = {
  title: "Rotate an Image — Turn 90°, Mirror or Straighten",
  description:
    "Rotate a photo 90 degrees, mirror it, or straighten a crooked horizon. Quarter turns keep every pixel exactly. Free, no sign-up, nothing is uploaded.",
  alternates: { canonical: "/photo/rotate/" },
  // Relative on purpose: metadataBase in the root layout resolves it. An
  // absolute URL here would be used as-is and silently ignore the base, so
  // the origin would have to be corrected in every one of these files.
  openGraph: {
    type: "website",
    url: "/photo/rotate/",
    title: "Rotate an Image Online — Free, No Upload",
    description:
      "Turn a photo 90° at a time, mirror it, or nudge a crooked horizon level. Runs on your device; the photo is never uploaded.",
  },
  robots: { index: true, follow: true },
};

export default function RotatePage() {
  return (
    <>
      <ToolJsonLd path="/photo/rotate/" />
      <Rotate />
      <ToolGuides path="/photo/rotate/" />
    </>
  );
}
