import type { Metadata } from "next";
import Annotate from "../../../components/tools/Annotate";
import ToolGuides from "../../../components/tools/ToolGuides";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  title: "Annotate a Screenshot — Draw an Arrow on an Image",
  description:
    "Draw arrows, boxes and numbered steps on a screenshot, then download it. Free, no sign-up, and the image is never uploaded off your device.",
  alternates: { canonical: "/photo/annotate/" },
  openGraph: {
    type: "website",
    url: "https://editphotovideo.com/photo/annotate/",
    title: "Annotate a Screenshot — Arrows and Numbered Steps, Free",
    description:
      "Mark up a screenshot with arrows, boxes and auto-numbered steps. Runs on your device; the image is never uploaded.",
  },
  robots: { index: true, follow: true },
};

export default function AnnotatePage() {
  return (
    <>
      <Annotate />
      <ToolGuides path="/photo/annotate/" />
    </>
  );
}
