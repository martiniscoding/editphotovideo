import Link from "next/link";
import Footer from "./Footer";
import Wordmark from "./Wordmark";
import { COMING, GROUP_TONE, TOOLS } from "./photoTools";

/**
 * The tool picker at /photo.
 *
 * Someone arriving from the landing page usually has one job in mind — crop
 * this, blur that — so the page opens on the jobs rather than on a canvas.
 * Every tile deep-links into the editor with that tool already selected.
 */

const READY = TOOLS.filter((t) => t.href);

export default function ToolHub() {
  return (
    <>
      <header className="border-b border-edge bg-night">
        <div className="mx-auto flex h-16 w-full max-w-[1280px] items-center gap-3 px-5 sm:h-[72px] sm:gap-6 sm:px-8">
          <Link href="/" aria-label="editphotovideo.com home" className="shrink-0">
            <Wordmark collapse />
          </Link>
          <Link
            href="/photo/edit/"
            className="ml-auto shrink-0 rounded-full bg-bright px-4 py-2.5 text-[0.9375rem] font-semibold text-night transition-transform hover:scale-[1.03] sm:px-5"
          >
            Open editor
          </Link>
        </div>
      </header>

      <main id="main" className="flex-1">
        {/* The strip. Full-bleed so it reads as the masthead of the section. */}
        <section className="border-b border-edge bg-slab">
          <div className="mx-auto w-full max-w-[1280px] px-5 py-14 sm:px-8 sm:py-20">
            <h1 className="max-w-[18ch] font-display text-[clamp(2.25rem,6vw,4rem)] font-extrabold leading-[1.02] tracking-[-0.035em] text-bright">
              Edit photos
            </h1>
            <p className="mt-5 max-w-[62ch] text-[1.0625rem] leading-[1.65] text-dim">
              Pick the one thing you came to do. Every tool opens on your photo in the
              same editor, so you can keep going afterwards.
            </p>
            <p className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-2 text-[0.875rem] text-muted">
              <span className="rounded-full bg-mint/15 px-3 py-1 font-semibold text-mint">
                {READY.length} tools ready
              </span>
              <span>Free, no sign-up, no watermark.</span>
              {/* The line wraps on a phone, leaving the separator dangling. */}
              <span className="hidden text-muted/60 sm:inline">·</span>
              <span>Your photos never leave your device.</span>
            </p>
            {/*
              Every site in this category makes this claim, and some of them
              are lying, so a visitor has no way to tell us apart by reading.
              The one thing that does separate us is that ours survives being
              checked -- opening a photo and working on it issues no network
              request at all, which anyone can see for themselves in a few
              seconds. Measured, not assumed: page load fetches this site's
              own files and nothing else, and editing fetches nothing.
            */}
            <p className="mt-3 max-w-[52ch] text-[0.875rem] leading-[1.6] text-muted">
              You do not have to take that on trust. Open your browser&rsquo;s
              developer tools, switch to the Network tab, and edit a photo.
              Nothing is sent. There is nothing to send it to.
            </p>
          </div>
        </section>

        <section aria-labelledby="tools-heading">
          <div className="mx-auto w-full max-w-[1280px] px-5 py-16 sm:px-8 sm:py-20">
            <h2 id="tools-heading" className="sr-only">
              Photo tools
            </h2>

            <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {READY.map((t) => {
                const tone = GROUP_TONE[t.group];
                return (
                  <li key={t.id}>
                    <Link
                      href={t.href as string}
                      className={`group flex h-full items-start gap-4 rounded-[18px] bg-slab p-5 ring-1 ring-edge transition-colors hover:bg-slab-2 ${tone.ring}`}
                    >
                      <span
                        className={`grid h-11 w-11 shrink-0 place-items-center rounded-[12px] ${tone.tile}`}
                      >
                        {t.icon}
                      </span>
                      <span className="min-w-0">
                        <span className="block font-display text-[1.0625rem] font-bold tracking-[-0.01em] text-bright">
                          {t.name}
                        </span>
                        <span className="mt-1.5 block text-[0.875rem] leading-[1.6] text-muted">
                          {t.blurb}
                        </span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>

            <div className="mt-14 border-t border-edge pt-8">
              <h2 className="font-display text-[1.125rem] font-bold tracking-[-0.015em] text-bright">
                Being built next
              </h2>
              <p className="mt-2 max-w-[62ch] text-[0.9375rem] leading-[1.6] text-muted">
                The work behind these is done and tested; they are waiting on a screen.
              </p>
              <ul className="mt-5 flex flex-wrap gap-2">
                {COMING.map((name) => (
                  <li
                    key={name}
                    className="rounded-full bg-slab px-3.5 py-1.5 text-[0.875rem] text-dim ring-1 ring-edge"
                  >
                    {name}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>
      </main>

      <Footer />
    </>
  );
}
