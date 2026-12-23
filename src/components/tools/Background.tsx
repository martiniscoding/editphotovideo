"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  guessBackdrop,
  keyBackdrop,
  paintAlpha,
  replaceBackdrop,
  type Alpha,
  type Backing,
  type BackdropGuess,
  type KeyOptions,
  type Rgb,
} from "../../editor/backdrop";
import { encode } from "../../editor/encode";
import type { Point } from "../../editor/types";
import {
  Button,
  Chips,
  DropZone,
  Note,
  Ok,
  Panel,
  Row,
  Slider,
  ToolPage,
  Warn,
  bytes,
  decode,
  download,
  imageData,
  stem,
} from "./ToolShell";

/**
 * Remove or replace a photo's backdrop.
 *
 * This page sits on top of src/editor/backdrop.ts, which keys out a FLAT
 * backdrop with arithmetic. It is not a segmentation model and it never
 * pretends to be one. Most of the code below exists to stop the page handing
 * back a confidently wrong cut-out, because `backdrop.ts`'s own
 * confidence/busy signal does not catch its worst failures:
 *
 *  - a gradient or unevenly lit wall keys at confidence 1.00 (measured: a
 *    252 -> 228 vertical ramp reports confidence 1.000, busy false, and the
 *    narrow/wide border samples agree to within 0 of 255 in every channel),
 *  - a subject the same colour as the wall that runs off the frame edge gets
 *    flood-filled away with full confidence,
 *  - low separation (navy on near-black) erases the subject entirely, again
 *    at confidence 1.00.
 *
 * So there are two extra honesty passes here. Before keying we measure how
 * flat the border really is; after keying we measure how much of the photo
 * and how much of the middle of the frame survived. Everything that fires
 * points the person at the repair brush, which is the actual escape hatch.
 */

/* ----------------------------------------------------------------- types -- */

type Loaded = {
  name: string;
  width: number;
  height: number;
  /** Display size of the preview canvas. The matte is always full resolution. */
  pw: number;
  ph: number;
  /** preview px per image px */
  scale: number;
  guess: BackdropGuess;
  /** The honesty check: how far the narrow and wide border samples disagree. */
  drift: number;
  /** How far the four border strips disagree with each other, 0..441 in RGB. */
  spread: number;
  megapixels: number;
};

type Stats = {
  /** Share of the photo kept as subject, 0..1. */
  kept: number;
  /** Share of the central half of the frame that was erased, 0..1. */
  centreErased: number;
};

type Tool = "restore" | "erase" | "pick";
type BackingKind = "transparent" | "color" | "blur";

/* ------------------------------------------------------------- constants -- */

/**
 * Thresholds, all measured rather than guessed (see the report in the PR):
 *  - a flat white wall with ±6 of sensor noise and JPEG at q78 scores a border
 *    spread of 0.08 and a drift of 0.00,
 *  - the softest gradient that still visibly breaks keying (252 -> 228) scores
 *    a spread of 38.9 — and a drift of 0.0, which is exactly why the drift
 *    check alone is not enough,
 *  - a corner hot-spot scores 51.2.
 * 10 sits far above real noise and far below any real unevenness.
 */
const SPREAD_NOT_FLAT = 10;
const DRIFT_NOT_FLAT = 6;

/** Below this share kept, the key ate the subject rather than the backdrop. */
const KEPT_TOO_LITTLE = 0.02;
/** Above this share of the middle of the frame erased, same story. */
const CENTRE_ERASED_SUSPECT = 0.7;

/** Longest edge of the on-screen preview. The matte stays full resolution. */
const PREVIEW_MAX = 1000;

const BACKING_PRESETS: ReadonlyArray<{ hex: string; label: string }> = [
  { hex: "#ffffff", label: "White" },
  { hex: "#ededed", label: "Light grey" },
  { hex: "#6f93c0", label: "ID blue" },
  { hex: "#f3f6fb", label: "ID off-white" },
];

