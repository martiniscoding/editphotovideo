import { ImageResponse } from "next/og";
import { OgMark, ogLockupSrc } from "../lib/ogMark";

export const dynamic = "force-static";

export const alt =
  "EPV — a free photo and video editor that runs in your browser";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OgImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          background: "#ffffff",
          padding: "72px",
          borderBottom: "24px solid #5a46d6",
        }}
      >
        <OgMark />

        {/* The logo earns its place here rather than in the corner: the frame
            and the clapperboard either side of the cat say "photos and video"
            faster than the sentence next to them does. */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 48,
          }}
        >
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              fontSize: 64,
              fontWeight: 700,
              color: "#16101c",
              lineHeight: 1.08,
              letterSpacing: "-0.03em",
              maxWidth: 580,
            }}
          >
            A free photo and video editor that runs in your browser
          </div>
          <img src={ogLockupSrc} alt="" width={416} height={260} />
        </div>

        <div style={{ display: "flex", gap: 40, fontSize: 28, color: "#16101c" }}>
          <span>Free forever</span>
          <span>No sign-up</span>
          <span>No watermark</span>
          <span>Nothing uploaded</span>
        </div>
      </div>
    ),
    size,
  );
}
