import type { Metadata } from "next";
import Resize from "../../../components/tools/Resize";
import ToolGuides from "../../../components/tools/ToolGuides";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  title: "Resize an Image — Exact Pixels, Percentage or Longest Side",
  description:
    "Resize an image to exact pixels, a percentage, or a longest side. See the output size before you download. Free, no sign-up, and nothing is uploaded.",
  alternates: { canonical: "/photo/resize/" },
  openGraph: {
    type: "website",
    url: "https://editphotovideo.com/photo/resize/",
    title: "Resize an Image Online — Free, No Upload",
    description:
      "Width and height, a percentage, or a longest side — with the real file size shown before you download. Runs on your device.",
  },
  robots: { index: true, follow: true },
};

export default function ResizePage() {
  return (
    <>
      <Resize />
      <ToolGuides path="/photo/resize/" />
    </>
  );
}
