import type { Metadata as NextMetadata } from "next";
import MetadataTool from "../../../components/tools/Metadata";
import ToolGuides from "../../../components/tools/ToolGuides";

export const metadata: NextMetadata = {
  // The root layout appends " | EPV" via its title template.
  title: "View and Remove Photo Metadata — Exif and GPS Viewer",
  description:
    "See what your photo is carrying — camera, date, and the GPS coordinates of where it was taken — then remove it. Works in your browser; the file is never uploaded.",
  alternates: { canonical: "/photo/metadata/" },
  // Relative on purpose: metadataBase in the root layout resolves it. An
  // absolute URL here would be used as-is and silently ignore the base, so
  // the origin would have to be corrected in every one of these files.
  openGraph: {
    type: "website",
    url: "/photo/metadata/",
    title: "Remove Exif and GPS Data From Photos — Free, Nothing Uploaded",
    description:
      "Read every Exif tag in a photo, see the location it records on a map, and strip the metadata without re-compressing the image.",
  },
  robots: { index: true, follow: true },
};

export default function PhotoMetadataPage() {
  return (
    <>
      <MetadataTool />
      <ToolGuides path="/photo/metadata/" />
    </>
  );
}
