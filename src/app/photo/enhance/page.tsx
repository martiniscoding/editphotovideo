import type { Metadata } from "next";
import Enhance from "../../../components/tools/Enhance";
import ToolGuides from "../../../components/tools/ToolGuides";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  title: "Auto Enhance a Photo Online — See Exactly What Changed",
  description:
    "Fix a flat, dark or colour-cast photo automatically, then read what moved and by how much. Drag to compare, tweak any slider, download. Nothing uploaded.",
  alternates: { canonical: "/photo/enhance/" },
  openGraph: {
    type: "website",
    url: "https://editphotovideo.com/photo/enhance/",
    title: "Auto Enhance a Photo — Free, and It Tells You What It Did",
    description:
      "Automatic exposure, white balance and levels, explained slider by slider and still yours to change. Runs on your device; the photo is never uploaded.",
  },
  robots: { index: true, follow: true },
};

export default function EnhancePage() {
  return (
    <>
      <Enhance />
      <ToolGuides path="/photo/enhance/" />
    </>
  );
}
