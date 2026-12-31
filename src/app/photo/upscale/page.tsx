import type { Metadata } from "next";
import Upscale from "../../../components/tools/Upscale";
import ToolGuides from "../../../components/tools/ToolGuides";
import ToolJsonLd from "../../../components/tools/ToolJsonLd";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  title: "Upscale an Image — Enlarge a Photo 2x or 4x",
  description:
    "Enlarge a photo 2x or 4x with Lanczos3 resampling and unsharp masking — sharper than a plain resize. Free, no sign-up, no watermark, nothing uploaded.",
  alternates: { canonical: "/photo/upscale/" },
  // Relative on purpose: metadataBase in the root layout resolves it. An
  // absolute URL here would be used as-is and silently ignore the base, so
  // the origin would have to be corrected in every one of these files.
  openGraph: {
    type: "website",
    url: "/photo/upscale/",
    title: "Upscale an Image — Free, Private, No AI Hype",
    description:
      "Enlarge a photo 2x or 4x with the best classical resampling there is. Runs on your device; the photo is never uploaded.",
  },
  robots: { index: true, follow: true },
};

export default function UpscalePage() {
  return (
    <>
      <ToolJsonLd path="/photo/upscale/" />
      <Upscale />
      <ToolGuides path="/photo/upscale/" />
    </>
  );
}
