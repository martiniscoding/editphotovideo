import Link from "next/link";
import type { Term } from "../../lib/content";

/* Flat, visible taxonomy links. Every category and the archive are one click
   from the blog index, which keeps every article within two clicks of any
   entry point — the crawl-depth target this whole section is built around. */
export default function CategoryNav({
  terms,
  activeSlug,
  base,
  label,
}: {
  terms: Term[];
  activeSlug?: string;
  base: "category" | "tag";
  label: string;
}) {
  if (terms.length === 0) return null;
  return (
    <nav aria-label={label} className="mt-8">
      <ul className="flex flex-wrap gap-2">
        <li>
          <Link
            href="/blog/"
            className={`inline-flex rounded-full px-3.5 py-2 text-[0.875rem] font-medium transition-colors ${
              activeSlug === undefined
                ? "bg-bright text-night"
                : "border border-edge text-dim hover:text-bright"
            }`}
          >
            All
          </Link>
        </li>
        {terms.map((t) => (
          <li key={t.slug}>
            <Link
              href={`/blog/${base}/${t.slug}/`}
              className={`inline-flex rounded-full px-3.5 py-2 text-[0.875rem] font-medium transition-colors ${
                activeSlug === t.slug
                  ? "bg-bright text-night"
                  : "border border-edge text-dim hover:text-bright"
              }`}
            >
              {t.label}
              <span className="ml-1.5 text-muted">{t.count}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
