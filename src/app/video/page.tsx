import type { Metadata } from "next";
import EditorShell from "../../components/EditorShell";

export const metadata: Metadata = {
  title: "Video editor",
  description:
    "Trim, join and export video free in your browser. No sign-up, no watermark.",
  robots: { index: false, follow: true },
};

export default function VideoPage() {
  return (
    <EditorShell
      kind="Video editor"
      blurb="Trim and join clips, cut audio, add captions, and export MP4 at the resolution you started with."
    />
  );
}
