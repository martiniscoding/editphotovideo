import type { Metadata } from "next";
import Link from "next/link";
import Shell, { Container } from "../../../components/blog/Shell";
import Breadcrumbs from "../../../components/blog/Breadcrumbs";
import JsonLd from "../../../components/blog/JsonLd";
import { getAllPosts, getCategories, getTags } from "../../../lib/content";
import { formatDate, dateAttr } from "../../../lib/format";
import { contentMetadata } from "../../../lib/metadata";
import { breadcrumbNode, collectionNodes } from "../../../lib/jsonld";

const PATH = "/blog/archive/";

export const metadata: Metadata = contentMetadata({
  title: "Archive — Every EPV Guide",
  description:
    "A flat list of every guide published on EPV, newest first, with every category and tag beside it. One click from anywhere on the site.",
  path: PATH,
});

/* The crawl-depth backstop. Pagination buries page 4 three clicks deep; this
   page is linked from the blog index and from the footer of every article, so
   nothing ever sits more than two clicks from an entry point — for a crawler
   or for a reader. */
export default function ArchivePage() {
  const posts = getAllPosts();
  const crumbs = [
    { name: "Home", path: "/" },
    { name: "Guides", path: "/blog/" },
    { name: "Archive", path: PATH },
  ];

  const byYear = new Map<string, typeof posts>();
  for (const p of posts) {
    const year = p.frontmatter.date.slice(0, 4);
    byYear.set(year, [...(byYear.get(year) ?? []), p]);
  }

  return (
    <Shell>
      <JsonLd
        nodes={[
          ...collectionNodes({
            name: "Archive — Every EPV Guide",
            description: "Every guide published on EPV, newest first.",
            pagePath: PATH,
            posts,
          }),
          breadcrumbNode(crumbs, PATH),
        ]}
      />
      <Container>
        <div className="pt-10 sm:pt-14">
          <Breadcrumbs crumbs={crumbs} />
        </div>

        <header className="mt-6 max-w-[62ch]">
          <h1 className="font-display text-[2.25rem] font-bold leading-[1.1] tracking-[-0.03em] text-bright sm:text-[2.6rem]">
            Archive
          </h1>
          <p className="mt-4 text-[1.0625rem] leading-relaxed text-muted">
            Every guide on EPV — {posts.length} in total — newest first.
          </p>
        </header>

        <div className="mt-12 grid gap-12 lg:grid-cols-[minmax(0,1fr)_280px]">
          <div>
            {[...byYear.entries()].map(([year, list]) => (
              <section key={year} className="mb-10">
                <h2 className="font-display text-[0.8125rem] font-bold uppercase tracking-wide text-muted">
                  {year}
                </h2>
                <ul className="mt-4 divide-y divide-edge border-y border-edge">
                  {list.map((p) => (
                    <li key={p.frontmatter.slug} className="py-4">
                      <Link href={p.url} className="group block">
                        <span className="font-display text-[1.0625rem] font-bold leading-snug text-bright transition-colors group-hover:text-violet">
                          {p.frontmatter.title}
                        </span>
                        <span className="mt-1 flex flex-wrap items-center gap-x-2 text-[0.8125rem] text-muted">
                          <time dateTime={dateAttr(p.frontmatter.date)}>
                            {formatDate(p.frontmatter.date)}
                          </time>
                          <span aria-hidden="true">·</span>
                          <span>{p.frontmatter.category}</span>
                          <span aria-hidden="true">·</span>
                          <span>{p.readingMinutes} min</span>
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>

          <aside className="space-y-8">
            <nav aria-labelledby="archive-categories">
              <h2
                id="archive-categories"
                className="font-display text-[0.8125rem] font-bold uppercase tracking-wide text-muted"
              >
                Categories
              </h2>
              <ul className="mt-3 space-y-2 text-[0.9375rem]">
                {getCategories().map((c) => (
                  <li key={c.slug}>
                    <Link
                      href={`/blog/category/${c.slug}/`}
                      className="text-dim transition-colors hover:text-violet"
                    >
                      {c.label} <span className="text-muted">({c.count})</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>

            <nav aria-labelledby="archive-tags">
              <h2
                id="archive-tags"
                className="font-display text-[0.8125rem] font-bold uppercase tracking-wide text-muted"
              >
                Tags
              </h2>
              <ul className="mt-3 flex flex-wrap gap-2">
                {getTags().map((t) => (
                  <li key={t.slug}>
                    <Link
                      href={`/blog/tag/${t.slug}/`}
                      className="inline-flex rounded-full border border-edge px-3 py-1.5 text-[0.8125rem] text-muted transition-colors hover:text-bright"
                    >
                      #{t.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>

            <nav aria-labelledby="archive-authors">
              <h2
                id="archive-authors"
                className="font-display text-[0.8125rem] font-bold uppercase tracking-wide text-muted"
              >
                Authors
              </h2>
              <ul className="mt-3 space-y-2 text-[0.9375rem]">
                {[...new Map(posts.map((p) => [p.author.slug, p.author])).values()].map(
                  (a) => (
                    <li key={a.slug}>
                      <Link
                        href={`/authors/${a.slug}/`}
                        className="text-dim transition-colors hover:text-violet"
                      >
                        {a.name}
                      </Link>
                    </li>
                  ),
                )}
              </ul>
            </nav>
          </aside>
        </div>

        <div className="h-20" />
      </Container>
    </Shell>
  );
}
