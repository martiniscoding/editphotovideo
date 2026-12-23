import type { Metadata } from "next";
import Rotate from "../../../components/tools/Rotate";
import ToolGuides from "../../../components/tools/ToolGuides";

export const metadata: Metadata = {
  title: "Rotate an Image — Turn 90°, Mirror or Straighten",
  description:
    "Rotate a photo 90 degrees, mirror it, or straighten a crooked horizon. Quarter turns keep every pixel exactly. Free, no sign-up, nothing is uploaded.",
  alternates: { canonical: "/photo/rotate/" },
  openGraph: {
    type: "website",
    url: "https://editphotovideo.com/photo/rotate/",
    title: "Rotate an Image Online — Free, No Upload",
    description:
      "Turn a photo 90° at a time, mirror it, or nudge a crooked horizon level. Runs on your device; the photo is never uploaded.",
  },
  robots: { index: true, follow: true },
};

export default function RotatePage() {
  return (
    <>
      <Rotate />
      <ToolGuides path="/photo/rotate/" />
    </>
  );
}
