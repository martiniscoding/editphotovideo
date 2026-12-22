import type { Metadata } from "next";
import VideoHub from "../../components/VideoHub";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  title: "Free Video Editing Tools — Crop, Trim, Export",
  description:
    "Pick a video tool and start straight away: crop, trim, join clips, add text and subtitles, fix colour, improve quality and export MP4. Free, no sign-up, no watermark, nothing uploaded.",
  alternates: { canonical: "/video/" },
  openGraph: {
    type: "website",
    url: "https://editphotovideo.com/video/",
    title: "Free Video Editing Tools — No Sign-Up, No Watermark",
    description:
      "Crop, trim, join, caption and export video in your browser. Nothing is uploaded.",
  },
  robots: { index: true, follow: true },
};

export default function VideoPage() {
  return <VideoHub />;
}
