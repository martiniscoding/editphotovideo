import type { Metadata } from "next";
import Palette from "../../../components/tools/Palette";
import ToolGuides from "../../../components/tools/ToolGuides";
import ToolJsonLd from "../../../components/tools/ToolJsonLd";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  title: "Colour Picker From Image — Hex Codes and Palettes",
  description:
    "Read any pixel's HEX, RGB, HSL and CMYK code, and pull a photo's dominant palette out as CSS variables, JSON or a PNG strip. Nothing is uploaded.",
  alternates: { canonical: "/photo/palette/" },
  // Relative on purpose: metadataBase in the root layout resolves it. An
  // absolute URL here would be used as-is and silently ignore the base, so
  // the origin would have to be corrected in every one of these files.
  openGraph: {
    type: "website",
    url: "/photo/palette/",
    title: "Colour Picker From Image — Hex Codes and Palettes",
    description:
      "Read the exact colour of any pixel and extract a photo's palette in your browser. Nothing is uploaded.",
  },
  robots: { index: true, follow: true },
};

export default function PalettePage() {
  return (
    <>
      <ToolJsonLd path="/photo/palette/" />
      <Palette />
      <ToolGuides path="/photo/palette/" />
    </>
  );
}
