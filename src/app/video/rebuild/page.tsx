import type { Metadata } from "next";
import RebuildVideo from "../../../components/videotools/RebuildVideo";
import ToolGuides from "../../../components/tools/ToolGuides";

/**
 * Unlisted on purpose: not in the nav, not in `sitemap.ts`, and `noindex`.
 *
 * This is a workbench rather than one of the tools the site is for. A static
 * export means the route exists for anyone who knows it — unlisted is not
 * private — but nothing links here and no crawler is invited.
 */
export const metadata: Metadata = {
  title: "Rebuild a video",
  description: "Swap between MP4 and MOV without re-encoding, and rewrite the file's metadata.",
  alternates: { canonical: "/video/rebuild/" },
  robots: { index: false, follow: false },
};

export default function VideoRebuildPage() {
  return (
    <>
      <RebuildVideo />
      {/* Not for the guides — this path is not in TOOLS, so it renders none.
          It is here for the bottom clearance it carries: VideoToolShell pins
          its action bar to the bottom of a phone screen, and without a
          spacer after it the last control on the page sits under the bar. */}
      <ToolGuides path="/video/rebuild/" />
    </>
  );
}
