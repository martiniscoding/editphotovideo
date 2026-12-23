import type { Metadata } from "next";
import { notFound } from "next/navigation";
import BlogIndex from "../../../../components/blog/BlogIndex";
import { POSTS_PER_PAGE } from "../../../../lib/site";
import {
  getAllPosts,
  getCategories,
  getFeaturedPost,
  paginate,
} from "../../../../lib/content";
import { contentMetadata } from "../../../../lib/metadata";

/* Page 1 is canonically /blog/. Nothing links to /blog/page/1/ — Pagination
   maps page 1 back to /blog/ — but the param is still generated, for a reason
   that only shows up on a small site:

     Error: Page "/blog/page/[page]" returned an empty array from
     "generateStaticParams()". With "output: export", at least one route must
     be generated.

   With four articles there is exactly one page of results, so starting the
   range at 2 yields an empty array and fails the build. Emitting page 1 and
   pointing its canonical at /blog/ costs one near-duplicate URL that nothing
   links to and every crawler is told to fold away, which is the cheaper of
   the two problems. */
function pageCount(): number {
  const featured = getFeaturedPost();
  const rest = getAllPosts().filter(
    (p) => p.frontmatter.slug !== featured?.frontmatter.slug,
  );
  return Math.max(1, Math.ceil(rest.length / POSTS_PER_PAGE));
}

export function generateStaticParams() {
  return Array.from({ length: pageCount() }, (_, i) => ({ page: String(i + 1) }));
}

/** Page 1's canonical is /blog/; every other page is its own canonical. */
function canonicalFor(page: number): string {
  return page <= 1 ? "/blog/" : `/blog/page/${page}/`;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ page: string }>;
}): Promise<Metadata> {
  const { page } = await params;
  const n = Number(page);
  // Page 1 canonicalises to /blog/, so it has to look like /blog/ — a
  // canonical pointing at a page with different copy is a weak canonical that
  // Google is free to ignore.
  return contentMetadata(
    n <= 1
      ? {
          title: "Photo and Video Guides",
          description:
            "Step-by-step guides to compressing, converting and editing photos and video in your browser — written against free tools that need no account.",
          path: "/blog/",
        }
      : {
          title: `Photo and Video Guides — Page ${page}`,
          description:
            "More step-by-step guides to compressing, converting and editing photos and video in your browser, free and with no account.",
          path: `/blog/page/${page}/`,
        },
  );
}

export default async function BlogPagedPage({
  params,
}: {
  params: Promise<{ page: string }>;
}) {
  const { page: raw } = await params;
  const requested = Number(raw);
  if (!Number.isInteger(requested) || requested < 1) notFound();

  const featured = getFeaturedPost();
  const rest = getAllPosts().filter(
    (p) => p.frontmatter.slug !== featured?.frontmatter.slug,
  );
  const { items, page, pages } = paginate(rest, POSTS_PER_PAGE, requested);
  if (page !== requested) notFound();

  return (
    <BlogIndex
      posts={items}
      // Page 1 leads with the featured post exactly as /blog/ does; the two
      // must render the same thing for the canonical between them to hold.
      featured={page === 1 ? featured : undefined}
      categories={getCategories()}
      page={page}
      pages={pages}
      path={canonicalFor(page)}
    />
  );
}
