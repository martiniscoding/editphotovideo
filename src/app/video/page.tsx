import type { Metadata } from "next";
import VideoHub from "../../components/VideoHub";
import { ToolHubJsonLd } from "../../components/tools/ToolJsonLd";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  title: "Free Video Editing Tools — Crop, Trim, Export",
  description:
    "Pick a video tool and start straight away: trim, compress, convert, make a GIF, pull the audio out, go vertical, or open the full editor.",
  alternates: { canonical: "/video/" },
  openGraph: {
    type: "website",
    url: "/video/",
    title: "Free Video Editing Tools — No Sign-Up, No Watermark",
    description:
      "Crop, trim, join, caption and export video in your browser. Nothing is uploaded.",
  },
  robots: { index: true, follow: true },
};

export default function VideoPage() {
  return (
    <>
      <ToolHubJsonLd kind="video" />
      <VideoHub />
    </>
  );
}
