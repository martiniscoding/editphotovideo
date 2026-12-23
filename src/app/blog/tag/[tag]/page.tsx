import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Shell, { Container } from "../../../../components/blog/Shell";
import Breadcrumbs from "../../../../components/blog/Breadcrumbs";
import CategoryNav from "../../../../components/blog/CategoryNav";
import JsonLd from "../../../../components/blog/JsonLd";
import { PostGrid } from "../../../../components/blog/PostCard";
import {
  MIN_INDEXABLE_TAG_POSTS,
  getPostsByTag,
  getTags,
  assertBuildablePosts,
} from "../../../../lib/content";
import { contentMetadata } from "../../../../lib/metadata";
import { breadcrumbNode, collectionNodes } from "../../../../lib/jsonld";

export function generateStaticParams() {
  assertBuildablePosts("/blog/tag/[tag]");
  return getTags().map((t) => ({ tag: t.slug }));
}

function label(slug: string): string | undefined {
  return getTags().find((t) => t.slug === slug)?.label;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ tag: string }>;
}): Promise<Metadata> {
  const { tag } = await params;
  const name = label(tag);
  if (!name) return {};
  const count = getPostsByTag(tag).length;
  return contentMetadata({
    title: `${name} — EPV Guides`,
    description: `EPV guides tagged ${name}. Free browser tools, step-by-step instructions, and nothing uploaded to a server.`,
    path: `/blog/tag/${tag}/`,
    /* A tag with one or two posts is a listing with nothing on it. It stays
       as navigation — readers and crawlers can still follow it, and `follow`
       means the links out still count — but it is not worth an index slot,
       and a pile of near-empty listings is what gets a whole section written
       off as thin. The same threshold removes it from the sitemap. */
    noindex: count < MIN_INDEXABLE_TAG_POSTS,
  });
}

export default async function TagPage({
  params,
}: {
  params: Promise<{ tag: string }>;
}) {
  const { tag } = await params;
  const name = label(tag);
  if (!name) notFound();

  const posts = getPostsByTag(tag);
  const path = `/blog/tag/${tag}/`;
  const crumbs = [
    { name: "Home", path: "/" },
    { name: "Guides", path: "/blog/" },
    { name: `#${name}`, path },
  ];

  return (
    <Shell>
      <JsonLd
        nodes={[
          ...collectionNodes({
            name: `Guides tagged ${name}`,
            description: `EPV guides tagged ${name}.`,
            pagePath: path,
            posts,
          }),
          breadcrumbNode(crumbs, path),
        ]}
      />
      <Container>
        <div className="pt-10 sm:pt-14">
          <Breadcrumbs crumbs={crumbs} />
        </div>
        <header className="mt-6 max-w-[62ch]">
          <h1 className="font-display text-[2.25rem] font-bold leading-[1.1] tracking-[-0.03em] text-bright sm:text-[2.6rem]">
            #{name}
          </h1>
          <p className="mt-4 text-[1.0625rem] leading-relaxed text-muted">
            {posts.length} {posts.length === 1 ? "guide" : "guides"} with this tag.
          </p>
        </header>
        <CategoryNav terms={getTags()} activeSlug={tag} base="tag" label="Tags" />
        <div className="mt-10">
          <PostGrid posts={posts} />
        </div>
        <div className="h-20" />
      </Container>
    </Shell>
  );
}
