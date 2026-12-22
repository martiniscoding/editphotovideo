import type { Metadata } from "next";
import VideoEditor from "../../../components/video/VideoEditor";

export const metadata: Metadata = {
  title: "Video Editor — Crop, Trim and Export With No Watermark",
  description:
    "A full video editor in your browser: crop to any ratio, trim and join clips on a timeline, grade colour, add titles and subtitles, and export MP4 at full resolution or larger. Free, no sign-up, no watermark, and nothing is uploaded.",
  alternates: { canonical: "/video/edit/" },
  openGraph: {
    type: "website",
    url: "https://editphotovideo.com/video/edit/",
    title: "Free Video Editor — No Sign-Up, No Watermark",
    description:
      "Crop, trim, grade and export video in your browser. Nothing is uploaded and nothing is watermarked.",
  },
  robots: { index: true, follow: true },
};

export default function VideoEditPage() {
  return <VideoEditor />;
}
