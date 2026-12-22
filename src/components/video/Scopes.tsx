"use client";

/**
 * The scopes panel.
 *
 * **Where the pixels come from.** This reads the preview canvas directly
 * (`canvas[aria-label="Video preview"]`, which `Preview.tsx` renders) rather
 * than pulling its own frame through `openFrameSource`. Two reasons, and both
 * matter:
 *
 *   - A second decoder on the same asset would fight the preview's scrub
 *     decoder for seeks, which is exactly the stutter the brief forbids.
 *     Reading the canvas costs one `drawImage` and no decoding at all.
 *   - Scopes have to measure *the graded picture*, not the raw frame. What is
 *     on the preview canvas has the crop, transform, grade and LUT already
 *     applied, so the waveform answers "is my grade clipping?" rather than
 *     "was my camera clipping?". The first question is the one being asked.
 *
 * The GL context is created with `preserveDrawingBuffer: true` (see
 * `gl/glcore.ts`), so the canvas can be read at any time, not only inside the
 * frame that drew it.
 *
 * **Not stalling the scrub.** One sample every 70 ms at most, on a rAF tick,
 * with a `busy` latch: if a sample is still running the tick is dropped, not
 * queued. Scopes that lag a frame behind a fast scrub are correct enough; a
 * queue that grows while you drag is not.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  SKIN_TONE_ANGLE,
  VECTOR_TARGETS,
  colourBalance,
  histogram,
  lumaWaveform,
  readBalance,
  readHistogram,
  rgbParade,
  vectorscope,
  type ScopeHistogram,
  type ScopeKind,
} from "@/video/scopes";
import { Chip, Hint, Slider } from "../editor/ui";
import { Group } from "./ui.video";
import type { EditorApi } from "./useEditor";

/** Longest edge of the copy the scopes measure. */
const SAMPLE_EDGE = 480;
/** Minimum milliseconds between samples. ~14 Hz, which reads as live. */
const SAMPLE_MS = 70;

const SCOPE_W = 480;
const SCOPE_H = 300;
const VECTOR_SIZE = 340;

const KINDS: Array<{ id: ScopeKind; label: string }> = [
  { id: "waveform", label: "Waveform" },
  { id: "parade", label: "RGB parade" },
  { id: "vectorscope", label: "Vector" },
  { id: "histogram", label: "Histogram" },
];

const BLURB: Record<ScopeKind, string> = {
  waveform:
    "Columns of the picture, left to right; height is brightness. A flat line welded to the top or bottom is clipping.",
  parade:
    "The same trace per channel. Compare where the three bottoms sit: a blue bottom above the others means blue blacks.",
  vectorscope:
    "Hue by angle, saturation by distance from the centre. Put a face on the dotted skin line and the white balance is right.",
  histogram:
    "How many pixels at each level, per channel. Fast to read for exposure, but it says nothing about where in the frame.",
};

function findPreviewCanvas(): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  const el = document.querySelector('canvas[aria-label="Video preview"]');
  return el instanceof HTMLCanvasElement ? el : null;
}

type Sample = {
  pixels: Uint8ClampedArray;
  w: number;
  h: number;
};

