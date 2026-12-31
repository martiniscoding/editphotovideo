import type { Metadata } from "next";
import ConvertVideo from "../../../components/videotools/ConvertVideo";
import ToolGuides from "../../../components/tools/ToolGuides";
import ToolJsonLd from "../../../components/tools/ToolJsonLd";

export const metadata: Metadata = {
  title: "Convert Video to MP4 — MOV, WebM and MKV, Free",
  description:
    "Convert MOV, WebM, MKV, AVI or M4V to MP4 in your browser, or go the other way and make a WebM. No size limit, no queue, nothing uploaded.",
  alternates: { canonical: "/video/convert/" },
  openGraph: {
    type: "website",
    url: "/video/convert/",
    title: "Free Video Converter — MOV to MP4, No Upload",
    description:
      "MOV, WebM, MKV or AVI in, a clean MP4 out. Runs on your own machine, so a 4 GB file starts converting immediately.",
  },
  robots: { index: true, follow: true },
};

export default function VideoConvertPage() {
  return (
    <>
      <ToolJsonLd path="/video/convert/" />
      <ConvertVideo />
      <ToolGuides path="/video/convert/" />
    </>
  );
}
