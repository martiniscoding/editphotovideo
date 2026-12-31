"use client";

import type { ReactNode } from "react";
import { useEffect, useRef } from "react";

/**
 * A scatter of little editing stickers across the hero, nudged by the pointer.
 *
 * A crop mark, a clapper, a palette, a waveform: the work itself, in the margins.
 * They are drawn in the same hand as the tool icons on /photo and /video —
 * 20px box, 1.8 stroke, round caps — and tinted with the same three tones that
 * grid uses, so the backdrop and the tool grid read as one set rather than as
 * decoration and content.
 *
 * Where they sit is the design. These are legible shapes, so unlike the
 * bubbles they replace they cannot sit behind the headline — an icon under
 * type gets read, and then there are two things to read. The field lives in
 * the gutters either side of the column and thins to the extreme edges on a
 * phone, where the column is the whole screen.
 *
 * Decorative, so the field is hidden from assistive technology and never takes
 * a pointer event.
 */

const S = {
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  fill: "none",
};

/* Drawn in a 20x20 box, the same as the tool icons, so they can be lifted
   between the two without redrawing. */
const GLYPHS: Record<string, ReactNode> = {
  crop: <path d="M5.5 1.5v13h13M1.5 5.5h13v13" {...S} />,
  scissors: (
    <>
      <circle cx="5" cy="15" r="2.3" {...S} />
      <circle cx="5" cy="5" r="2.3" {...S} />
      <path d="M7 13.6 16.5 3.6M7 6.4 16.5 16.4" {...S} />
    </>
  ),
  play: <path d="M6.8 4.8 15.2 10l-8.4 5.2z" fill="currentColor" strokeLinejoin="round" stroke="currentColor" strokeWidth="1.8" />,
  clapper: (
    <>
      <path d="M2.2 7.4h15.6v8.1a1.6 1.6 0 0 1-1.6 1.6H3.8a1.6 1.6 0 0 1-1.6-1.6z" {...S} />
      <path d="m2.6 7.4.8-3.6 14.4 1.5-.4 2.1M7.2 7.1l.6-3.3M12 7.5l.6-3.3" {...S} />
    </>
  ),
  sparkle: (
    <path
      d="M10 2.2c.95 4.05 2.8 5.9 6.85 6.85C12.8 10 10.95 11.85 10 15.9c-.95-4.05-2.8-5.9-6.85-6.85C7.2 8.1 9.05 6.25 10 2.2z"
      fill="currentColor"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
    />
  ),
  palette: (
    <>
      <path d="M10 2.6a7.4 7.4 0 0 0 0 14.8c1 0 1.7-.7 1.7-1.6 0-.4-.2-.8-.5-1.1-.3-.3-.5-.6-.5-1.1 0-.9.7-1.5 1.6-1.5h1.4a3.7 3.7 0 0 0 3.7-3.7c0-3.4-3.3-5.8-7.4-5.8z" {...S} />
      <circle cx="6.6" cy="9.6" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="8.9" cy="6.2" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="12.8" cy="6.5" r="1.1" fill="currentColor" stroke="none" />
    </>
  ),
  sliders: (
    <>
      <path d="M2.5 6.5h7.5M14.5 6.5h3M2.5 13.5h3M9.5 13.5h8" {...S} />
      <circle cx="12.3" cy="6.5" r="2.1" {...S} />
      <circle cx="7.3" cy="13.5" r="2.1" {...S} />
    </>
  ),
  layers: <path d="M10 2.4 2.4 6.6 10 10.8l7.6-4.2zM2.4 11.3 10 15.5l7.6-4.2" {...S} />,
  text: <path d="M4 4.6h12M10 4.6v10.8M7.4 15.4h5.2" {...S} />,
  camera: (
    <>
      <path d="M2.4 6.6h3.1l1.4-2.1h6.2l1.4 2.1h3.1v9.1a1 1 0 0 1-1 1H3.4a1 1 0 0 1-1-1z" {...S} />
      <circle cx="10" cy="11" r="3" {...S} />
    </>
  ),
  film: <path d="M2.4 4.4h15.2v11.2H2.4zM6.2 4.4v11.2M13.8 4.4v11.2M2.4 10h15.2" {...S} />,
  image: (
    <>
      <path d="M2.6 4.4h14.8v11.2H2.6z" {...S} />
      <circle cx="7" cy="8.1" r="1.4" {...S} />
      <path d="m3.2 14.2 4.2-4.3 3.1 3.1 2.4-2.2 3.6 3.4" {...S} />
    </>
  ),
  droplet: <path d="M10 2.4c0 0 5 5.5 5 8.7a5 5 0 0 1-10 0c0-3.2 5-8.7 5-8.7z" {...S} />,
  caption: <path d="M2.4 4.6h15.2v10.8H2.4zM5.4 9.2h4M12 9.2h2.6M5.4 12.2h2.6M10.6 12.2h4" {...S} />,
  waveform: <path d="M3 9.2v1.6M6.2 6.6v6.8M9.4 4.2v11.6M12.6 7.8v4.4M15.8 5.8v8.4" {...S} />,
};

