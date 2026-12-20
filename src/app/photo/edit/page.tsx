import type { Metadata } from "next";
import PhotoEditor from "../../../components/editor/PhotoEditor";

export const metadata: Metadata = {
  title: "Photo Editor — Crop, Retouch and Export With No Watermark",
  description:
    "Crop a photo to any shape, hide text with a colour-matched brush, adjust colour and export at full resolution. Free, no sign-up, no watermark, and nothing is uploaded.",
  alternates: { canonical: "/photo/edit/" },
  openGraph: {
    type: "website",
    url: "https://editphotovideo.com/photo/edit/",
    title: "Free Photo Editor — No Sign-Up, No Watermark",
    description:
      "Crop, retouch and export photos in your browser. Nothing is uploaded and nothing is watermarked.",
  },
  robots: { index: true, follow: true },
};

export default function PhotoEditPage() {
  return <PhotoEditor />;
}
