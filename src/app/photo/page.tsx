import type { Metadata } from "next";
import ToolHub from "../../components/ToolHub";

export const metadata: Metadata = {
  // The root layout appends " | EPV" via its title template.
  title: "Free Photo Editing Tools — Crop, Resize, Blur",
  description:
    "Pick a photo tool and start straight away: crop, straighten, resize, adjust colour, apply filters, add text, blur a face or export. Free, no sign-up, no watermark, nothing uploaded.",
  alternates: { canonical: "/photo/" },
  openGraph: {
    type: "website",
    url: "https://editphotovideo.com/photo/",
    title: "Free Photo Editing Tools — No Sign-Up, No Watermark",
    description:
      "Crop, resize, blur, add text and export photos in your browser. Nothing is uploaded.",
  },
  robots: { index: true, follow: true },
};

export default function PhotoPage() {
  return <ToolHub />;
}