/** Tinted by what the glyph is about: photo, video, or the making of it. */
const TONES = {
  photo: "bg-violet-dim text-violet",
  video: "bg-coral-dim text-coral",
  make: "bg-mint/25 text-mint",
} as const;

type Sticker = {
  /** Position in the hero, as a percentage of it. */
  x: number;
  y: number;
  /** Tile edge in px. The glyph is drawn at 60% of it. */
  size: number;
  glyph: keyof typeof GLYPHS;
  tone: keyof typeof TONES;
  /** Degrees of tilt, so the set reads as placed by hand, not printed. */
  rot: number;
  /** Pixels of pointer parallax at full deflection. */
  d: number;
  /** Seconds, and a negative offset so they do not bob in unison. */
  dur: number;
  delay: number;
  o: number;
  /** Which screens this one is for. A phone has no margins — the column is
   *  the whole width — so the wide field cannot simply be thinned for it: at
   *  390px every gutter position lands under the body copy. The two sets are
   *  therefore composed separately, and the phone set sits only in the bands
   *  that are genuinely clear: beside the centred headline, and in the gaps
   *  between the blocks. Left undefined, a sticker shows on both. */
  on?: "wide" | "phone";
};

const STICKERS: Sticker[] = [
  // Left gutter.
  { x: 2.5, y: 8, size: 42, glyph: "crop", tone: "photo", rot: -9, d: 16, dur: 17, delay: -2, o: 0.95, on: "wide" },
  { x: 12, y: 3.5, size: 30, glyph: "sparkle", tone: "make", rot: 12, d: 10, dur: 22, delay: -9, o: 0.9, on: "wide" },
  { x: 7.5, y: 19, size: 34, glyph: "play", tone: "video", rot: 7, d: 12, dur: 20, delay: -5, o: 0.92, on: "wide" },
  { x: 1.5, y: 31, size: 48, glyph: "camera", tone: "photo", rot: -6, d: 19, dur: 16, delay: -12, o: 1, on: "wide" },
  { x: 12.5, y: 41, size: 30, glyph: "palette", tone: "make", rot: 14, d: 11, dur: 23, delay: -3, o: 0.88, on: "wide" },
  { x: 4, y: 52, size: 38, glyph: "scissors", tone: "video", rot: -12, d: 14, dur: 18, delay: -7, o: 0.95, on: "wide" },
  { x: 14.5, y: 60, size: 28, glyph: "droplet", tone: "photo", rot: 8, d: 10, dur: 24, delay: -14, o: 0.85, on: "wide" },
  { x: 2, y: 68, size: 34, glyph: "layers", tone: "make", rot: -5, d: 13, dur: 21, delay: -6, o: 0.9, on: "wide" },
  { x: 11, y: 78, size: 30, glyph: "caption", tone: "video", rot: 10, d: 11, dur: 19, delay: -10, o: 0.88, on: "wide" },
  { x: 4.5, y: 88, size: 40, glyph: "film", tone: "video", rot: -8, d: 15, dur: 17, delay: -4, o: 0.92, on: "wide" },
  { x: 16, y: 88, size: 26, glyph: "text", tone: "make", rot: 13, d: 9, dur: 25, delay: -13, o: 0.82, on: "wide" },

  // Right gutter.
  { x: 91, y: 6, size: 38, glyph: "clapper", tone: "video", rot: 9, d: 14, dur: 18, delay: -4, o: 0.95, on: "wide" },
  { x: 80, y: 14, size: 28, glyph: "text", tone: "make", rot: -11, d: 10, dur: 25, delay: -11, o: 0.85, on: "wide" },
  { x: 93, y: 23, size: 32, glyph: "sliders", tone: "photo", rot: 6, d: 12, dur: 22, delay: -2, o: 0.9, on: "wide" },
  { x: 84, y: 34, size: 46, glyph: "sparkle", tone: "make", rot: -8, d: 18, dur: 16, delay: -8, o: 0.98, on: "wide" },
  { x: 92.5, y: 44, size: 30, glyph: "image", tone: "photo", rot: 13, d: 11, dur: 24, delay: -13, o: 0.88, on: "wide" },
  { x: 79, y: 54, size: 34, glyph: "caption", tone: "photo", rot: -7, d: 13, dur: 20, delay: -5, o: 0.9, on: "wide" },
  { x: 89, y: 63, size: 28, glyph: "waveform", tone: "make", rot: 10, d: 10, dur: 23, delay: -9, o: 0.85, on: "wide" },
  { x: 93, y: 75, size: 38, glyph: "crop", tone: "video", rot: -10, d: 14, dur: 17, delay: -3, o: 0.92, on: "wide" },
  { x: 81, y: 84, size: 30, glyph: "droplet", tone: "photo", rot: 5, d: 11, dur: 21, delay: -15, o: 0.88, on: "wide" },
  { x: 91, y: 92, size: 34, glyph: "layers", tone: "photo", rot: -6, d: 13, dur: 19, delay: -7, o: 0.9, on: "wide" },
  // Phone only. Six, in the bands a 390px column leaves open: either side of
  // the centred headline, the gap under the buttons, and the run below the
  // tool pills.
  { x: -1, y: 19, size: 26, glyph: "crop", tone: "photo", rot: -8, d: 10, dur: 18, delay: -2, o: 0.9, on: "phone" },
  { x: 90, y: 26, size: 24, glyph: "play", tone: "video", rot: 9, d: 9, dur: 21, delay: -7, o: 0.88, on: "phone" },
  { x: 7, y: 61, size: 26, glyph: "sparkle", tone: "make", rot: 12, d: 10, dur: 23, delay: -11, o: 0.85, on: "phone" },
  { x: 79, y: 61, size: 24, glyph: "clapper", tone: "video", rot: -10, d: 9, dur: 19, delay: -4, o: 0.88, on: "phone" },
  { x: 3, y: 95, size: 28, glyph: "camera", tone: "photo", rot: 7, d: 11, dur: 20, delay: -14, o: 0.9, on: "phone" },
  { x: 85, y: 95, size: 24, glyph: "palette", tone: "make", rot: -6, d: 9, dur: 24, delay: -9, o: 0.85, on: "phone" },
];

