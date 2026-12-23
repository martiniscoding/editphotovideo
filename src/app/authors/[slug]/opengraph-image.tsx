import { ImageResponse } from "next/og";
import { AUTHORS, getAuthor } from "../../../content/authors";

export const dynamic = "force-static";

export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
export const alt = "An EPV author";

/* Two jobs. It gives author pages a proper social card, and it gives the
   Person node in the JSON-LD a PNG to point at — the avatars in public/ are
   SVG, which Google does not accept for structured-data images, so using them
   there would be silently inert. */
export function generateStaticParams() {
  return AUTHORS.map((a) => ({ slug: a.slug }));
}

export default async function AuthorOgImage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const author = getAuthor(slug);

  const name = author?.name ?? "EPV";
  const role = author?.role ?? "EPV";
  const expertise = author?.expertise.slice(0, 3) ?? [];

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

        <div style={{ display: "flex", flexDirection: "column" }}>
          <div
            style={{
              display: "flex",
              fontSize: 76,
              fontWeight: 700,
              color: "#0a0a0a",
              letterSpacing: "-0.03em",
              lineHeight: 1.05,
            }}
          >
            {name}
          </div>
          <div style={{ display: "flex", fontSize: 34, color: "#5a46d6", marginTop: 14 }}>
            {role}
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {expertise.map((e) => (
            <div key={e} style={{ display: "flex", fontSize: 24, color: "#3d3549" }}>
              {e}
            </div>
          ))}
        </div>
      </div>
    ),
    size,
  );
}
