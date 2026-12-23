import type { Metadata } from "next";
import Convert from "../../../components/tools/Convert";
import ToolGuides from "../../../components/tools/ToolGuides";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  title: "Convert an Image — PNG, JPG, WebP, AVIF, BMP, ICO",
  description:
    "Convert photos between PNG, JPG, WebP, AVIF, BMP and ICO in your browser. Convert a whole batch at once and download them as a ZIP. Free, no sign-up, no watermark, nothing uploaded.",
  alternates: { canonical: "/photo/convert/" },
  // Relative on purpose: metadataBase in the root layout resolves it. An
  // absolute URL here would be used as-is and silently ignore the base, so
  // the origin would have to be corrected in every one of these files.
  openGraph: {
    type: "website",
    url: "/photo/convert/",
    title: "Free Image Converter — PNG, JPG, WebP, AVIF, BMP, ICO",
    description:
      "Change image format in your browser, one file or a batch. Nothing is uploaded and nothing is watermarked.",
  },
  robots: { index: true, follow: true },
};

export default function ConvertPage() {
  return (
    <>
      <Convert />
      <ToolGuides path="/photo/convert/" />
    </>
  );
}
