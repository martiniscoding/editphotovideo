import type { Metadata } from "next";
import Heic from "../../../components/tools/Heic";
import ToolGuides from "../../../components/tools/ToolGuides";
import ToolJsonLd from "../../../components/tools/ToolJsonLd";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  title: "Convert HEIC to JPG — Free, Nothing Uploaded",
  description:
    "Convert HEIC to JPG or PNG in your browser. Drop iPhone photos, get JPGs back. No upload, no sign-up, no watermark and no limit on how many.",
  alternates: { canonical: "/photo/heic-to-jpg/" },
  // Relative on purpose: metadataBase in the root layout resolves it. An
  // absolute URL here would be used as-is and silently ignore the base, so
  // the origin would have to be corrected in every one of these files.
  openGraph: {
    type: "website",
    url: "/photo/heic-to-jpg/",
    title: "Convert HEIC to JPG — Free, No Upload, No Sign-Up",
    description:
      "Turn the HEIC photos an iPhone saves into ordinary JPGs. The conversion runs on your device; the photos are never uploaded.",
  },
  robots: { index: true, follow: true },
};

export default function HeicToJpgPage() {
  return (
    <>
      <ToolJsonLd path="/photo/heic-to-jpg/" />
      <Heic />
      <ToolGuides path="/photo/heic-to-jpg/" />
    </>
  );
}
