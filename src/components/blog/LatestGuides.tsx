import Link from "next/link";
import { getAllPosts } from "../../lib/content";
import { formatDate, dateAttr } from "../../lib/format";

/* The homepage's link into the article subtree.

   A nav link alone is a weak signal — it is one link, in boilerplate, repeated
   site-wide. Three in-body links from the homepage, each with the article's own
   title and description as anchor context, is the strongest internal link the
   site has to give, and it is what makes the article→tool graph in lib/links.ts
   worth anything: a subtree nothing points at distributes nothing. */
export default function LatestGuides() {
  const posts = getAllPosts().slice(0, 3);
  if (posts.length === 0) return null;

  return (
    <section
      aria-labelledby="latest-guides-heading"
      className="mx-auto w-full max-w-[1280px] px-5 py-20 sm:px-8 sm:py-24"
    >
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="max-w-[48ch]">
          <h2
            id="latest-guides-heading"
            className="font-display text-[2rem] font-bold leading-[1.1] tracking-[-0.03em] text-bright sm:text-[2.4rem]"
          >
            Guides
          </h2>
          <p className="mt-3 text-[1.0625rem] leading-relaxed text-muted">
            How to get a specific job done with a photo or a video file, written
            against the tools on this site.
          </p>
        </div>
        <Link
          href="/blog/"
          className="rounded-full border border-edge px-5 py-2.5 text-[0.9375rem] font-semibold text-dim transition-colors hover:text-bright"
        >
          All guides
        </Link>
      </div>

      <ul className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
        {posts.map((p) => (
          /* min-w-0 — see the note in PostCard.tsx: the 1200px intrinsic
             cover width otherwise sets the grid track's min-content size. */
          <li key={p.frontmatter.slug} className="min-w-0">
            <article className="group flex h-full min-w-0 flex-col overflow-hidden rounded-2xl border border-edge bg-slab transition-colors hover:border-edge-dash">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={p.frontmatter.cover.path}
                alt=""
                width={p.frontmatter.cover.width}
                height={p.frontmatter.cover.height}
                loading="lazy"
                decoding="async"
                className="aspect-[1200/630] w-full max-w-full object-cover"
              />
              <div className="flex flex-1 flex-col p-5">
                <h3 className="font-display text-[1.0625rem] font-bold leading-snug text-bright">
                  <Link href={p.url} className="transition-colors group-hover:text-violet">
                    {p.frontmatter.title}
                  </Link>
                </h3>
                <p className="mt-2 text-[0.9375rem] leading-relaxed text-muted">
                  {p.frontmatter.description}
                </p>
                <p className="mt-4 flex items-center gap-2 pt-1 text-[0.8125rem] text-muted">
                  <time dateTime={dateAttr(p.frontmatter.date)}>
                    {formatDate(p.frontmatter.date)}
                  </time>
                  <span aria-hidden="true">·</span>
                  <span>{p.readingMinutes} min read</span>
                </p>
              </div>
            </article>
          </li>
        ))}
      </ul>
    </section>
  );
}
