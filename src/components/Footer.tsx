import Link from "next/link";
import Wordmark from "./Wordmark";
import { getCategories } from "../lib/content";

/* Trailing slashes are not cosmetic here: next.config sets
   `trailingSlash: true`, so "/photo" is a 308 to "/photo/". These two links
   sit in the footer of every page on the site, which made them the most
   repeated redirect hop we shipped. */
const EDITORS = [
  { href: "/photo/", label: "Photo editor", route: true },
  { href: "/video/", label: "Video editor", route: true },
  { href: "#features", label: "Features", route: false },
  { href: "#how", label: "How it works", route: false },
];

const PROMISE = [
  "Free forever, with no paid tier",
  "No account and no sign-up",
  "No watermark on anything you export",
  "Nothing uploaded to a server",
];

/* Footer is a Server Component and is rendered by the landing page, both tool
   hubs and the blog shell, which makes it the one place a link reaches every
   page on the site. The guides column is what stops /blog/ being an island
   that only the sitemap knows about. */
export default function Footer() {
  const categories = getCategories();

  return (
    <footer className="border-t border-edge">
      <div className="mx-auto w-full max-w-[1280px] px-5 py-14 sm:px-8 sm:py-16">
        <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-[1.5fr_1fr_1fr_1fr]">
          <div>
            <Wordmark />
            <p className="mt-5 max-w-[34ch] text-[0.9375rem] leading-[1.65] text-muted">
              A free photo and video editor that runs entirely in your browser. Your files
              stay on your device, start to finish.
            </p>
          </div>

          <nav aria-labelledby="footer-editors">
            <h2 id="footer-editors" className="font-display text-[0.9375rem] font-bold text-bright">
              Editors
            </h2>
            <ul className="mt-4 space-y-3 text-[0.9375rem] text-muted">
              {EDITORS.map(({ href, label, route }) => (
                <li key={href}>
                  {route ? (
                    <Link href={href} className="transition-colors hover:text-bright">
                      {label}
                    </Link>
                  ) : (
                    <a href={href} className="transition-colors hover:text-bright">
                      {label}
                    </a>
                  )}
                </li>
              ))}
            </ul>
          </nav>

          <nav aria-labelledby="footer-guides">
            <h2 id="footer-guides" className="font-display text-[0.9375rem] font-bold text-bright">
              Guides
            </h2>
            <ul className="mt-4 space-y-3 text-[0.9375rem] text-muted">
              <li>
                <Link href="/blog/" className="transition-colors hover:text-bright">
                  All guides
                </Link>
              </li>
              {categories.map((c) => (
                <li key={c.slug}>
                  <Link
                    href={`/blog/category/${c.slug}/`}
                    className="transition-colors hover:text-bright"
                  >
                    {c.label}
                  </Link>
                </li>
              ))}
              <li>
                <Link href="/blog/archive/" className="transition-colors hover:text-bright">
                  Archive
                </Link>
              </li>
            </ul>
          </nav>

          <div>
            <h2 className="font-display text-[0.9375rem] font-bold text-bright">The promise</h2>
            <ul className="mt-4 space-y-3 text-[0.9375rem] text-muted">
              {PROMISE.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </div>
        </div>

        <div className="mt-12 flex flex-col gap-2 border-t border-edge pt-7 text-[0.8125rem] text-muted sm:flex-row sm:items-center sm:justify-between">
          <p>&copy; {new Date().getFullYear()} EPV</p>
          <p>Built to run on your device.</p>
        </div>
      </div>
    </footer>
  );
}
