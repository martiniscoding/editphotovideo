"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import Wordmark from "./Wordmark";

const LINKS = [
  { href: "#features", label: "Features" },
  { href: "#how", label: "How it works" },
  { href: "#pricing", label: "Pricing" },
  { href: "#faq", label: "FAQ" },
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
      <div className="mx-auto flex h-16 w-full max-w-[1280px] items-center gap-6 px-5 sm:h-[72px] sm:px-8">
        <Link href="/" aria-label="editphotovideo.com home" className="shrink-0">
          <Wordmark />
        </Link>

        <nav aria-label="Main" className="mx-auto hidden md:block">
          <ul className="flex items-center gap-8 text-[0.9375rem]">
            {LINKS.map(({ href, label }) => (
              <li key={href}>
                <a href={href} className="text-dim transition-colors hover:text-bright">
                  {label}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <Link
          href="/photo"
          className="ml-auto shrink-0 rounded-full bg-bright px-5 py-2.5 text-[0.9375rem] font-semibold text-night transition-transform hover:scale-[1.03] md:ml-0"
        >
          Edit photos
        </Link>
      </div>
    </header>
  );
}
