import type { Metadata } from "next";
import TrimVideo from "../../../components/videotools/TrimVideo";
import ToolGuides from "../../../components/tools/ToolGuides";
import ToolJsonLd from "../../../components/tools/ToolJsonLd";

export const metadata: Metadata = {
  title: "Trim a Video Online Free — Cut Start, End, Middle",
  description:
    "Cut a video down in your browser: drag two handles or type the times, keep the part you want or lift a piece out of the middle. No length limit.",
  alternates: { canonical: "/video/trim/" },
  openGraph: {
    type: "website",
    url: "/video/trim/",
    title: "Free Video Trimmer — No Sign-Up, No Watermark",
    description:
      "Keep one part of a video, or cut a piece out of the middle and close the gap. Runs on your device.",
  },
  robots: { index: true, follow: true },
};

export default function VideoTrimPage() {
  return (
    <>
      <ToolJsonLd path="/video/trim/" />
      <TrimVideo />
      <ToolGuides path="/video/trim/" />
    </>
  );
}