export function Scopes({ api }: { api: EditorApi }) {
  const [kind, setKind] = useState<ScopeKind>("waveform");
  const [gain, setGain] = useState(1);
  const [note, setNote] = useState<string | null>(null);
  const [tone, setTone] = useState<"ok" | "warn">("ok");
  const [live, setLive] = useState(true);

  const viewRef = useRef<HTMLCanvasElement | null>(null);
  const scratchRef = useRef<HTMLCanvasElement | null>(null);
  const busy = useRef(false);
  const last = useRef(0);
  /** The live values the rAF loop reads, so the loop itself never restarts. */
  const settings = useRef({ kind, gain });
  useEffect(() => {
    settings.current = { kind, gain };
  }, [kind, gain]);

  /** Grab the preview canvas into a small 2D buffer. Null if there is none. */
  const sample = useCallback((): Sample | null => {
    const src = findPreviewCanvas();
    if (!src || src.width < 2 || src.height < 2) return null;
    let scratch = scratchRef.current;
    if (!scratch) {
      scratch = document.createElement("canvas");
      scratchRef.current = scratch;
    }
    const k = Math.min(1, SAMPLE_EDGE / Math.max(src.width, src.height));
    const w = Math.max(2, Math.round(src.width * k));
    const h = Math.max(2, Math.round(src.height * k));
    if (scratch.width !== w || scratch.height !== h) {
      scratch.width = w;
      scratch.height = h;
    }
    const ctx = scratch.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    try {
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(src, 0, 0, w, h);
      return { pixels: ctx.getImageData(0, 0, w, h).data, w, h };
    } catch {
      // A tainted or zero-sized canvas. Nothing here is worth a thrown error.
      return null;
    }
  }, []);

  const paint = useCallback(() => {
    const view = viewRef.current;
    if (!view) return;
    const { kind: k, gain: g } = settings.current;
    const vector = k === "vectorscope";
    const w = vector ? VECTOR_SIZE : SCOPE_W;
    const h = vector ? VECTOR_SIZE : SCOPE_H;
    if (view.width !== w || view.height !== h) {
      view.width = w;
      view.height = h;
    }
    const ctx = view.getContext("2d");
    if (!ctx) return;

    const s = sample();
    if (!s) {
      ctx.fillStyle = "#0e0b12";
      ctx.fillRect(0, 0, w, h);
      setNote(null);
      setLive(false);
      return;
    }
    setLive(true);

    if (k === "histogram") {
      const hist = histogram(s.pixels, s.w, s.h);
      drawHistogram(ctx, hist, w, h, g);
      const r = readHistogram(hist);
      setNote(r.note);
      setTone(r.tone);
      return;
    }

    const data =
      k === "waveform"
        ? lumaWaveform(s.pixels, s.w, s.h, w, h, { gain: g })
        : k === "parade"
          ? rgbParade(s.pixels, s.w, s.h, w, h, { gain: g })
          : vectorscope(s.pixels, s.w, s.h, w, h, { gain: g });

    // `createImageData` then `set`, rather than `new ImageData(data, …)`:
    // the constructor refuses a buffer it did not allocate in some engines.
    const img = ctx.createImageData(w, h);
    img.data.set(data);
    ctx.putImageData(img, 0, 0);
    if (vector) {
      drawVectorGraticule(ctx, w, h);
      const r = readBalance(colourBalance(s.pixels, s.w, s.h));
      setNote(r.note);
      setTone(r.tone);
    } else {
      drawIreGraticule(ctx, w, h, k === "parade");
      const r = readHistogram(histogram(s.pixels, s.w, s.h));
      setNote(r.note);
      setTone(r.tone);
    }
  }, [sample]);

  /* The sampling loop. One rAF chain for the life of the panel; `paint` is
     stable, so it is never torn down and rebuilt mid-scrub. */
  useEffect(() => {
    let raf = 0;
    let stopped = false;
    const tick = () => {
      if (stopped) return;
      raf = requestAnimationFrame(tick);
      if (busy.current) return;
      if (typeof document !== "undefined" && document.hidden) return;
      const now = performance.now();
      if (now - last.current < SAMPLE_MS) return;
      last.current = now;
      busy.current = true;
      try {
        paint();
      } finally {
        busy.current = false;
      }
    };
    raf = requestAnimationFrame(tick);
    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
    };
  }, [paint]);

  // A change of scope or gain should show immediately rather than at the next
  // tick, which is otherwise a visible 70 ms of the old trace.
  useEffect(() => {
    last.current = 0;
  }, [kind, gain]);

  const vector = kind === "vectorscope";

  return (
    <Group
      title="Scopes"
      collapsible
      id="scopes"
      note="Waveform, histogram, RGB parade and vectorscope for checking a grade."
      right={
        <span className="font-mono text-[0.6875rem] tabular-nums text-shell-text/70">
          {api.project.width}×{api.project.height}
        </span>
      }
    >
      <div className="mb-2.5 grid grid-cols-2 gap-1.5">
        {KINDS.map((k) => (
          <Chip key={k.id} active={kind === k.id} onClick={() => setKind(k.id)} grow>
            {k.label}
          </Chip>
        ))}
      </div>

      <div className="mb-2.5 overflow-hidden rounded-[8px] bg-[#0e0b12] ring-1 ring-shell-line">
        <canvas
          ref={viewRef}
          aria-label={`${KINDS.find((k) => k.id === kind)?.label} scope`}
          className="block h-auto w-full"
          style={{ aspectRatio: vector ? "1 / 1" : `${SCOPE_W} / ${SCOPE_H}` }}
        />
      </div>

      <Slider
        label={kind === "histogram" ? "Height" : "Trace gain"}
        value={gain}
        min={0.25}
        max={4}
        step={0.05}
        suffix="×"
        onChange={setGain}
      />

      {!live && (
        <Hint>
          The monitor is not showing a picture yet. Scopes read the preview, so
          put a clip under the playhead and they will come alive.
        </Hint>
      )}
      {live && note && (
        <p
          className={`mt-1 text-[0.8125rem] leading-[1.55] ${
            tone === "warn" ? "text-shell-ink" : "text-shell-text/85"
          }`}
        >
          {tone === "warn" && (
            <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-green align-middle" />
          )}
          {note}
        </p>
      )}
      <Hint>{BLURB[kind]}</Hint>
    </Group>
  );
}

/* ---------------------------------------------------------------------------
   Graticules

   Drawn as vectors on top of the plotted image rather than baked into it, so
   they stay one pixel wide however the canvas is scaled by the layout.
--------------------------------------------------------------------------- */

