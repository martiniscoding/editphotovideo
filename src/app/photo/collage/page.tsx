import type { Metadata } from "next";
import Collage from "../../../components/tools/Collage";
import ToolGuides from "../../../components/tools/ToolGuides";
import ToolJsonLd from "../../../components/tools/ToolJsonLd";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  title: "Photo Collage Maker — Grid, Mosaic and Strip Layouts",
  description:
    "Make a photo collage free: grid, mosaic, feature or strip layouts, any aspect ratio, your own gaps, rounded corners and transparent PNG. Nothing uploaded.",
  alternates: { canonical: "/photo/collage/" },
  // Relative on purpose: metadataBase in the root layout resolves it. An
  // absolute URL here would be used as-is and silently ignore the base, so
  // the origin would have to be corrected in every one of these files.
  openGraph: {
    type: "website",
    url: "/photo/collage/",
    title: "Free Photo Collage Maker — No Upload, No Watermark",
    description:
      "Arrange several photos on one canvas and download it. Four layouts, any aspect ratio, built in your browser.",
  },
  robots: { index: true, follow: true },
};

export default function CollagePage() {
  return (
    <>
      <ToolJsonLd path="/photo/collage/" />
      <Collage />
      <ToolGuides path="/photo/collage/" />
    </>
  );
}
