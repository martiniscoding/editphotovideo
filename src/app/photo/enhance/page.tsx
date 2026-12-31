import type { Metadata } from "next";
import Enhance from "../../../components/tools/Enhance";
import ToolGuides from "../../../components/tools/ToolGuides";
import ToolJsonLd from "../../../components/tools/ToolJsonLd";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  title: "Auto Enhance a Photo Online — See Exactly What Changed",
  description:
    "Fix a flat, dark or colour-cast photo automatically, then read what moved and by how much. Drag to compare, tweak any slider, download. Nothing uploaded.",
  alternates: { canonical: "/photo/enhance/" },
  // Relative on purpose: metadataBase in the root layout resolves it. An
  // absolute URL here would be used as-is and silently ignore the base, so
  // the origin would have to be corrected in every one of these files.
  openGraph: {
    type: "website",
    url: "/photo/enhance/",
    title: "Auto Enhance a Photo — Free, and It Tells You What It Did",
    description:
      "Automatic exposure, white balance and levels, explained slider by slider and still yours to change. Runs on your device; the photo is never uploaded.",
  },
  robots: { index: true, follow: true },
};

export default function EnhancePage() {
  return (
    <>
      <ToolJsonLd path="/photo/enhance/" />
      <Enhance />
      <ToolGuides path="/photo/enhance/" />
    </>
  );
}
