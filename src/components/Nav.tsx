"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import Wordmark from "./Wordmark";


/* All three are anchors on this page. /blog/ is reached from the footer's
   guides column, which is on every page — check-links asserts that edge, so
   dropping Guides from here does not orphan the article subtree. */
const LINKS = [
  { href: "#features", label: "Features", free: false },
  { href: "#how", label: "How it works", free: false },
  { href: "#pricing", label: "Pricing", free: true },
];

/**
 * A pill that floats clear of the top edge, over the hero's own backdrop.
 *
 * It is `fixed` rather than `sticky` on purpose: sticky keeps its space in the
 * flow, which would open a white band above the hero and leave the pill
 * sitting on nothing. Fixed lets the lamp, the halftone and the stickers run
 * underneath it, so the bar reads as an object resting on the hero rather than
 * as chrome bolted to the window. The hero pays for that with its own top
 * padding, below.
 *
 * It is also sized to its contents (`w-fit`) instead of spanning the page, so
 * its length is set by what is in it — which is why what goes in it is kept
 * short.
 */
export default function Nav() {
  const [lifted, setLifted] = useState(false);

  useEffect(() => {
    const onScroll = () => setLifted(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    /* The band spans the window so the pill can centre in it, but only the
       pill itself takes a pointer — the hero's buttons reach to within a few
       pixels of this on a short screen. */
    <header className="pointer-events-none fixed inset-x-0 top-0 z-50 px-3 pt-3 sm:px-5 sm:pt-5">
      <div
        className={`pointer-events-auto mx-auto flex w-fit max-w-full items-center gap-2 rounded-full bg-night/80 px-2 py-2 ring-1 backdrop-blur-xl transition-[box-shadow,background-color,border-color] duration-300 sm:gap-3 lg:gap-5 ${
          lifted
            ? "bg-night/92 shadow-[0_10px_34px_-14px_rgb(22_16_28/0.3)] ring-edge"
            : "shadow-[0_2px_10px_-6px_rgb(22_16_28/0.22)] ring-edge/70"
        }`}
      >
        <Link
          href="/"
          aria-label="editphotovideo.com home"
          className="shrink-0 rounded-full pl-1 pr-1 sm:pr-2"
        >
          {/* No domain text in the bar. The pill is the one element here whose
              width is the design, and "editphotovideo.com" is 150px of it —
              said again in the headline, the footer and the address bar. */}
          <Wordmark domain={false} collapse />
        </Link>

        {/* Four, and they are the questions people actually arrive with:
            what does it do, how does it work, what does it cost, where do I
            learn more. The six-link version crowded a bar whose whole point
            is its length, and FAQ lost the cut because the footer indexes it
            and it answers nobody's first question. */}
        <nav aria-label="Main" className="hidden md:block">
          <ul className="flex items-center gap-4 text-[0.875rem] lg:gap-6 lg:text-[0.9375rem]">
            {LINKS.map(({ href, label, free }) => (
              <li key={href}>
                <a
                  href={href}
                  className="inline-flex items-center whitespace-nowrap text-dim transition-colors hover:text-bright"
                >
                  {label}
                  {/* The price is the pitch, so it is said in the bar rather
                      than waiting behind a click. Mint is this palette's
                      settled-and-done colour, and the deep tone is the one
                      that clears 4.5:1 at this size. */}
                  {free ? (
                    <span className="ml-1.5 rounded-full bg-mint/12 px-1.5 py-0.5 text-[0.6875rem] font-bold text-mint-deep">
                      Free
                    </span>
                  ) : null}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        {/* Both editors, cut to the same pill: same radius, padding, weight
            and hover. Only the fill separates them, which is the one thing
            that should differ — photo is where most people are going. */}
        <div className="flex shrink-0 items-center gap-2">
          <Link
            href="/video/edit/"
            className="whitespace-nowrap rounded-full bg-slab px-3.5 py-2 text-[0.875rem] font-semibold text-bright ring-1 ring-edge transition-colors hover:bg-mist sm:px-5 sm:py-2.5 sm:text-[0.9375rem]"
          >
            Edit video
          </Link>
          <Link
            href="/photo/"
            className="whitespace-nowrap rounded-full bg-bright px-3.5 py-2 text-[0.875rem] font-semibold text-night transition-colors hover:bg-dim sm:px-5 sm:py-2.5 sm:text-[0.9375rem]"
          >
            Edit photos
          </Link>
        </div>
      </div>
    </header>
  );
}
