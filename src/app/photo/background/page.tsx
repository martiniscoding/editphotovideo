import type { Metadata } from "next";
import Background from "../../../components/tools/Background";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  title: "Remove a Photo Background — Flat Backdrops, ID Photos, Green Screen",
  description:
    "Key out a flat background and keep it transparent, swap it for a colour, or blur it. Built for ID photos, product shots on white and green screens — not for hair or busy scenes. Free, nothing uploaded.",
  alternates: { canonical: "/photo/background/" },
  openGraph: {
    type: "website",
    url: "https://editphotovideo.com/photo/background/",
    title: "Remove or Replace a Photo Background — Free, No Upload",
    description:
      "Remove a flat backdrop, put a colour behind the subject, or blur it. Works in your browser; nothing is uploaded.",
  },
  robots: { index: true, follow: true },
};

export default function BackgroundToolPage() {
  return <Background />;
}
