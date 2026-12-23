import Link from "next/link";
import { getPostsForTool } from "../../lib/links";

/**
 * The guides written about one tool, linked from that tool's own page.
 *
 * This exists to close a structural hole rather than to decorate the page.
 * The articles under /blog/ link out to the tool pages, but until now nothing
 * on the site linked back in: a crawl from the home page reached 41 URLs and
 * not one of them was a blog page, so half the sitemap was reachable only by
 * reading the sitemap. Search engines follow links to decide what matters, so
 * an unlinked subtree is a subtree that does not count -- and the tool pages,
 * which take the most search traffic, are the most valuable place to link from.
 *
 * Why a server component dropped into each route rather than a slot in
 * ToolPage: ToolShell is "use client", and the content layer reads the MDX
 * files off disk with node:fs, so it cannot be imported from there. Threading
 * the block as a prop would mean touching all twenty-odd tool components to
 * forward something none of them care about.
 *
 * Why <aside> and why outside <main>: ToolPage owns <main>, and this is
 * complementary content rather than part of the tool. <aside> is a landmark in
 * its own right, so the links still sit inside one and are not loose in the
 * document after </main>.
 *
 * Renders no guides when a tool has no articles yet, which is most of them --
 * an empty "Guides" heading would be worse than no heading. It still renders
 * the wrapper, because it also carries the page's bottom clearance: the tools
 * that pin their action bar to the bottom of a phone screen need the last
 * thing on the page to be able to scroll clear of it, and the last thing on
 * the page is now this, not <main>. Sized against the tallest bar we ship --
 * remove-background's wraps to 145px -- and dropped from sm up, where the bar
 * is back in normal flow and nothing overlaps.
 */
export default function ToolGuides({ path }: { path: string }) {
  const posts = getPostsForTool(path);
  if (posts.length === 0) return <div className="pb-44 sm:pb-16" />;

  return (
    <aside
      aria-labelledby="tool-guides"
      className="mx-auto w-full max-w-[1100px] px-5 pb-44 sm:px-8 sm:pb-16"
    >
      <div className="rounded-[18px] bg-slab p-5 ring-1 ring-edge sm:p-6">
        <h2
          id="tool-guides"
          className="mb-4 font-display text-[1.0625rem] font-bold tracking-[-0.01em] text-bright"
        >
          Guides for this tool
        </h2>
        <ul className="grid gap-3">
          {posts.map((post) => (
            <li key={post.url}>
              <Link
                href={post.url}
                className="-mx-2 block rounded-[12px] px-2 py-2 transition-colors hover:bg-slab-2"
              >
                <span className="block font-semibold text-bright">
                  {post.frontmatter.title}
                </span>
                <span className="mt-1 block max-w-[68ch] text-[0.9375rem] leading-[1.6] text-dim">
                  {post.frontmatter.description}
                </span>
                <span className="mt-1 block text-[0.8125rem] text-muted">
                  {post.readingMinutes} min read
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}