/* --------------------------------------------------------------- helpers -- */

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function hexToRgb(hex: string): Rgb {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return { r: 255, g: 255, b: 255 };
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function rgbToHex(c: Rgb): string {
  const h = (v: number) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0");
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`;
}

/** 0..1. Chroma as a share of full scale — enough to tell a green screen from a wall. */
function saturationOf(c: Rgb): number {
  return (Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b)) / 255;
}

function cloneImageData(src: ImageData): ImageData {
  return new ImageData(new Uint8ClampedArray(src.data), src.width, src.height);
}

/**
 * Mean colour of each of the four border strips, and the largest disagreement
 * between any two of them.
 *
 * This is the check `guessBackdrop` cannot make: it picks the single heaviest
 * colour cluster, so a wall that ramps from 252 at the top to 228 at the bottom
 * still produces one confident answer. Comparing the strips to each other sees
 * the ramp directly.
 */
function borderSpread(img: ImageData): number {
  const { width: w, height: h, data } = img;
  const band = Math.max(1, Math.round(Math.min(w, h) * 0.06));
  const strips: ReadonlyArray<readonly [number, number, number, number]> = [
    [0, 0, w, band],
    [0, Math.max(0, h - band), w, h],
    [0, 0, band, h],
    [Math.max(0, w - band), 0, w, h],
  ];
  const means = strips.map(([x0, y0, x1, y1]) => {
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    // Every other pixel: the mean of a few hundred thousand samples does not
    // move, and this runs on the UI thread.
    for (let y = y0; y < y1; y += 2) {
      for (let x = x0; x < x1; x += 2) {
        const i = (y * w + x) * 4;
        r += data[i];
        g += data[i + 1];
        b += data[i + 2];
        n++;
      }
    }
    return n === 0 ? [0, 0, 0] : [r / n, g / n, b / n];
  });
  let worst = 0;
  for (let i = 0; i < means.length; i++) {
    for (let j = i + 1; j < means.length; j++) {
      worst = Math.max(
        worst,
        Math.hypot(means[i][0] - means[j][0], means[i][1] - means[j][1], means[i][2] - means[j][2]),
      );
    }
  }
  return worst;
}

function rgbDistance(a: Rgb, b: Rgb): number {
  return Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
}

function measure(alpha: Alpha): Stats {
  const { width: w, height: h, data } = alpha;
  let kept = 0;
  for (let p = 0; p < data.length; p++) if (data[p] >= 128) kept++;

  const x0 = Math.floor(w * 0.25);
  const x1 = Math.floor(w * 0.75);
  const y0 = Math.floor(h * 0.25);
  const y1 = Math.floor(h * 0.75);
  let inside = 0;
  let erased = 0;
  for (let y = y0; y < y1; y++) {
    const row = y * w;
    for (let x = x0; x < x1; x++) {
      inside++;
      if (data[row + x] < 128) erased++;
    }
  }
  return {
    kept: data.length ? kept / data.length : 0,
    centreErased: inside ? erased / inside : 0,
  };
}

/**
 * Let the browser paint before we block it.
 *
 * Keying a 12 MP frame is half a second to a second of straight-line
 * arithmetic on the UI thread. Two frames of breathing room is what makes the
 * "Working…" state actually appear instead of being swallowed by the same task
 * that does the work.
 */
function yieldToPaint(): Promise<void> {
  return new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

/** Describe the tolerance in words. A bare 0.12 tells nobody anything. */
function toleranceWords(t: number): string {
  if (t <= 0.07) return "Very tight — only near-exact matches of the backdrop colour go.";
  if (t <= 0.12) return "Tight — safe for white and grey walls, keeps light clothing.";
  if (t <= 0.2) return "Wide — right for a green or blue screen, risky on white.";
  return "Very wide — expect pale parts of the subject to disappear.";
}

/* ------------------------------------------------------------- component -- */

export default function Background() {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [stats, setStats] = useState<Stats | null>(null);
  const [stamp, setStamp] = useState(0);

  // Key settings. Kept as primitives so effect dependencies stay honest.
  const [backdropHex, setBackdropHex] = useState("#ffffff");
  const [tolerance, setTolerance] = useState(0.1);
  const [softness, setSoftness] = useState(0.35);
  const [despill, setDespill] = useState(0);
  const [shrink, setShrink] = useState(1);
  const [contiguous, setContiguous] = useState(true);

  // Backing.
  const [backingKind, setBackingKind] = useState<BackingKind>("transparent");
  const [backingHex, setBackingHex] = useState("#ffffff");
  const [blurRadius, setBlurRadius] = useState(24);

  // Brush.
  const [tool, setTool] = useState<Tool>("restore");
  const [brush, setBrush] = useState(28);
  const [painted, setPainted] = useState(false);

  // Export.
  const [format, setFormat] = useState<"image/png" | "image/jpeg">("image/png");
  const [exported, setExported] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  // Big pixel buffers live in refs: they are megabytes and React never needs
  // to diff them. `stamp` is what tells the render something changed.
  const srcRef = useRef<ImageData | null>(null); // pristine, never mutated
  const workRef = useRef<ImageData | null>(null); // despill rewrites this one
  const alphaRef = useRef<Alpha | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const strokeRef = useRef<Point[] | null>(null);
  const cursorRef = useRef<HTMLDivElement | null>(null);

  /* ------------------------------------------------------------- loading -- */

  const onFiles = useCallback(async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    setError(null);
    setExported(null);
    setWorking(true);
    try {
      const bmp = await decode(file);
      const src = imageData(bmp);
      bmp.close();

      // Two samples at very different border widths. The module's own guess
      // uses 0.06; agreeing at 0.02 and 0.25 is a much stronger claim.
      const narrow = guessBackdrop(src, 0.02);
      const wide = guessBackdrop(src, 0.25);
      const drift = rgbDistance(narrow.color, wide.color);
      const spread = borderSpread(src);

      const long = Math.max(src.width, src.height);
      const scale = Math.min(1, PREVIEW_MAX / long);

      srcRef.current = src;
      workRef.current = null;
      alphaRef.current = null;
      setPainted(false);
      setStats(null);

      // A saturated backdrop is a screen, and the module's wide default is
      // right there. Anything light or neutral needs the tighter setting: at
      // 0.18 a grey-190 subject against white vanishes completely (measured).
      setTolerance(saturationOf(narrow.color) > 0.2 ? 0.18 : 0.1);
      setDespill(saturationOf(narrow.color) > 0.2 ? 0.8 : 0);
      setBackdropHex(rgbToHex(narrow.color));
      setLoaded({
        name: file.name,
        width: src.width,
        height: src.height,
        pw: Math.max(1, Math.round(src.width * scale)),
        ph: Math.max(1, Math.round(src.height * scale)),
        scale,
        guess: narrow,
        drift,
        spread,
        megapixels: (src.width * src.height) / 1e6,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "That photo could not be opened.");
      setWorking(false);
    }
  }, []);

  /* ---------------------------------------------------------- the keying -- */

  useEffect(() => {
    const src = srcRef.current;
    if (!src || !loaded) return;
    let cancelled = false;
    setWorking(true);

    // Debounced: dragging a slider must not queue a second of work per frame.
    const timer = window.setTimeout(async () => {
      await yieldToPaint();
      if (cancelled) return;

      // keyBackdrop rewrites RGB in place when despill is on, so it always
      // gets a fresh copy of the original rather than the last result.
      const work = cloneImageData(src);
      const opts: KeyOptions = { tolerance, softness, despill, shrink, contiguous };
      const alpha = keyBackdrop(work, hexToRgb(backdropHex), opts);
      if (cancelled) return;

      workRef.current = work;
      alphaRef.current = alpha;
      setStats(measure(alpha));
      setPainted(false); // the automatic pass replaces any brush work
      setExported(null);
      setStamp((s) => s + 1);
      setWorking(false);
    }, 140);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [loaded, backdropHex, tolerance, softness, despill, shrink, contiguous]);

  /* ----------------------------------------------------------- preview ---- */

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    const work = workRef.current;
    const alpha = alphaRef.current;
    if (!canvas || !work || !alpha || !loaded) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const { pw, ph } = loaded;
    const sw = work.width;

    // The backing for the blur case is produced at preview scale with the
    // canvas's own blur filter: the real full-resolution blur only has to run
    // once, at export. A preview that takes a second per slider nudge is worse
    // than a preview that is a few pixels off.
    let back: Uint8ClampedArray | null = null;
    if (backingKind === "blur") {
      const tmp = document.createElement("canvas");
      tmp.width = pw;
      tmp.height = ph;
      const tctx = tmp.getContext("2d");
      if (tctx) {
        const full = document.createElement("canvas");
        full.width = work.width;
        full.height = work.height;
        const fctx = full.getContext("2d");
        if (fctx) {
          fctx.putImageData(work, 0, 0);
          tctx.filter = `blur(${Math.max(1, blurRadius * loaded.scale)}px)`;
          tctx.drawImage(full, 0, 0, pw, ph);
          back = tctx.getImageData(0, 0, pw, ph).data;
        }
        full.width = 0;
        full.height = 0;
      }
      tmp.width = 0;
      tmp.height = 0;
    }

    const flat = backingKind === "color" ? hexToRgb(backingHex) : null;
    const out = ctx.createImageData(pw, ph);
    const dst = out.data;
    const srcData = work.data;

    for (let y = 0; y < ph; y++) {
      const sy = Math.min(work.height - 1, Math.floor(y / loaded.scale));
      for (let x = 0; x < pw; x++) {
        const sx = Math.min(sw - 1, Math.floor(x / loaded.scale));
        const sp = sy * sw + sx;
        const si = sp * 4;
        const di = (y * pw + x) * 4;
        const t = alpha.data[sp] / 255;
        if (flat) {
          dst[di] = flat.r + (srcData[si] - flat.r) * t;
          dst[di + 1] = flat.g + (srcData[si + 1] - flat.g) * t;
          dst[di + 2] = flat.b + (srcData[si + 2] - flat.b) * t;
          dst[di + 3] = 255;
        } else if (back) {
          dst[di] = back[di] + (srcData[si] - back[di]) * t;
          dst[di + 1] = back[di + 1] + (srcData[si + 1] - back[di + 1]) * t;
          dst[di + 2] = back[di + 2] + (srcData[si + 2] - back[di + 2]) * t;
          dst[di + 3] = 255;
        } else {
          dst[di] = srcData[si];
          dst[di + 1] = srcData[si + 1];
          dst[di + 2] = srcData[si + 2];
          dst[di + 3] = (srcData[si + 3] * alpha.data[sp]) / 255;
        }
      }
    }
    ctx.putImageData(out, 0, 0);
  }, [loaded, backingKind, backingHex, blurRadius]);

  useEffect(() => {
    redraw();
  }, [redraw, stamp]);

  /* ------------------------------------------------------------- painting -- */

  const toImage = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>): Point => {
      const rect = e.currentTarget.getBoundingClientRect();
      const nx = (e.clientX - rect.left) / rect.width;
      const ny = (e.clientY - rect.top) / rect.height;
      return {
        x: clamp(nx * (loaded?.width ?? 1), 0, (loaded?.width ?? 1) - 1),
        y: clamp(ny * (loaded?.height ?? 1), 0, (loaded?.height ?? 1) - 1),
      };
    },
    [loaded],
  );

  const pickAt = useCallback((p: Point) => {
    const src = srcRef.current;
    if (!src) return;
    const i = (Math.round(p.y) * src.width + Math.round(p.x)) * 4;
    setBackdropHex(rgbToHex({ r: src.data[i], g: src.data[i + 1], b: src.data[i + 2] }));
  }, []);

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (!alphaRef.current || working) return;
      const p = toImage(e);
      if (tool === "pick") {
        pickAt(p);
        return;
      }
      e.currentTarget.setPointerCapture(e.pointerId);
      strokeRef.current = [p];
      paintAlpha(alphaRef.current, [p], {
        radius: brush,
        value: tool === "restore" ? 255 : 0,
        softness: 0.5,
      });
      redraw();
    },
    [brush, pickAt, redraw, tool, toImage, working],
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      // The brush ring follows the pointer whatever the mode, so the radius
      // slider means something before the first stroke.
      const ring = cursorRef.current;
      if (ring && loaded) {
        const rect = e.currentTarget.getBoundingClientRect();
        const r = brush * (rect.width / loaded.width);
        ring.style.width = `${r * 2}px`;
        ring.style.height = `${r * 2}px`;
        ring.style.left = `${e.clientX - rect.left - r}px`;
        ring.style.top = `${e.clientY - rect.top - r}px`;
        ring.style.opacity = tool === "pick" ? "0" : "1";
      }
      const stroke = strokeRef.current;
      if (!stroke || !alphaRef.current) return;
      const p = toImage(e);
      const prev = stroke[stroke.length - 1];
      stroke.push(p);
      paintAlpha(alphaRef.current, [prev, p], {
        radius: brush,
        value: tool === "restore" ? 255 : 0,
        softness: 0.5,
      });
      redraw();
    },
    [brush, loaded, redraw, tool, toImage],
  );

  const endStroke = useCallback(() => {
    if (!strokeRef.current) return;
    strokeRef.current = null;
    if (alphaRef.current) setStats(measure(alphaRef.current));
    setPainted(true);
    setExported(null);
  }, []);

  /* -------------------------------------------------------------- export -- */

  const backing = useMemo<Backing>(() => {
    if (backingKind === "color") return { kind: "color", color: hexToRgb(backingHex) };
    if (backingKind === "blur") return { kind: "blur", radius: blurRadius };
    return { kind: "transparent" };
  }, [backingKind, backingHex, blurRadius]);

  const doExport = useCallback(async () => {
    const work = workRef.current;
    const alpha = alphaRef.current;
    if (!work || !alpha || !loaded) return;
    setExporting(true);
    setError(null);
    await yieldToPaint();
    try {
      // Transparency only survives in PNG, so the format choice is not offered
      // for a transparent backing at all rather than quietly flattening it.
      const fmt = backingKind === "transparent" ? "image/png" : format;
      const composed = replaceBackdrop(work, alpha, backing);
      const canvas = document.createElement("canvas");
      canvas.width = composed.width;
      canvas.height = composed.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("This browser would not give us a canvas to draw on.");
      ctx.putImageData(composed, 0, 0);
      const blob = await encode(canvas, fmt, 0.92);
      canvas.width = 0;
      canvas.height = 0;
      download(blob, `${stem(loaded.name)}-background.${fmt === "image/png" ? "png" : "jpg"}`);
      setExported(
        `Saved ${fmt === "image/png" ? "PNG" : "JPG"} · ${loaded.width}×${loaded.height} · ${bytes(blob.size)}`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "The export failed.");
    } finally {
      setExporting(false);
    }
  }, [backing, backingKind, format, loaded]);

  const reset = useCallback(() => {
    srcRef.current = null;
    workRef.current = null;
    alphaRef.current = null;
    setLoaded(null);
    setStats(null);
    setExported(null);
    setError(null);
    setWorking(false);
  }, []);

  /* -------------------------------------------------------------- render -- */

  // Everything that must be said before someone trusts the result.
  const notFlat = loaded ? loaded.spread > SPREAD_NOT_FLAT || loaded.drift > DRIFT_NOT_FLAT : false;
  const busy = loaded?.guess.busy ?? false;
  const ateSubject = stats ? stats.kept < KEPT_TOO_LITTLE : false;
  const ateCentre = stats ? stats.centreErased > CENTRE_ERASED_SUSPECT : false;

  // The h1 is the narrow job, not "remove a background": that head query
  // belongs to /photo/remove-background/, which mattes real photographs.
  // Sending both pages after it would have them compete, and the colour keyer
  // would lose on the photos most people arrive with.
  const lede =
    "Key out a green screen or an even, flat backdrop by colour, then keep it transparent, " +
    "swap it or blur it. Instant, with no model to download, and the photo is never uploaded.";

  return (
    <ToolPage title="Key out a green screen or a flat backdrop" lede={lede}>
      {/* What this is, stated before anyone uploads a portrait and concludes
          the site is broken. */}
      <div className="mb-8 grid gap-3">
        <Warn>
          <strong>Read this first.</strong> This tool keys out a <em>flat</em> backdrop — it works
          out the one colour behind your subject and removes it. It is not an AI cut-out. It is
          good at passport and ID photos, product shots on white, and green or blue screens. It
          cannot do hair, fur, smoke, veils or glass, and it cannot separate a person from a
          street, a sofa or a patterned wall. For those, nothing here will help you.
        </Warn>
        <Note>
          Where the automatic pass gets it wrong — and on some photos it will — the repair brush
          fixes it by hand. That is part of the tool, not a fallback.
        </Note>
      </div>

      {error && (
        <div className="mb-6">
          <Warn>{error}</Warn>
        </div>
      )}

      {!loaded ? (
        <DropZone
          onFiles={onFiles}
          label="Drop a photo here"
          hint="or click to choose — it never leaves your device"
        />
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
          {/* ------------------------------------------------- preview --- */}
          <div className="grid gap-4">
            {(notFlat || busy) && (
              <Warn>
                <strong>This photo is not a good fit for this tool.</strong>{" "}
                {busy
                  ? "The border of the photo is busy rather than one flat colour"
                  : "The backdrop is not one flat colour — it looks like a gradient, uneven lighting, or more than one surface"}
                {" "}(border strips differ by {loaded.spread.toFixed(0)} of 255; narrow and wide
                samples differ by {loaded.drift.toFixed(0)}). Keying will take some of the
                backdrop and leave the rest. Expect to finish the job with the repair brush, or
                use a photo shot against a plain wall.
              </Warn>
            )}

            {ateSubject && !working && (
              <Warn>
                <strong>Almost nothing survived.</strong> Only{" "}
                {(stats ? stats.kept * 100 : 0).toFixed(1)}% of the photo was kept, so the subject
                is probably too close in colour to the backdrop — a navy suit against near-black
                does exactly this. Lower the tolerance, or paint the subject back with the repair
                brush.
              </Warn>
            )}

            {ateCentre && !ateSubject && !working && (
              <Warn>
                <strong>Most of the middle of the frame was removed</strong> (
                {(stats ? stats.centreErased * 100 : 0).toFixed(0)}% of the central area). If part
                of your subject is the same colour as the backdrop and touches the edge of the
                frame — a white shirt on a white wall, running off the bottom — it has been
                deleted along with the wall. Check the preview and paint it back.
              </Warn>
            )}

            <div className="relative">
              <div
                className="relative overflow-hidden rounded-[18px] ring-1 ring-edge"
                // The checkerboard is what makes transparency visible; without
                // it "removed" and "white" look identical.
                style={{
                  backgroundColor: "#ffffff",
                  backgroundImage:
                    "linear-gradient(45deg,#d9d4e2 25%,transparent 25%),linear-gradient(-45deg,#d9d4e2 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#d9d4e2 75%),linear-gradient(-45deg,transparent 75%,#d9d4e2 75%)",
                  backgroundSize: "20px 20px",
                  backgroundPosition: "0 0,0 10px,10px -10px,-10px 0",
                }}
              >
                <canvas
                  ref={canvasRef}
                  width={loaded.pw}
                  height={loaded.ph}
                  onPointerDown={onPointerDown}
                  onPointerMove={onPointerMove}
                  onPointerUp={endStroke}
                  onPointerCancel={endStroke}
                  onPointerLeave={() => {
                    endStroke();
                    if (cursorRef.current) cursorRef.current.style.opacity = "0";
                  }}
                  className={`block h-auto w-full touch-none select-none ${
                    tool === "pick" ? "cursor-crosshair" : "cursor-none"
                  }`}
                />
                <div
                  ref={cursorRef}
                  aria-hidden
                  className="pointer-events-none absolute rounded-full opacity-0 ring-2 ring-coral"
                />
              </div>

              {working && (
                <div className="absolute inset-0 flex items-center justify-center rounded-[18px] bg-night/70">
                  <span className="rounded-full bg-slab px-4 py-2 text-[0.875rem] font-semibold text-bright ring-1 ring-edge">
                    Working…
                  </span>
                </div>
              )}
            </div>

            <Note>
              {loaded.name} · {loaded.width}×{loaded.height} ({loaded.megapixels.toFixed(1)} MP)
              {stats && !working ? ` · ${(stats.kept * 100).toFixed(1)}% of the photo kept` : ""}
              {loaded.megapixels > 8
                ? " · a photo this size takes about a second each time you change a setting"
                : ""}
            </Note>

            <div className="fixed inset-x-0 bottom-0 z-30 flex flex-wrap gap-3 border-t border-edge bg-night/95 px-5 py-3 backdrop-blur-sm sm:static sm:z-auto sm:border-0 sm:bg-transparent sm:px-0 sm:py-0 sm:backdrop-blur-none">
              <Button onClick={doExport} disabled={working || exporting || !stats}>
                {exporting ? "Saving…" : "Download"}
              </Button>
              <Button tone="quiet" onClick={reset}>
                Use another photo
              </Button>
            </div>
            {exported && <Ok>{exported}</Ok>}
          </div>

          {/* ------------------------------------------------- controls --- */}
          <div className="grid gap-5">
            <Panel title="The backdrop">
              <div className="mb-4 flex items-center gap-3">
                <span
                  className="h-9 w-9 shrink-0 rounded-[10px] ring-1 ring-edge"
                  style={{ backgroundColor: backdropHex }}
                />
                <div className="min-w-0">
                  <p className="text-[0.875rem] font-semibold text-bright">{backdropHex}</p>
                  <p className="text-[0.8125rem] text-muted">
                    detected from the border ({Math.round(loaded.guess.confidence * 100)}% of it
                    agreed)
                  </p>
                </div>
              </div>
              <Row label="Wrong colour? Pick it off the photo">
                <Chips
                  options={[
                    { id: "restore", label: "Repair brush: restore" },
                    { id: "erase", label: "Repair brush: erase" },
                    { id: "pick", label: "Click a pixel to set the backdrop" },
                  ]}
                  value={tool}
                  onChange={(v: Tool) => setTool(v)}
                />
              </Row>
              <Note>
                In pick mode, click anywhere in the photo that should be background. The matte is
                rebuilt from that colour.
              </Note>
            </Panel>

            <Panel title="Keying">
              <Row label={`Tolerance — ${tolerance.toFixed(2)}`}>
                <Slider value={tolerance} min={0.02} max={0.4} step={0.01} onChange={setTolerance} />
              </Row>
              <Note>
                {toleranceWords(tolerance)} Measured on a grey disc against white: at 0.10 a grey
                as light as 215 survives, at 0.18 even grey 190 is erased. That is why this starts
                at 0.10 on white and grey walls, and at 0.18 only on saturated screens.
              </Note>

              <div className="mt-4">
                <Row label={`Edge softness — ${softness.toFixed(2)}`}>
                  <Slider value={softness} min={0} max={1} step={0.05} onChange={setSoftness} />
                </Row>
                <Note>How gradually the cut fades out. Higher keeps soft outlines; lower is crisper.</Note>
              </div>

              <div className="mt-4">
                <Row label={`Pull backdrop colour out of edges — ${despill.toFixed(2)}`}>
                  <Slider value={despill} min={0} max={1} step={0.05} onChange={setDespill} />
                </Row>
                <Note>
                  Stops a green screen leaving a green rim on hair and shoulders. Does nothing on a
                  white, grey or black backdrop — there is no colour there to remove.
                </Note>
              </div>

              <div className="mt-4">
                <Row label={`Pull the edge in — ${shrink} px`}>
                  <Slider value={shrink} min={0} max={8} step={1} onChange={setShrink} />
                </Row>
                <Note>Trims the last pixel or two, which is a blend of subject and backdrop.</Note>
              </div>

              <div className="mt-4">
                <Row label="Only remove backdrop connected to the edge">
                  <Chips
                    options={[
                      { id: "on", label: "On (recommended)" },
                      { id: "off", label: "Off" },
                    ]}
                    value={contiguous ? "on" : "off"}
                    onChange={(v: "on" | "off") => setContiguous(v === "on")}
                  />
                </Row>
                <Note>
                  On keeps white teeth, a white label or a white shirt in the middle of the frame.
                  Turn it off only if you want every matching pixel gone wherever it is.
                </Note>
              </div>
            </Panel>

            <Panel title="Repair brush">
              <Row label={`Brush size — ${brush} px`}>
                <Slider value={brush} min={4} max={240} step={2} onChange={setBrush} />
              </Row>
              <Chips
                options={[
                  { id: "restore", label: "Restore subject" },
                  { id: "erase", label: "Erase" },
                  { id: "pick", label: "Pick colour" },
                ]}
                value={tool}
                onChange={(v: Tool) => setTool(v)}
              />
              <div className="mt-3">
                <Note>
                  Drag on the photo to paint the matte back in or take it away. Changing any keying
                  setting above re-runs the automatic pass and discards brush work, so do the
                  sliders first and the brush last.
                  {painted ? " Brush edits are in the preview and in the download." : ""}
                </Note>
              </div>
            </Panel>

            <Panel title="What goes behind">
              <Chips
                options={[
                  { id: "transparent", label: "Transparent" },
                  { id: "color", label: "A colour" },
                  { id: "blur", label: "Blur the original" },
                ]}
                value={backingKind}
                onChange={(v: BackingKind) => setBackingKind(v)}
              />

              {backingKind === "color" && (
                <div className="mt-4">
                  <Row label="Colour">
                    <input
                      type="color"
                      value={backingHex}
                      onChange={(e) => setBackingHex(e.target.value)}
                      className="h-10 w-full cursor-pointer rounded-[10px] border border-edge bg-night p-1"
                    />
                  </Row>
                  <div className="flex flex-wrap gap-2">
                    {BACKING_PRESETS.map((p) => (
                      <button
                        key={p.hex}
                        type="button"
                        onClick={() => setBackingHex(p.hex)}
                        className="flex items-center gap-2 rounded-full bg-night px-3 py-1.5 text-[0.8125rem] font-semibold text-dim ring-1 ring-edge hover:text-bright"
                      >
                        <span
                          className="h-4 w-4 rounded-full ring-1 ring-edge"
                          style={{ backgroundColor: p.hex }}
                        />
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {backingKind === "blur" && (
                <div className="mt-4">
                  <Row label={`Blur strength — ${blurRadius} px`}>
                    <Slider value={blurRadius} min={4} max={80} step={2} onChange={setBlurRadius} />
                  </Row>
                  <Note>
                    The photo&apos;s own background, blurred. The preview is approximate; the
                    download uses the full-resolution blur.
                  </Note>
                </div>
              )}
            </Panel>

            <Panel title="Download">
              {backingKind === "transparent" ? (
                <Note>
                  PNG, because it is the only common format that keeps transparency. A JPG would
                  fill the transparent area with black.
                </Note>
              ) : (
                <Row label="Format">
                  <Chips
                    options={[
                      { id: "image/png", label: "PNG" },
                      { id: "image/jpeg", label: "JPG" },
                    ]}
                    value={format}
                    onChange={(v: "image/png" | "image/jpeg") => setFormat(v)}
                  />
                </Row>
              )}
              <div className="mt-3">
                <Note>Exported at the full {loaded.width}×{loaded.height}, no watermark.</Note>
              </div>
            </Panel>
          </div>
        </div>
      )}
    </ToolPage>
  );
}
