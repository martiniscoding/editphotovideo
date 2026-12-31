import type { Metadata } from "next";
import ExtractAudio from "../../../components/videotools/ExtractAudio";
import ToolGuides from "../../../components/tools/ToolGuides";
import ToolJsonLd from "../../../components/tools/ToolJsonLd";

export const metadata: Metadata = {
  title: "Extract Audio From a Video — M4A or WAV, Free",
  description:
    "Pull the soundtrack out of a video as an M4A or an uncompressed WAV, or save the video with the sound removed. Free, and nothing is uploaded.",
  alternates: { canonical: "/video/audio/" },
  openGraph: {
    type: "website",
    url: "/video/audio/",
    title: "Get the Audio Out of a Video — Free, No Upload",
    description:
      "Video to M4A or WAV in seconds, or remove the sound from a video. Everything happens on your own device.",
  },
  robots: { index: true, follow: true },
};

export default function VideoAudioPage() {
  return (
    <>
      <ToolJsonLd path="/video/audio/" />
      <ExtractAudio />
      <ToolGuides path="/video/audio/" />
    </>
  );
}
