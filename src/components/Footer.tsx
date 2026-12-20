import Link from "next/link";
import Wordmark from "./Wordmark";

const EDITORS = [
  { href: "/photo", label: "Photo editor", route: true },
  { href: "/video", label: "Video editor", route: true },
  { href: "#features", label: "Features", route: false },
  { href: "#how", label: "How it works", route: false },
];

const PROMISE = [
  "Free forever, with no paid tier",
  "No account and no sign-up",
  "No watermark on anything you export",
  "Nothing uploaded to a server",
];

export default function Footer() {
  return (
    <footer className="border-t border-edge">
      <div className="mx-auto w-full max-w-[1280px] px-5 py-14 sm:px-8 sm:py-16">
        <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-[1.5fr_1fr_1fr]">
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
