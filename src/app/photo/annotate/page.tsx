import type { Metadata } from "next";
import Annotate from "../../../components/tools/Annotate";
import ToolGuides from "../../../components/tools/ToolGuides";
import ToolJsonLd from "../../../components/tools/ToolJsonLd";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  title: "Annotate a Screenshot — Draw an Arrow on an Image",
  description:
    "Draw arrows, boxes and numbered steps on a screenshot, then download it. Free, no sign-up, and the image is never uploaded off your device.",
  alternates: { canonical: "/photo/annotate/" },
  // Relative on purpose: metadataBase in the root layout resolves it. An
  // absolute URL here would be used as-is and silently ignore the base, so
  // the origin would have to be corrected in every one of these files.
  openGraph: {
    type: "website",
    url: "/photo/annotate/",
    title: "Annotate a Screenshot — Arrows and Numbered Steps, Free",
    description:
      "Mark up a screenshot with arrows, boxes and auto-numbered steps. Runs on your device; the image is never uploaded.",
  },
  robots: { index: true, follow: true },
};

export default function AnnotatePage() {
  return (
    <>
      <ToolJsonLd path="/photo/annotate/" />
      <Annotate />
      <ToolGuides path="/photo/annotate/" />
    </>
  );
}
