import type { Metadata } from "next";
import Crop from "../../../components/tools/Crop";
import ToolGuides from "../../../components/tools/ToolGuides";
import ToolJsonLd from "../../../components/tools/ToolJsonLd";

export const metadata: Metadata = {
  title: "Crop a Photo Online — Free Image Cropper, Any Ratio",
  description:
    "Crop a photo to any ratio or an exact pixel size. Drag the box or use the keyboard, see the dimensions live. Free, no sign-up, and nothing is uploaded.",
  alternates: { canonical: "/photo/crop/" },
  // Relative on purpose: metadataBase in the root layout resolves it. An
  // absolute URL here would be used as-is and silently ignore the base, so
  // the origin would have to be corrected in every one of these files.
  openGraph: {
    type: "website",
    url: "/photo/crop/",
    title: "Crop a Photo Online — Free, No Upload",
    description:
      "Drag a box, lock it to 1:1, 16:9 or anything else, and crop to the pixel. Runs on your device; the photo is never uploaded.",
  },
  robots: { index: true, follow: true },
};

export default function CropPage() {
  return (
    <>
      <ToolJsonLd path="/photo/crop/" />
      <Crop />
      <ToolGuides path="/photo/crop/" />
    </>
  );
}
