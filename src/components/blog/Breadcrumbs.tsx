import Link from "next/link";
import type { Crumb } from "../../lib/jsonld";

/* The visible twin of the BreadcrumbList in the page's JSON-LD. Google wants
   the two to agree, and a reader landing from a search result wants to know
   where in the site they have arrived — so this is real navigation, not a
   decoration bolted on for the crawler. */
export default function Breadcrumbs({ crumbs }: { crumbs: Crumb[] }) {
  return (
    <nav aria-label="Breadcrumb" className="text-[0.8125rem] text-muted">
      <ol className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {crumbs.map((c, i) => {
          const last = i === crumbs.length - 1;
          return (
            <li key={c.path} className="flex items-center gap-2">
              {last ? (
                <span aria-current="page" className="text-dim">
                  {c.name}
                </span>
              ) : (
                <Link href={c.path} className="transition-colors hover:text-bright">
                  {c.name}
                </Link>
              )}
              {!last && (
                <span aria-hidden="true" className="text-edge-dash">
                  /
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
