import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Shell, { Container } from "../../../../components/blog/Shell";
import Breadcrumbs from "../../../../components/blog/Breadcrumbs";
import CategoryNav from "../../../../components/blog/CategoryNav";
import JsonLd from "../../../../components/blog/JsonLd";
import { PostGrid } from "../../../../components/blog/PostCard";
import {
  assertBuildablePosts,
  getCategories,
  getPostsByCategory,
} from "../../../../lib/content";
import { contentMetadata } from "../../../../lib/metadata";
import { breadcrumbNode, collectionNodes } from "../../../../lib/jsonld";

export function generateStaticParams() {
  assertBuildablePosts("/blog/category/[category]");
  return getCategories().map((c) => ({ category: c.slug }));
}

function label(slug: string): string | undefined {
  return getCategories().find((c) => c.slug === slug)?.label;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ category: string }>;
}): Promise<Metadata> {
  const { category } = await params;
  const name = label(category);
  if (!name) return {};
  return contentMetadata({
    title: `${name} — EPV Guides`,
    description: `Every EPV guide filed under ${name}: practical, step-by-step and written against free browser tools that never upload your files.`,
    path: `/blog/category/${category}/`,
  });
}

export default async function CategoryPage({
  params,
}: {
  params: Promise<{ category: string }>;
}) {
  const { category } = await params;
  const name = label(category);
  if (!name) notFound();

  const posts = getPostsByCategory(category);
  const path = `/blog/category/${category}/`;
  const crumbs = [
    { name: "Home", path: "/" },
    { name: "Guides", path: "/blog/" },
    { name, path },
  ];

  return (
    <Shell>
      <JsonLd
        nodes={[
          ...collectionNodes({
            name: `${name} — EPV Guides`,
            description: `EPV guides filed under ${name}.`,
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
            {name}
          </h1>
          <p className="mt-4 text-[1.0625rem] leading-relaxed text-muted">
            {posts.length} {posts.length === 1 ? "guide" : "guides"} in this category.
          </p>
        </header>
        <CategoryNav
          terms={getCategories()}
          activeSlug={category}
          base="category"
          label="Categories"
        />
        <div className="mt-10">
          <PostGrid posts={posts} />
        </div>
        <div className="h-20" />
      </Container>
    </Shell>
  );
}
