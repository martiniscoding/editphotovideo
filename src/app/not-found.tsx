import type { Metadata } from "next";
import Link from "next/link";
import Shell, { Container } from "../components/blog/Shell";

/* Under `output: "export"` this becomes out/404.html, which Cloudflare serves
   for any unmatched path. It is noindex because a 404 that gets indexed is a
   soft-404 in Search Console, and it offers real routes rather than a dead end
   so an arriving crawler still has somewhere to go. */
export const metadata: Metadata = {
  title: "Page not found",
  description: "That page does not exist. Here is where everything else lives.",
  robots: { index: false, follow: true },
};

const PLACES = [
  { href: "/photo/", label: "Photo tools", note: "Compress, convert, crop, remove a background" },
  { href: "/video/edit/", label: "Video editor", note: "Trim, join, caption, export without a watermark" },
  { href: "/blog/", label: "Guides", note: "Step-by-step walkthroughs for each tool" },
  { href: "/blog/archive/", label: "Archive", note: "Every guide in one list" },
];

export default function NotFound() {
  return (
    <Shell>
      <Container narrow>
        <div className="py-20 sm:py-28">
          <p className="font-display text-[0.8125rem] font-bold uppercase tracking-wide text-violet">
            404
          </p>
          <h1 className="mt-3 font-display text-[2.25rem] font-bold leading-[1.1] tracking-[-0.03em] text-bright sm:text-[2.75rem]">
            That page is not here
          </h1>
          <p className="mt-4 text-[1.0625rem] leading-relaxed text-muted">
            The link may be old, or the address may have a typo in it. Everything
            on the site is one click from here.
          </p>

          <ul className="mt-10 divide-y divide-edge border-y border-edge">
            {PLACES.map((p) => (
              <li key={p.href}>
                <Link href={p.href} className="group flex flex-col gap-1 py-5">
                  <span className="font-display text-[1.0625rem] font-bold text-bright transition-colors group-hover:text-violet">
                    {p.label}
                  </span>
                  <span className="text-[0.9375rem] text-muted">{p.note}</span>
                </Link>
              </li>
            ))}
          </ul>

          <Link
            href="/"
            className="mt-10 inline-flex rounded-full bg-bright px-5 py-2.5 text-[0.9375rem] font-semibold text-night transition-transform hover:scale-[1.03]"
          >
            Back to the home page
          </Link>
        </div>
      </Container>
    </Shell>
  );
}
