import Link from "next/link";
import type { Post } from "../../lib/content";
import { slugify } from "../../lib/content";
import { formatDate, dateAttr } from "../../lib/format";

/* Covers are plain <img> with width/height from frontmatter. next/image adds
   nothing on a static export (images.unoptimized is on) and would cost client
   JS on a page whose whole job is to load fast. */

export function PostCard({ post, eager = false }: { post: Post; eager?: boolean }) {
  const { frontmatter: fm } = post;
  return (
    /* min-w-0: a grid item will not shrink below its content's min-content
       width by default, and the cover carries width="1200" for CLS, so without
       this the card forces a 1200px track and the page scrolls sideways on a
       phone. */
    <article className="group flex min-w-0 flex-col overflow-hidden rounded-2xl border border-edge bg-slab transition-colors hover:border-edge-dash">
      <Link href={post.url} className="block w-full min-w-0" tabIndex={-1} aria-hidden="true">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={fm.cover.path}
          alt=""
          width={fm.cover.width}
          height={fm.cover.height}
          loading={eager ? "eager" : "lazy"}
          decoding="async"
          className="aspect-[1200/630] w-full max-w-full object-cover"
        />
      </Link>
      <div className="flex flex-1 flex-col p-5">
        <Link
          href={`/blog/category/${slugify(fm.category)}/`}
          className="self-start rounded-full bg-violet-dim px-2.5 py-1 text-[0.6875rem] font-semibold uppercase tracking-wide text-violet"
        >
          {fm.category}
        </Link>
        <h3 className="mt-3 font-display text-[1.0625rem] font-bold leading-snug text-bright">
          <Link href={post.url} className="transition-colors group-hover:text-violet">
            {fm.title}
          </Link>
        </h3>
        <p className="mt-2 line-clamp-3 text-[0.9375rem] leading-relaxed text-muted">
          {fm.description}
        </p>
        <p className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 pt-1 text-[0.8125rem] text-muted">
          <time dateTime={dateAttr(fm.date)}>{formatDate(fm.date)}</time>
          <span aria-hidden="true">·</span>
          <span>{post.readingMinutes} min read</span>
        </p>
      </div>
    </article>
  );
}

export function PostGrid({ posts }: { posts: Post[] }) {
  return (
    <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
      {posts.map((p, i) => (
        <PostCard key={p.frontmatter.slug} post={p} eager={i < 3} />
      ))}
    </div>
  );
}
