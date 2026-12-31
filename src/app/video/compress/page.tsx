import type { Metadata } from "next";
import CompressVideo from "../../../components/videotools/CompressVideo";
import ToolGuides from "../../../components/tools/ToolGuides";
import ToolJsonLd from "../../../components/tools/ToolJsonLd";

export const metadata: Metadata = {
  title: "Compress a Video to 10 MB, 25 MB or Any Size",
  description:
    "Make a video small enough to send: 10 MB for Discord, 16 MB for WhatsApp, 25 MB for email. The size is predicted before anything encodes.",
  alternates: { canonical: "/video/compress/" },
  openGraph: {
    type: "website",
    url: "/video/compress/",
    title: "Compress a Video to a Target Size — Free, No Upload",
    description:
      "Name the limit you were given and get a file under it. No bitrate field, no upload wait, no watermark.",
  },
  robots: { index: true, follow: true },
};

export default function VideoCompressPage() {
  return (
    <>
      <ToolJsonLd path="/video/compress/" />
      <CompressVideo />
      <ToolGuides path="/video/compress/" />
    </>
  );
}