const GRID = "rgba(255,255,255,0.16)";
const LABEL = "rgba(255,255,255,0.5)";

function drawIreGraticule(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  parade: boolean,
): void {
  ctx.save();
  ctx.lineWidth = 1;
  ctx.font = "10px ui-monospace, monospace";
  ctx.textBaseline = "middle";
  for (const ire of [0, 25, 50, 75, 100]) {
    const y = Math.round(h - (ire / 100) * h) + 0.5;
    ctx.strokeStyle = ire === 0 || ire === 100 ? "rgba(255,255,255,0.3)" : GRID;
    ctx.beginPath();
    ctx.moveTo(0, Math.min(h - 0.5, Math.max(0.5, y)));
    ctx.lineTo(w, Math.min(h - 0.5, Math.max(0.5, y)));
    ctx.stroke();
    ctx.fillStyle = LABEL;
    ctx.fillText(
      String(ire),
      3,
      Math.min(h - 7, Math.max(7, h - (ire / 100) * h + (ire === 100 ? 7 : ire === 0 ? -7 : 0))),
    );
  }
  if (parade) {
    const gutter = Math.max(1, Math.round(w * 0.012));
    const panel = ((w - gutter * 2) / 3) | 0;
    ctx.strokeStyle = "rgba(255,255,255,0.22)";
    for (let c = 1; c < 3; c++) {
      const x = Math.round(c * (panel + gutter)) - gutter / 2 + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    ctx.fillStyle = LABEL;
    ["R", "G", "B"].forEach((name, c) => {
      ctx.fillText(name, c * (panel + gutter) + panel / 2 - 3, 10);
    });
  }
  ctx.restore();
}

function drawVectorGraticule(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const cx = w / 2;
  const cy = h / 2;
  const radius = (Math.min(w, h) / 2) * 0.92;
  ctx.save();
  ctx.lineWidth = 1;
  ctx.font = "10px ui-monospace, monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  ctx.strokeStyle = "rgba(255,255,255,0.22)";
  for (const r of [radius * 0.5, radius]) {
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.strokeStyle = GRID;
  ctx.beginPath();
  ctx.moveTo(cx - radius, cy);
  ctx.lineTo(cx + radius, cy);
  ctx.moveTo(cx, cy - radius);
  ctx.lineTo(cx, cy + radius);
  ctx.stroke();

  // The skin-tone line. Dashed, and labelled, because it is the whole reason
  // most people open a vectorscope.
  const a = (SKIN_TONE_ANGLE * Math.PI) / 180;
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = "rgba(255,196,160,0.75)";
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(a) * radius, cy - Math.sin(a) * radius);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = "rgba(255,196,160,0.85)";
  ctx.fillText(
    "skin",
    cx + Math.cos(a) * radius * 0.72,
    cy - Math.sin(a) * radius * 0.72 - 9,
  );

  ctx.strokeStyle = "rgba(255,255,255,0.4)";
  ctx.fillStyle = LABEL;
  for (const t of VECTOR_TARGETS) {
    const ta = (t.angle * Math.PI) / 180;
    const x = cx + Math.cos(ta) * radius * t.radius;
    const y = cy - Math.sin(ta) * radius * t.radius;
    ctx.strokeRect(x - 5, y - 5, 10, 10);
    ctx.fillText(t.name, x, y - 12);
  }
  ctx.restore();
}

function drawHistogram(
  ctx: CanvasRenderingContext2D,
  hist: ScopeHistogram,
  w: number,
  h: number,
  gain: number,
): void {
  ctx.save();
  ctx.fillStyle = "#0e0b12";
  ctx.fillRect(0, 0, w, h);

  const max = Math.max(1, hist.max / Math.max(0.05, gain));
  const curve = (bins: Uint32Array, fill: string) => {
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let i = 0; i < 256; i++) {
      const x = (i / 255) * w;
      const y = h - Math.min(1, bins[i] / max) * (h - 6);
      ctx.lineTo(x, y);
    }
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  };

  // Additive, so where all three overlap reads as white — the same trick the
  // photo editor's histogram uses, and the reason a neutral grey ramp looks
  // like one grey hill rather than three coloured ones.
  ctx.globalCompositeOperation = "lighter";
  curve(hist.r, "rgba(255,70,70,0.6)");
  curve(hist.g, "rgba(70,255,120,0.55)");
  curve(hist.b, "rgba(90,140,255,0.6)");
  ctx.globalCompositeOperation = "source-over";

  ctx.strokeStyle = "rgba(255,255,255,0.75)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 0; i < 256; i++) {
    const x = (i / 255) * w;
    const y = h - Math.min(1, hist.l[i] / max) * (h - 6);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  ctx.strokeStyle = GRID;
  for (const f of [0.25, 0.5, 0.75]) {
    const x = Math.round(f * w) + 0.5;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  ctx.restore();
}
