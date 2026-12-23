import type { Metadata } from "next";
import BlogIndex from "../../components/blog/BlogIndex";
import {
  POSTS_PER_PAGE,
} from "../../lib/site";
import {
  getAllPosts,
  getCategories,
  getFeaturedPost,
  paginate,
} from "../../lib/content";
import { contentMetadata } from "../../lib/metadata";

export const metadata: Metadata = contentMetadata({
  title: "Photo and Video Guides",
  description:
    "Step-by-step guides to compressing, converting and editing photos and video in your browser — written against free tools that need no account.",
  path: "/blog/",
});

export default function BlogIndexPage() {
  const all = getAllPosts();
  const featured = getFeaturedPost();
  // The featured post gets its own slot, so it is not repeated in the grid.
  const rest = all.filter((p) => p.frontmatter.slug !== featured?.frontmatter.slug);
  const { items, page, pages } = paginate(rest, POSTS_PER_PAGE, 1);

  return (
    <BlogIndex
      posts={items}
      featured={featured}
      categories={getCategories()}
      page={page}
      pages={pages}
      path="/blog/"
    />
  );
}
