import type { Metadata } from "next";
import GifMaker from "../../../components/videotools/GifMaker";
import ToolGuides from "../../../components/tools/ToolGuides";
import ToolJsonLd from "../../../components/tools/ToolJsonLd";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  title: "GIF Maker — Turn a Video Into a GIF, Free",
  description:
    "Make a GIF from an MP4, MOV or WebM. Pick the seconds you want, see the finished size before you commit, and download it. Nothing is uploaded.",
  alternates: { canonical: "/video/gif/" },
  // Relative on purpose: metadataBase in the root layout resolves it.
  openGraph: {
    type: "website",
    url: "/video/gif/",
    title: "Video to GIF — Free GIF Maker With No Watermark",
    description:
      "Drop a video, drag two handles, get a looping GIF. The file size is measured before you export. Runs on your device; nothing is uploaded.",
  },
  robots: { index: true, follow: true },
};

export default function VideoGifPage() {
  return (
    <>
      <ToolJsonLd path="/video/gif/" />
      <GifMaker />
      <ToolGuides path="/video/gif/" />
    </>
  );
}
