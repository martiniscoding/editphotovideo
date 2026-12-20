import { ImageResponse } from "next/og";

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
          borderBottom: "24px solid #0a0a0a",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
          <div
            style={{
              width: 56,
              height: 56,
              borderRadius: 15,
              background: "#0a0a0a",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "#ffffff",
              fontSize: 30,
              fontWeight: 700,
            }}
          >
            E
          </div>
          <div style={{ fontSize: 40, fontWeight: 700, color: "#0a0a0a" }}>EPV</div>
        </div>

        <div
          style={{
            display: "flex",
            flexDirection: "column",
            fontSize: 72,
            fontWeight: 700,
            color: "#0a0a0a",
            lineHeight: 1.08,
            letterSpacing: "-0.03em",
            maxWidth: 940,
          }}
        >
          A free photo and video editor that runs in your browser
        </div>

        <div style={{ display: "flex", gap: 40, fontSize: 28, color: "#0a0a0a" }}>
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
