import type { Metadata } from "next";
import Cutout from "../../../components/tools/Cutout";
import ToolGuides from "../../../components/tools/ToolGuides";
import ToolJsonLd from "../../../components/tools/ToolJsonLd";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  title: "Remove the Background From a Photo — Free, No Upload",
  description:
    "Remove the background from a photo of a person, free and unlimited at full resolution. No account, no watermark, and the photo never leaves your device.",
  alternates: { canonical: "/photo/remove-background/" },
  // Relative on purpose: metadataBase in the root layout resolves it. An
  // absolute URL here would be used as-is and silently ignore the base, so
  // the origin would have to be corrected in every one of these files.
  openGraph: {
    type: "website",
    url: "/photo/remove-background/",
    title: "Remove the Background from a Photo — Free, No Upload",
    description:
      "A portrait matting model that runs in your browser. Transparent PNG at full resolution, unlimited, with a brush to fix the edges by hand.",
  },
  robots: { index: true, follow: true },
};

export default function RemoveBackgroundPage() {
  return (
    <>
      <ToolJsonLd path="/photo/remove-background/" />
      <Cutout />
      <ToolGuides path="/photo/remove-background/" />
    </>
  );
}
