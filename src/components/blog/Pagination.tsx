import Link from "next/link";

/** `/blog/` for page 1, `/blog/page/N/` after that — one canonical URL each. */
export function blogPageHref(page: number): string {
  return page <= 1 ? "/blog/" : `/blog/page/${page}/`;
}

export default function Pagination({ page, pages }: { page: number; pages: number }) {
  if (pages <= 1) return null;
  const numbers = Array.from({ length: pages }, (_, i) => i + 1);

  return (
    <nav aria-label="Pagination" className="mt-14 flex flex-wrap items-center justify-center gap-2">
      {page > 1 && (
        <Link
          href={blogPageHref(page - 1)}
          rel="prev"
          className="rounded-full border border-edge px-4 py-2 text-[0.875rem] font-medium text-dim transition-colors hover:text-bright"
        >
          Previous
        </Link>
      )}
      {numbers.map((n) =>
        n === page ? (
          <span
            key={n}
            aria-current="page"
            className="rounded-full bg-bright px-4 py-2 text-[0.875rem] font-semibold text-night"
          >
            {n}
          </span>
        ) : (
          <Link
            key={n}
            href={blogPageHref(n)}
            className="rounded-full border border-edge px-4 py-2 text-[0.875rem] font-medium text-dim transition-colors hover:text-bright"
          >
            {n}
          </Link>
        ),
      )}
      {page < pages && (
        <Link
          href={blogPageHref(page + 1)}
          rel="next"
          className="rounded-full border border-edge px-4 py-2 text-[0.875rem] font-medium text-dim transition-colors hover:text-bright"
        >
          Next
        </Link>
      )}
    </nav>
  );
}
