"use client";

import Link from "next/link";
import { useRef, useState } from "react";

/**
 * What the product actually looks like, below the hero.
 *
 * These are screenshots, not the drawn mock-up that used to sit at the foot of
 * the hero. A drawing can promise anything; a screenshot is the only version
 * of this section that cannot drift away from the thing it describes.
 *
 * One frame, two editors, a toggle between them. Stacking them put the video
 * editor a screen and a half down from the heading, where it read as an
 * afterthought rather than as the other half of the same product — which is
 * the one thing this section exists to say. Both images are mounted at all
 * times and cross-faded, so the switch is instant rather than a fetch.
 *
 * The frame is held to 900px. Full-bleed, a dense editor screenshot stops
 * being a picture of the product and starts being a second page competing
 * with the first.
 */

type Editor = {
  id: "photo" | "video";
  /** The accessible name, and the visible label from sm up. */
  tab: string;
  /** What is left of it on a 320px screen, where the pair overflowed. */
  short: string;
  href: string;
  cta: string;
  blurb: string;
  src: string;
  w: number;
  h: number;
  alt: string;
  icon: React.ReactNode;
};

const S = {
  stroke: "currentColor",
  strokeWidth: 1.7,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  fill: "none",
};

const EDITORS: Editor[] = [
  {
    id: "photo",
    tab: "Photo editor",
    short: "Photo",
    href: "/photo/",
    cta: "Open the photo editor",
    blurb:
      "Crop, retouch, recolour and caption. Import a second photo and it sits beside the first on the same board, with its own edits.",
    src: "/photo-editor.jpg",
    w: 2240,
    h: 1097,
    alt:
      "The EPV photo editor: a photo open on the canvas with crop, retouch and text tools down the left, and retouch and colour controls on the right.",
    icon: (
      <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true">
        <path d="M2.6 6.6h3.1l1.4-2.1h6.2l1.4 2.1h3.1v9.1a1 1 0 0 1-1 1H3.6a1 1 0 0 1-1-1z" {...S} />
        <circle cx="10" cy="11" r="2.9" {...S} />
      </svg>
    ),
  },
  {
    id: "video",
    tab: "Video editor",
    short: "Video",
    href: "/video/edit/",
    cta: "Open the video editor",
    blurb:
      "A real timeline with video and audio tracks, overlays you can reframe to any aspect, and an export that goes to 4K without a watermark.",
    src: "/video-editor.jpg",
    w: 2240,
    h: 1101,
    alt:
      "The EPV video editor: a clip playing in the preview, transport controls beneath it, a track timeline along the bottom and overlay shape and size controls on the right.",
    icon: (
      <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true">
        <path d="M2.4 4.6h15.2v10.8H2.4zM6.2 4.6v10.8M13.8 4.6v10.8" {...S} />
      </svg>
    ),
  },
];

