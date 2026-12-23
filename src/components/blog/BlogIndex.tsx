import Link from "next/link";
import Shell, { Container } from "./Shell";
import CategoryNav from "./CategoryNav";
import Pagination from "./Pagination";
import { PostCard, PostGrid } from "./PostCard";
import Breadcrumbs from "./Breadcrumbs";
import JsonLd from "./JsonLd";
import { formatDate, dateAttr } from "../../lib/format";
import { breadcrumbNode, collectionNodes } from "../../lib/jsonld";
import type { Post, Term } from "../../lib/content";

/* One view behind /blog/ and /blog/page/N/, so the two can never drift. The
   featured post only appears on page 1: repeating it on page 3 would mean two
   URLs leading with the same content. */
export default function BlogIndex({
  posts,
  featured,
  categories,
  page,
  pages,
  path,
}: {
  posts: Post[];
  featured?: Post;
  categories: Term[];
  page: number;
  pages: number;
  path: string;
}) {
  const crumbs =
    page === 1
      ? [
          { name: "Home", path: "/" },
          { name: "Guides", path: "/blog/" },
        ]
      : [
          { name: "Home", path: "/" },
          { name: "Guides", path: "/blog/" },
          { name: `Page ${page}`, path },
        ];

  return (
    <Shell>
      <JsonLd
        nodes={[
          ...collectionNodes({
            name: page === 1 ? "EPV guides" : `EPV guides — page ${page}`,
            description:
              "Practical guides to editing, compressing and converting photos and video in the browser.",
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
          <h1 className="font-display text-[2.25rem] font-bold leading-[1.1] tracking-[-0.03em] text-bright sm:text-[2.75rem]">
            Guides
          </h1>
          <p className="mt-4 text-[1.0625rem] leading-relaxed text-muted">
            How to get a specific job done with a photo or a video file — written
            against the tools on this site, which are free, need no account and
            never upload what you are working on.
          </p>
        </header>

        <CategoryNav terms={categories} base="category" label="Categories" />

        {page === 1 && featured && (
          <section aria-labelledby="featured-heading" className="mt-12">
            <h2
              id="featured-heading"
              className="font-display text-[0.8125rem] font-bold uppercase tracking-wide text-muted"
            >
              Featured
            </h2>
            <article className="mt-4 grid min-w-0 items-center gap-7 overflow-hidden rounded-3xl border border-edge bg-slab p-5 sm:p-7 lg:grid-cols-2 lg:p-9">
              <Link href={featured.url} className="block w-full min-w-0" tabIndex={-1} aria-hidden="true">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={featured.frontmatter.cover.path}
                  alt=""
                  width={featured.frontmatter.cover.width}
                  height={featured.frontmatter.cover.height}
                  loading="eager"
                  decoding="async"
                  className="aspect-[1200/630] w-full max-w-full rounded-2xl border border-edge object-cover"
                />
              </Link>
              <div>
                <p className="text-[0.8125rem] text-muted">
                  <time dateTime={dateAttr(featured.frontmatter.date)}>
                    {formatDate(featured.frontmatter.date)}
                  </time>
                  <span aria-hidden="true"> · </span>
                  {featured.readingMinutes} min read
                </p>
                <h3 className="mt-3 font-display text-2xl font-bold leading-tight tracking-[-0.02em] text-bright sm:text-[1.75rem]">
                  <Link href={featured.url} className="transition-colors hover:text-violet">
                    {featured.frontmatter.title}
                  </Link>
                </h3>
                <p className="mt-3 text-[1rem] leading-relaxed text-muted">
                  {featured.frontmatter.description}
                </p>
                <Link
                  href={featured.url}
                  className="mt-5 inline-flex rounded-full bg-bright px-5 py-2.5 text-[0.9375rem] font-semibold text-night transition-transform hover:scale-[1.03]"
                >
                  Read the guide
                </Link>
              </div>
            </article>
          </section>
        )}

        <section aria-labelledby="all-heading" className="mt-14">
          <h2
            id="all-heading"
            className="font-display text-[0.8125rem] font-bold uppercase tracking-wide text-muted"
          >
            {page === 1 ? "Latest" : `Page ${page} of ${pages}`}
          </h2>
          <div className="mt-4">
            <PostGrid posts={posts} />
          </div>
        </section>

        <Pagination page={page} pages={pages} />

        <p className="mt-10 text-center text-[0.9375rem] text-muted">
          Looking for something specific?{" "}
          <Link href="/blog/archive/" className="text-violet underline underline-offset-4">
            Every article in one list
          </Link>
          .
        </p>

        <div className="h-20" />
      </Container>
    </Shell>
  );
}

export { PostCard };
