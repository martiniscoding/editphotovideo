import Link from "next/link";
import Footer from "./Footer";
import Wordmark from "./Wordmark";
import { COMING, GROUP_TONE, TOOLS } from "./videoTools";

/**
 * The tool picker at /video, built to match /photo exactly.
 *
 * Someone arriving from the landing page usually has one job in mind — crop
 * this, cut that — so the page opens on the jobs rather than on a canvas.
 * Every tile deep-links into the editor with that tool already selected, and
 * the header button goes straight to the editor for people who already know
 * what they want.
 */

const READY = TOOLS.filter((t) => t.href);

export default function VideoHub() {
  return (
    <>
      <header className="border-b border-edge bg-night">
        <div className="mx-auto flex h-16 w-full max-w-[1280px] items-center gap-3 px-5 sm:h-[72px] sm:gap-6 sm:px-8">
          <Link href="/" aria-label="editphotovideo.com home" className="shrink-0">
            <Wordmark collapse />
          </Link>
          <Link
            href="/video/edit/"
            className="ml-auto shrink-0 rounded-full bg-bright px-4 py-2.5 text-[0.9375rem] font-semibold text-night transition-transform hover:scale-[1.03] sm:px-5"
          >
            Open editor
          </Link>
        </div>
      </header>

      <main id="main" className="flex-1">
        <section className="border-b border-edge bg-slab">
          <div className="mx-auto w-full max-w-[1280px] px-5 py-14 sm:px-8 sm:py-20">
            <h1 className="max-w-[18ch] font-display text-[clamp(2.25rem,6vw,4rem)] font-extrabold leading-[1.02] tracking-[-0.035em] text-bright">
              Edit video
            </h1>
            <p className="mt-5 max-w-[62ch] text-[1.0625rem] leading-[1.65] text-dim">
              A full editor that runs on your own machine. Pick the one thing you came
              to do — every tool opens on your clip in the same timeline, so you can
              keep going afterwards.
            </p>
            <p className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-2 text-[0.875rem] text-muted">
              <span className="rounded-full bg-mint/15 px-3 py-1 font-semibold text-mint">
                {READY.length} tools ready
              </span>
              <span>Free, no sign-up, no watermark.</span>
              <span className="hidden text-muted/60 sm:inline">·</span>
              <span>Your footage never leaves your device.</span>
            </p>
          </div>
        </section>

        <section aria-labelledby="tools-heading">
          <div className="mx-auto w-full max-w-[1280px] px-5 py-16 sm:px-8 sm:py-20">
            <h2 id="tools-heading" className="sr-only">
              Video tools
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

            {/* Video is heavy in a way photos are not, and people have been
                burned by sites that upload a 2 GB file to a queue. Say plainly
                what this one does before they try it. */}
            <div className="mt-14 grid gap-4 rounded-[18px] bg-slab p-6 ring-1 ring-edge sm:grid-cols-3 sm:p-7">
              {[
                {
                  h: "Nothing is uploaded",
                  p: "Decoding, editing and encoding all happen in this tab. There is no server to upload to.",
                },
                {
                  h: "Full resolution out",
                  p: "Export at the size you started with, or larger. No watermark, no length cap, no sign-up.",
                },
                {
                  h: "Your file stays yours",
                  p: "Close the tab and it is gone. Your work is saved only on your own device.",
                },
              ].map((c) => (
                <div key={c.h}>
                  <h3 className="font-display text-[0.9375rem] font-bold tracking-[-0.01em] text-bright">
                    {c.h}
                  </h3>
                  <p className="mt-1.5 text-[0.875rem] leading-[1.6] text-muted">{c.p}</p>
                </div>
              ))}
            </div>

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
