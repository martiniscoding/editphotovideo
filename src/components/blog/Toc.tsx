import type { TocEntry } from "../../lib/toc";

/* Static anchor list. No scroll-spy: highlighting the current heading would
   mean an IntersectionObserver and a client component on every article, and
   the article page is the one place on this site where Core Web Vitals are
   the ranking signal. The ids come from the same slugger rehype-slug used. */
export default function Toc({ entries }: { entries: TocEntry[] }) {
  if (entries.length < 3) return null;

  return (
    <nav aria-labelledby="toc-heading" className="rounded-2xl border border-edge bg-slab p-5">
      <h2
        id="toc-heading"
        className="font-display text-[0.8125rem] font-bold uppercase tracking-wide text-muted"
      >
        On this page
      </h2>
      <ol className="mt-3 space-y-2 text-[0.9375rem]">
        {entries.map((e) => (
          <li key={e.id} className={e.depth === 3 ? "pl-4" : undefined}>
            <a
              href={`#${e.id}`}
              className="text-dim underline-offset-4 transition-colors hover:text-violet hover:underline"
            >
              {e.text}
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}