export default function HeroStickers() {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // No pointer to follow on a touch screen, and nothing should chase the
    // cursor for someone who has asked for less movement. Both leave --px and
    // --py at 0, which is the composed position.
    if (
      !window.matchMedia("(pointer: fine)").matches ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }

    let tx = 0;
    let ty = 0;
    let x = 0;
    let y = 0;
    let frame = 0;
    let running = false;

    const tick = () => {
      x += (tx - x) * 0.085;
      y += (ty - y) * 0.085;
      el.style.setProperty("--px", x.toFixed(4));
      el.style.setProperty("--py", y.toFixed(4));
      // Stop the loop once it has caught up, rather than burning a frame a
      // tick for as long as the page is open.
      if (Math.abs(tx - x) > 0.0005 || Math.abs(ty - y) > 0.0005) {
        frame = requestAnimationFrame(tick);
      } else {
        running = false;
      }
    };

    const onMove = (e: PointerEvent) => {
      tx = (e.clientX / window.innerWidth) * 2 - 1;
      ty = (e.clientY / window.innerHeight) * 2 - 1;
      if (!running) {
        running = true;
        frame = requestAnimationFrame(tick);
      }
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <div
      ref={ref}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden"
    >
      {STICKERS.map((s) => {
        const glyph = Math.round(s.size * 0.6);
        return (
          <span
            key={`${s.x}-${s.y}`}
            className={`epv-float-depth absolute block ${
              s.on === "wide" ? "hidden sm:block" : s.on === "phone" ? "sm:hidden" : ""
            }`}
            style={{
              left: `${s.x}%`,
              top: `${s.y}%`,
              opacity: s.o,
              // Consumed by .epv-float-depth.
              ["--d" as string]: s.d,
            }}
          >
            <span
              className="epv-float-bob block"
              style={{ animationDuration: `${s.dur}s`, animationDelay: `${s.delay}s` }}
            >
              {/* The white ring is the sticker's die-cut edge: it only shows
                  against the shadow, which is what lifts the tile off the
                  paper rather than printing it onto it. */}
              <span
                className={`grid place-items-center rounded-[32%] shadow-[0_3px_10px_-4px_rgb(22_16_28/0.3)] ring-[1.5px] ring-white ${TONES[s.tone]}`}
                style={{
                  width: s.size,
                  height: s.size,
                  transform: `rotate(${s.rot}deg)`,
                }}
              >
                <svg width={glyph} height={glyph} viewBox="0 0 20 20" aria-hidden="true">
                  {GLYPHS[s.glyph]}
                </svg>
              </span>
            </span>
          </span>
        );
      })}
    </div>
  );
}
