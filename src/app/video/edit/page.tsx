import type { Metadata } from "next";
import VideoEditor from "../../../components/video/VideoEditor";
import ToolJsonLd from "../../../components/tools/ToolJsonLd";

export const metadata: Metadata = {
  title: "Video Editor — Crop, Trim and Export With No Watermark",
  description:
    "A full video editor in your browser: trim and join clips on a timeline, crop, grade colour, add titles and subtitles, export MP4. No watermark.",
  alternates: { canonical: "/video/edit/" },
  openGraph: {
    type: "website",
    url: "/video/edit/",
    title: "Free Video Editor — No Sign-Up, No Watermark",
    description:
      "Crop, trim, grade and export video in your browser. Nothing is uploaded and nothing is watermarked.",
  },
  robots: { index: true, follow: true },
};

export default function VideoEditPage() {
  return (
    <>
      <ToolJsonLd path="/video/edit/" />
      <VideoEditor />
    </>
  );
}
