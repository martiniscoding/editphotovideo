import type { Metadata } from "next";
import Palette from "../../../components/tools/Palette";
import ToolGuides from "../../../components/tools/ToolGuides";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  title: "Colour Picker From Image — Get the Hex Code and Palette",
  description:
    "Point at any pixel to read its HEX, RGB, HSL and CMYK code, and pull the photo's dominant palette out as CSS variables, JSON or a PNG strip. Free, no sign-up, nothing uploaded.",
  alternates: { canonical: "/photo/palette/" },
  openGraph: {
    type: "website",
    url: "https://editphotovideo.com/photo/palette/",
    title: "Colour Picker From Image — Hex Codes and Palettes",
    description:
      "Read the exact colour of any pixel and extract a photo's palette in your browser. Nothing is uploaded.",
  },
  robots: { index: true, follow: true },
};

export default function PalettePage() {
  return (
    <>
      <Palette />
      <ToolGuides path="/photo/palette/" />
    </>
  );
}
