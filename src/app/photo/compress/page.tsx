import type { Metadata } from "next";
import Compress from "../../../components/tools/Compress";
import ToolGuides from "../../../components/tools/ToolGuides";
import ToolJsonLd from "../../../components/tools/ToolJsonLd";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  title: "Compress a Photo to 20 KB, 100 KB or Any Size",
  description:
    "Compress a photo to an exact file size — 20 KB, 50 KB, 100 KB, 1 MB — for an upload form that will not take it. Free, and nothing is uploaded.",
  alternates: { canonical: "/photo/compress/" },
  // Relative on purpose: metadataBase in the root layout resolves it. An
  // absolute URL here would be used as-is and silently ignore the base, so
  // the origin would have to be corrected in every one of these files.
  openGraph: {
    type: "website",
    url: "/photo/compress/",
    title: "Compress a Photo to a Target File Size — Free, No Upload",
    description:
      "Name the size the form will accept and get a file at or under it. Runs on your device; the photo is never uploaded.",
  },
  robots: { index: true, follow: true },
};

export default function CompressPage() {
  return (
    <>
      <ToolJsonLd path="/photo/compress/" />
      <Compress />
      <ToolGuides path="/photo/compress/" />
    </>
  );
}
