import type { Metadata } from "next";
import Background from "../../../components/tools/Background";
import ToolGuides from "../../../components/tools/ToolGuides";
import ToolJsonLd from "../../../components/tools/ToolJsonLd";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  //
  // This page used to be titled "Remove a Photo Background", which is the
  // head query /photo/remove-background/ now answers with real matting. Two
  // pages aimed at one query compete, and the search engine picks between
  // them -- usually the weaker one. So this page is pointed at the job it is
  // genuinely better at: a flat, even backdrop keyed by colour, which beats a
  // model on a green screen or a white product shot and runs instantly.
  title: "Green Screen & Backdrop Remover — Key Out a Colour",
  description:
    "Key out a green screen or a flat, even backdrop by colour, then keep it transparent, swap it or blur it. Instant, no model to download, nothing uploaded.",
  alternates: { canonical: "/photo/background/" },
  // Relative on purpose: metadataBase in the root layout resolves it. An
  // absolute URL here would be used as-is and silently ignore the base, so
  // the origin would have to be corrected in every one of these files.
  openGraph: {
    type: "website",
    url: "/photo/background/",
    title: "Green Screen & Flat Backdrop Remover — Free, No Upload",
    description:
      "Key out a green screen or an even backdrop by colour, then keep it transparent, swap it or blur it. Runs in your browser; nothing is uploaded.",
  },
  robots: { index: true, follow: true },
};

export default function BackgroundToolPage() {
  return (
    <>
      <ToolJsonLd path="/photo/background/" />
      <Background />
      <ToolGuides path="/photo/background/" />
    </>
  );
}
