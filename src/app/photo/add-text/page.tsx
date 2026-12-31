import type { Metadata } from "next";
import AddText from "../../../components/tools/AddText";
import ToolGuides from "../../../components/tools/ToolGuides";
import ToolJsonLd from "../../../components/tools/ToolJsonLd";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  title: "Add Text to a Photo — Free Online Text on Image",
  description:
    "Add text to a photo online free. Pick a font, colour, outline and shadow, drag the words where you want them, download. No sign-up, nothing uploaded.",
  alternates: { canonical: "/photo/add-text/" },
  // Relative on purpose: metadataBase in the root layout resolves it. An
  // absolute URL here would be used as-is and silently ignore the base, so
  // the origin would have to be corrected in every one of these files.
  openGraph: {
    type: "website",
    url: "/photo/add-text/",
    title: "Add Text to a Photo — Free, No Upload",
    description:
      "Type a caption, quote or meme line onto your picture and download it. Runs on your device; the photo is never uploaded.",
  },
  robots: { index: true, follow: true },
};

export default function AddTextPage() {
  return (
    <>
      <ToolJsonLd path="/photo/add-text/" />
      <AddText />
      <ToolGuides path="/photo/add-text/" />
    </>
  );
}
