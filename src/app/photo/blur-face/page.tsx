import type { Metadata } from "next";
import Redact from "../../../components/tools/Redact";
import ToolGuides from "../../../components/tools/ToolGuides";
import ToolJsonLd from "../../../components/tools/ToolJsonLd";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  title: "Blur a Face in a Photo — Free, Nothing Uploaded",
  description:
    "Blur, pixelate or black out a face, number plate or address in a photo. It runs on your device: the photo is never uploaded. Free, no sign-up.",
  alternates: { canonical: "/photo/blur-face/" },
  // Relative on purpose: metadataBase in the root layout resolves it. An
  // absolute URL here would be used as-is and silently ignore the base, so
  // the origin would have to be corrected in every one of these files.
  openGraph: {
    type: "website",
    url: "/photo/blur-face/",
    title: "Blur a Face in a Photo — Free, and Nothing Is Uploaded",
    description:
      "Hide a face, a number plate, an address or a bank card. The pixels are destroyed in the saved file, metadata included, and nothing leaves your device.",
  },
  robots: { index: true, follow: true },
};

export default function BlurFacePage() {
  return (
    <>
      <ToolJsonLd path="/photo/blur-face/" />
      <Redact />
      <ToolGuides path="/photo/blur-face/" />
    </>
  );
}
