import Link from "next/link";
import type { Post } from "../../lib/content";
import type { Author } from "../../content/authors";
import type { FaqItem, HowTo } from "../../lib/content";
import { formatDate, dateAttr } from "../../lib/format";

/* Byline. The link to the author page is the human half of the E-E-A-T
   claim the Person node makes in JSON-LD; both have to exist or neither
   counts for much. */
export function Byline({
  author,
  date,
  updated,
  readingMinutes,
}: {
  author: Author;
  date: string;
  updated?: string;
  readingMinutes: number;
}) {
  return (
    <div className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-2 text-[0.875rem] text-muted">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={author.avatar}
        alt=""
        width={36}
        height={36}
        className="h-9 w-9 rounded-full border border-edge bg-slab"
      />
      <span>
        By{" "}
        <Link
          href={`/authors/${author.slug}/`}
          rel="author"
          className="font-semibold text-dim underline-offset-4 hover:text-violet hover:underline"
        >
          {author.name}
        </Link>
      </span>
      <span aria-hidden="true">·</span>
      <span>
        Published{" "}
        <time dateTime={dateAttr(date)}>{formatDate(date)}</time>
      </span>
      {updated && (
        <>
          <span aria-hidden="true">·</span>
          <span>
            Updated{" "}
            <time dateTime={dateAttr(updated)}>{formatDate(updated)}</time>
          </span>
        </>
      )}
      <span aria-hidden="true">·</span>
      <span>{readingMinutes} min read</span>
    </div>
  );
}

/* The visible HowTo.

   The HowTo JSON-LD used to describe five steps that appeared nowhere on the
   page, with each step's `url` pointing at #1..#5 — anchors that did not
   exist. Markup contradicting the visible page is a manual-action risk, and
   the steps are genuinely useful at the top of a how-to article, so the fix is
   to render them rather than to drop the schema. The `id` on each <li> is what
   makes the step URLs in the structured data resolve. */
export function HowToSteps({ howTo }: { howTo: HowTo }) {
  return (
    <section
      aria-labelledby="howto-heading"
      className="my-10 rounded-2xl border border-edge bg-slab p-6 sm:p-7"
    >
      <h2
        id="howto-heading"
        className="font-display text-[0.75rem] font-bold uppercase tracking-wide text-violet"
      >
        Quick steps
      </h2>
      <p className="mt-2 font-display text-xl font-bold leading-snug text-bright">
        {howTo.name}
      </p>
      <ol className="mt-5 space-y-4">
        {howTo.steps.map((step, i) => (
          <li key={step.name} id={String(i + 1)} className="flex gap-4 scroll-mt-24">
            <span
              aria-hidden="true"
              className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-bright text-[0.8125rem] font-bold text-night"
            >
              {i + 1}
            </span>
            <div>
              <p className="font-display text-[1rem] font-bold leading-snug text-bright">
                {step.name}
              </p>
              <p className="mt-1 text-[0.9375rem] leading-relaxed text-muted">{step.text}</p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

/* The visible FAQ. It mirrors the FAQPage JSON-LD word for word — Google
   drops rich results for an FAQ that only exists in the markup. */
export function FaqSection({ faq }: { faq: FaqItem[] }) {
  return (
    <section aria-labelledby="faq-heading" className="mt-14 border-t border-edge pt-10">
      <h2 id="faq-heading" className="font-display text-2xl font-bold text-bright">
        Questions people also ask
      </h2>
      <div className="mt-6 space-y-3">
        {faq.map(({ q, a }) => (
          <details key={q} className="epv-faq rounded-2xl border border-edge bg-slab px-5">
            <summary className="cursor-pointer list-none py-4 font-display text-[1.0625rem] font-bold text-bright">
              {q}
            </summary>
            <p className="pb-5 text-[0.9375rem] leading-relaxed text-muted">{a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

export function RelatedPosts({ posts }: { posts: Post[] }) {
  if (posts.length === 0) return null;
  return (
    <section aria-labelledby="related-heading" className="mt-14 border-t border-edge pt-10">
      <h2 id="related-heading" className="font-display text-2xl font-bold text-bright">
        Keep reading
      </h2>
      <ul className="mt-6 grid gap-4 sm:grid-cols-2">
        {posts.map((p) => (
          <li key={p.frontmatter.slug}>
            <Link
              href={p.url}
              className="block h-full rounded-2xl border border-edge bg-slab p-5 transition-colors hover:border-edge-dash"
            >
              <span className="font-display text-[1rem] font-bold leading-snug text-bright">
                {p.frontmatter.title}
              </span>
              <span className="mt-2 block text-[0.875rem] leading-relaxed text-muted">
                {p.frontmatter.description}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function PrevNext({ prev, next }: { prev?: Post; next?: Post }) {
  if (!prev && !next) return null;
  return (
    <nav
      aria-label="More articles"
      className="mt-12 grid gap-4 border-t border-edge pt-8 sm:grid-cols-2"
    >
      {prev ? (
        <Link
          href={prev.url}
          rel="prev"
          className="rounded-2xl border border-edge p-5 transition-colors hover:border-edge-dash"
        >
          <span className="text-[0.75rem] font-semibold uppercase tracking-wide text-muted">
            Previous
          </span>
          <span className="mt-1.5 block font-display font-bold leading-snug text-bright">
            {prev.frontmatter.title}
          </span>
        </Link>
      ) : (
        <span />
      )}
      {next && (
        <Link
          href={next.url}
          rel="next"
          className="rounded-2xl border border-edge p-5 text-right transition-colors hover:border-edge-dash sm:col-start-2"
        >
          <span className="text-[0.75rem] font-semibold uppercase tracking-wide text-muted">
            Next
          </span>
          <span className="mt-1.5 block font-display font-bold leading-snug text-bright">
            {next.frontmatter.title}
          </span>
        </Link>
      )}
    </nav>
  );
}
