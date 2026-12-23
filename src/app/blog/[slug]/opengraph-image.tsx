import { ImageResponse } from "next/og";
import {
  assertBuildablePosts,
  getAllPosts,
  getPostBySlug,
} from "../../../lib/content";

export const dynamic = "force-static";

export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
export const alt = "An EPV guide";

/* A static export has no server to render an image on demand, so the full set
   of slugs has to be known at build time — the same requirement the article
   page meets. */
export function generateStaticParams() {
  assertBuildablePosts("/blog/[slug]/opengraph-image");
  return getAllPosts().map((p) => ({ slug: p.frontmatter.slug }));
}

export default async function BlogOgImage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const post = getPostBySlug(slug);

  const title = post?.frontmatter.title ?? "EPV guides";
  const category = post?.frontmatter.category ?? "Guides";
  const author = post?.author.name ?? "EPV";
  const minutes = post?.readingMinutes ?? 0;

  // The headline is the only variable-length element, so the type size steps
  // down rather than letting a long title overflow the card.
  const fontSize = title.length > 78 ? 54 : title.length > 52 ? 62 : 72;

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
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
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
              fontSize: 24,
              fontWeight: 600,
              color: "#5a46d6",
              background: "#ece9fc",
              padding: "10px 22px",
              borderRadius: 999,
            }}
          >
            {category}
          </div>
        </div>

        <div
          style={{
            display: "flex",
            flexDirection: "column",
            fontSize,
            fontWeight: 700,
            color: "#0a0a0a",
            lineHeight: 1.08,
            letterSpacing: "-0.03em",
            maxWidth: 1000,
          }}
        >
          {title}
        </div>

        <div style={{ display: "flex", gap: 40, fontSize: 28, color: "#3d3549" }}>
          <span>{author}</span>
          {minutes > 0 && <span>{minutes} min read</span>}
          <span>No sign-up</span>
          <span>No watermark</span>
        </div>
      </div>
    ),
    size,
  );
}