export default function InsideTheEditor() {
  const [active, setActive] = useState<Editor["id"]>("photo");
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  const current = EDITORS.find((e) => e.id === active) ?? EDITORS[0];

  /* Arrow keys move between tabs and take the selection with them, which is
     what a tablist is expected to do; without it the toggle is reachable by
     keyboard but not operable the way one is. */
  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const i = EDITORS.findIndex((x) => x.id === active);
    const next = EDITORS[(i + step + EDITORS.length) % EDITORS.length];
    setActive(next.id);
    tabs.current[EDITORS.indexOf(next)]?.focus();
  };

  return (
    <section id="inside" aria-labelledby="inside-heading" className="scroll-mt-28">
      {/* Narrower than the sections around it, and deliberately so: the
          container is sized to the frame, so the heading, the toggle and the
          screenshot share one left edge instead of leaving the frame floating
          in the middle of a 1280px column. */}
      <div className="mx-auto w-full max-w-[964px] px-5 py-20 sm:px-8 sm:py-24">
        <h2
          id="inside-heading"
          className="max-w-[26ch] font-display text-[clamp(2rem,4.6vw,3.25rem)] font-extrabold leading-[1.05] tracking-[-0.035em] text-bright"
        >
          Two editors, one browser tab.
        </h2>
        <p className="mt-4 max-w-[70ch] text-[1.0625rem] leading-[1.65] text-muted">
          Not a mock-up — this is what opens when you drop a file in. Nothing to
          install, nothing uploaded, no account between you and either of them.
        </p>

        <div className="mt-10">
          <div
            role="tablist"
            aria-label="Editors"
            onKeyDown={onKeyDown}
            className="mx-auto flex w-fit items-center gap-1 rounded-full bg-slab p-1 ring-1 ring-edge"
          >
            {EDITORS.map((e, i) => {
              const on = e.id === active;
              return (
                <button
                  key={e.id}
                  ref={(el) => {
                    tabs.current[i] = el;
                  }}
                  type="button"
                  role="tab"
                  id={`editor-tab-${e.id}`}
                  aria-selected={on}
                  aria-controls="editor-panel"
                  tabIndex={on ? 0 : -1}
                  onClick={() => setActive(e.id)}
                  // The visible label sheds a word on a phone; the accessible
                  // name keeps both, and the short form is contained in it, so
                  // "click Photo editor" still matches what is on screen.
                  aria-label={e.tab}
                  className={`inline-flex items-center gap-2 whitespace-nowrap rounded-full px-4 py-2 text-[0.9375rem] font-semibold transition-colors sm:px-5 sm:py-2.5 ${
                    on
                      ? "bg-bright text-night"
                      : "text-dim hover:bg-mist hover:text-bright"
                  }`}
                >
                  {e.icon}
                  {/* One flex item, not two: a bare text node beside a span
                      would take the row's gap and read "Photo   editor". */}
                  <span>
                    {e.short}
                    <span className="hidden sm:inline">{e.tab.slice(e.short.length)}</span>
                  </span>
                </button>
              );
            })}
          </div>

          {/* The frame: a dichroic hairline, a paper mat, then the screenshot.
              The rim is the three accents at low alpha — the same split light
              the palette came out of — which is what keeps a white app on a
              white page from floating edgeless. */}
          <div className="mt-8 rounded-[26px] bg-gradient-to-br from-coral/45 via-violet/40 to-mint/45 p-px shadow-[0_30px_70px_-34px_rgb(22_16_28/0.45)]">
            <div className="rounded-[25px] bg-paper p-1.5 sm:p-2">
              <div
                id="editor-panel"
                role="tabpanel"
                aria-labelledby={`editor-tab-${active}`}
                className="relative overflow-hidden rounded-[18px] bg-mist ring-1 ring-edge"
                /* One ratio for both, not the active one: the two shots differ
                   by four pixels of height, and letting the box follow the tab
                   makes the page twitch every time it is pressed. object-cover
                   absorbs the difference. */
                style={{ aspectRatio: "2240 / 1099" }}
              >
                {EDITORS.map((e) => (
                  // Both stay mounted so the toggle is instant; the one that
                  // is not showing is taken out of the accessibility tree
                  // rather than left as a second description of the section.
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img
                    key={e.id}
                    src={e.src}
                    alt={e.alt}
                    width={e.w}
                    height={e.h}
                    loading="lazy"
                    decoding="async"
                    aria-hidden={e.id !== active}
                    className={`absolute inset-0 h-full w-full object-cover object-top transition-opacity duration-300 ${
                      e.id === active ? "opacity-100" : "opacity-0"
                    }`}
                  />
                ))}
              </div>
            </div>
          </div>

          <div className="mt-7 flex flex-col items-center gap-5 sm:flex-row sm:items-center sm:justify-between">
            <p className="max-w-[62ch] text-center text-[1rem] leading-[1.6] text-muted sm:text-left">
              {current.blurb}
            </p>
            <Link
              href={current.href}
              className="shrink-0 whitespace-nowrap rounded-full bg-bright px-5 py-2.5 text-[0.9375rem] font-semibold text-night transition-colors hover:bg-dim"
            >
              {current.cta}
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
