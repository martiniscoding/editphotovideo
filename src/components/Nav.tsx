"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import Wordmark from "./Wordmark";

/* `route: true` is a real page; the rest are anchors on the landing page.
   Guides is a route, and it is the only link into /blog/ from the site chrome —
   without it the whole article subtree is an island that nothing points at. */
const LINKS = [
  { href: "#features", label: "Features", route: false },
  { href: "#how", label: "How it works", route: false },
  { href: "#pricing", label: "Pricing", route: false },
  { href: "/blog/", label: "Guides", route: true },
  { href: "#faq", label: "FAQ", route: false },
];

export default function Nav() {
  const [lifted, setLifted] = useState(false);

  useEffect(() => {
    const onScroll = () => setLifted(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <header
      className={`sticky top-0 z-50 border-b transition-colors duration-300 ${
        lifted ? "border-edge bg-night/90 backdrop-blur-md" : "border-transparent bg-night"
      }`}
    >
      {/* Gaps tighten between md and lg. The link row appears at md, and at
          768px the wordmark, five links and two CTA pills do not fit at the
          full spacing — the header overflowed by 31px even before Guides was
          added, and by 111px after. Both gaps relax again at lg, where there
          is room. */}
      <div className="mx-auto flex h-16 w-full max-w-[1280px] items-center gap-3 px-5 sm:h-[72px] sm:px-8 lg:gap-6">
        <Link href="/" aria-label="editphotovideo.com home" className="shrink-0">
          <Wordmark collapse />
        </Link>

        <nav aria-label="Main" className="mx-auto hidden md:block">
          <ul className="flex items-center gap-4 text-[0.875rem] lg:gap-8 lg:text-[0.9375rem]">
            {LINKS.map(({ href, label, route }) => (
              <li key={href}>
                {route ? (
                  <Link href={href} className="text-dim transition-colors hover:text-bright">
                    {label}
                  </Link>
                ) : (
                  <a href={href} className="text-dim transition-colors hover:text-bright">
                    {label}
                  </a>
                )}
              </li>
            ))}
          </ul>
        </nav>

        {/* Both editors are reachable from every page. Video is the heavier
            of the two, so it gets the quieter of the two pills rather than
            competing with photo for the same emphasis. */}
        <div className="ml-auto flex shrink-0 items-center gap-2 md:ml-0">
          <Link
            href="/video/edit/"
            className="rounded-full bg-slab px-4 py-2.5 text-[0.9375rem] font-semibold text-bright ring-1 ring-edge transition-colors hover:bg-slab-2 sm:px-5 md:px-4 lg:px-5"
          >
            Edit video
          </Link>
          <Link
            href="/photo"
            className="rounded-full bg-bright px-4 py-2.5 text-[0.9375rem] font-semibold text-night transition-transform hover:scale-[1.03] sm:px-5 md:px-4 lg:px-5"
          >
            Edit photos
          </Link>
        </div>
      </div>
    </header>
  );
}
