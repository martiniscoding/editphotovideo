import type { Metadata } from "next";
import MakeVertical from "../../../components/videotools/MakeVertical";
import ToolGuides from "../../../components/tools/ToolGuides";
import ToolJsonLd from "../../../components/tools/ToolJsonLd";

export const metadata: Metadata = {
  title: "Make a Video Vertical — 9:16 for Reels and TikTok",
  description:
    "Turn a widescreen video into 9:16 for Reels, TikTok and Shorts, 4:5 for the feed or 1:1. Fill the frame, or keep it all on a blurred bed.",
  alternates: { canonical: "/video/vertical/" },
  openGraph: {
    type: "website",
    url: "/video/vertical/",
    title: "Make a Video Vertical — Free 9:16 Converter, No Watermark",
    description:
      "16:9 to 9:16 with a blurred background or a crop you choose, previewed before you export. Runs on your device.",
  },
  robots: { index: true, follow: true },
};

export default function VideoVerticalPage() {
  return (
    <>
      <ToolJsonLd path="/video/vertical/" />
      <MakeVertical />
      <ToolGuides path="/video/vertical/" />
    </>
  );
}
