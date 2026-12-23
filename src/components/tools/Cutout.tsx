"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { paintAlpha, replaceBackdrop, type Alpha, type Backing, type Rgb } from "../../editor/backdrop";
import { encode } from "../../editor/encode";
import {
  MODELS,
  RUNTIME_TRANSFER_BYTES,
  compositeOverPhoto,
  estimateMatte,
  forgetModels,
  isModelCached,
  matteStats,
  modelSpec,
  releaseMatteEngine,
  type MatteStats,
  type ModelId,
  type Progress,
} from "../../editor/matte";
import { feather, grow, refineEdge, shrink, type Mask } from "../../editor/selection";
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
 * Cut a person out of a photograph.
 *
 * /photo/background/ keys out a flat colour and is the better tool whenever
 * there is one. This page is for the other case — a real photograph behind a
 * real person — and it runs MODNet, a portrait matting model, on the device.
 *
 * Three things drive the shape of this component:
 *
 *  - **Nothing downloads until asked.** The model is 5-24 MB over the wire and
 *    the runtime another 3.6 MB. Both numbers are printed on the button that
 *    fetches them, and `src/editor/matte.ts` is only imported dynamically, so
 *    reading the page costs nothing.
 *  - **The model is not the last word.** No matter is perfect on hair, and a
 *    cut-out that is 90% right is useless without a way to fix the other 10%.
 *    The brush, the edge controls and the before/after are the actual product;
 *    the model just saves twenty minutes of lassoing.
 *  - **It is honest about what it is.** MODNet was trained on people. A chair
 *    or a cat gets a plausible-looking matte that is wrong, so the page says
 *    so up front rather than after the download.
 *
 * `Alpha` (backdrop.ts), `Mask` (selection.ts) and `Matte` (matte.ts) are the
 * same structure on purpose: the brush from one and the edge tools from the
 * other both operate on the model's output with no conversion.
 */

/* ----------------------------------------------------------------- types -- */

type Loaded = {
  name: string;
  width: number;
  height: number;
  /** Preview canvas size; the matte itself is always full resolution. */
  pw: number;
  ph: number;
  /** preview px per image px */
  scale: number;
  megapixels: number;
};

type BackingKind = "transparent" | "color" | "blur" | "photo";
type Tool = "restore" | "erase";

type Phase =
  | { kind: "idle" }
  | { kind: "working"; progress: Progress; startedAt: number }
  | { kind: "ready" }
  | { kind: "failed"; message: string };

const PREVIEW_MAX = 880;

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

function yieldToPaint(): Promise<void> {
  return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
}

function cloneAlpha(a: Alpha): Alpha {
  return { width: a.width, height: a.height, data: new Uint8ClampedArray(a.data) };
}

/* ------------------------------------------------------------- component -- */

export default function Cutout() {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [stats, setStats] = useState<MatteStats | null>(null);
  const [stamp, setStamp] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [lastRunMs, setLastRunMs] = useState<number | null>(null);

  const [model, setModel] = useState<ModelId>("best");
  const [cached, setCached] = useState<Record<ModelId, boolean>>({ fast: false, best: false });

  const [backingKind, setBackingKind] = useState<BackingKind>("transparent");
  const [backingHex, setBackingHex] = useState("#ffffff");
  const [blurRadius, setBlurRadius] = useState(24);
  const [backdropName, setBackdropName] = useState<string | null>(null);

  const [featherPx, setFeatherPx] = useState(0);
  const [edgePx, setEdgePx] = useState(0);
  const [refine, setRefine] = useState(false);

  const [tool, setTool] = useState<Tool>("restore");
  const [brush, setBrush] = useState(32);
  const [painted, setPainted] = useState(false);

  const [format, setFormat] = useState<"image/png" | "image/jpeg">("image/png");
  const [exported, setExported] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  /* Mirrors of the refs below that the render actually reads. The pixel
     buffers stay in refs (re-rendering on every brush move would be a
     dropped frame per stroke); only these cheap facts are state. */
  const [hasMatte, setHasMatte] = useState(false);
  const [strokeCount, setStrokeCount] = useState(0);

  /** Full-resolution pixels of the photo, untouched. */
  const srcRef = useRef<ImageData | null>(null);
  /** The model's output, before any edge control or brush stroke. */
  const baseRef = useRef<Alpha | null>(null);
  /** What is actually shown and exported. */
  const alphaRef = useRef<Alpha | null>(null);
  /** Brush strokes, kept so changing an edge slider does not throw them away. */
  const strokesRef = useRef<{ points: Point[]; radius: number; value: number }[]>([]);
  const strokeRef = useRef<Point[] | null>(null);
  const backdropRef = useRef<ImageData | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  /* ------------------------------------------------------------ lifecycle -- */

  useEffect(() => {
    let live = true;
    void (async () => {
      // A dynamic import so the engine stays out of the page's first payload;
      // this call only reads the Cache API and fetches nothing.
      const seen = { fast: await isModelCached("fast"), best: await isModelCached("best") };
      if (live) setCached(seen);
    })();
    return () => {
      live = false;
    };
  }, [stamp]);

  useEffect(() => () => releaseMatteEngine(), []);

  // A wasm inference is seconds long and gives no intermediate signal, so the
  // only honest progress during the run is the clock.
  useEffect(() => {
    if (phase.kind !== "working") return;
    const t = setInterval(() => setElapsed(Date.now() - phase.startedAt), 100);
    return () => clearInterval(t);
  }, [phase]);

  /* ---------------------------------------------------------------- open -- */

  const open = useCallback(async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    setError(null);
    setExported(null);
    setStats(null);
    setPainted(false);
    setPhase({ kind: "idle" });
    strokesRef.current = [];
    baseRef.current = null;
    alphaRef.current = null;
    setHasMatte(false);
    setStrokeCount(0);
    try {
      const bmp = await decode(file);
      const img = imageData(bmp);
      bmp.close();
      srcRef.current = img;
      const scale = Math.min(1, PREVIEW_MAX / img.width);
      setLoaded({
        name: file.name,
        width: img.width,
        height: img.height,
        pw: Math.max(1, Math.round(img.width * scale)),
        ph: Math.max(1, Math.round(img.height * scale)),
        scale,
        megapixels: (img.width * img.height) / 1e6,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "That photo could not be opened.");
    }
  }, []);

  const openBackdrop = useCallback(async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    try {
      const bmp = await decode(file);
      backdropRef.current = imageData(bmp);
      bmp.close();
      setBackdropName(file.name);
      setBackingKind("photo");
      setExported(null);
      setStamp((s) => s + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That backdrop could not be opened.");
    }
  }, []);

  /* ----------------------------------------------------------- the model -- */

  /** base -> edge controls -> brush strokes. Rebuilt whenever any of those change. */
  const rebuild = useCallback(() => {
    const base = baseRef.current;
    const src = srcRef.current;
    if (!base || !src) return;
    let m: Mask = { width: base.width, height: base.height, data: base.data };
    if (edgePx > 0) m = grow(m, edgePx);
    else if (edgePx < 0) m = shrink(m, -edgePx);
    if (refine) m = refineEdge(m, src, 2);
    if (featherPx > 0) m = feather(m, featherPx);
    const next: Alpha =
      m.data === base.data ? cloneAlpha(base) : { width: m.width, height: m.height, data: m.data };
    for (const s of strokesRef.current) {
      paintAlpha(next, s.points, { radius: s.radius, value: s.value, softness: 0.5 });
    }
    alphaRef.current = next;
    setHasMatte(true);
    setStrokeCount(strokesRef.current.length);
    setStats(matteStats(next));
    setStamp((s) => s + 1);
  }, [edgePx, featherPx, refine]);

  const runModel = useCallback(async () => {
    const src = srcRef.current;
    if (!src) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setError(null);
    setExported(null);
    setElapsed(0);
    setPhase({
      kind: "working",
      startedAt: Date.now(),
      progress: { stage: "download", message: "Starting" },
    });
    const t0 = performance.now();
    try {
      const matte = await estimateMatte(src, {
        model,
        signal: controller.signal,
        onProgress: (p) =>
          setPhase((cur) => (cur.kind === "working" ? { ...cur, progress: p } : cur)),
      });
      setLastRunMs(Math.round(performance.now() - t0));
      baseRef.current = { width: matte.width, height: matte.height, data: matte.data };
      strokesRef.current = [];
      setPainted(false);
      setPhase({ kind: "ready" });
      setCached((c) => ({ ...c, [model]: true }));
      rebuild();
    } catch (e) {
      const message = e instanceof Error ? e.message : "The model failed to run.";
      setPhase(message === "Cancelled." ? { kind: "idle" } : { kind: "failed", message });
    } finally {
      abortRef.current = null;
    }
  }, [model, rebuild]);

  useEffect(() => {
    if (baseRef.current) rebuild();
    // rebuild already closes over the controls it depends on.
  }, [rebuild]);

  /* -------------------------------------------------------------- redraw -- */

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    const src = srcRef.current;
    if (!canvas || !src || !loaded) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const { pw, ph, scale } = loaded;
    const alpha = alphaRef.current;

    if (!alpha || showOriginal) {
      // Before the model has run there is nothing to show but the photo.
      const tmp = document.createElement("canvas");
      tmp.width = src.width;
      tmp.height = src.height;
      const tctx = tmp.getContext("2d");
      if (tctx) {
        tctx.putImageData(src, 0, 0);
        ctx.clearRect(0, 0, pw, ph);
        ctx.drawImage(tmp, 0, 0, pw, ph);
      }
      tmp.width = 0;
      tmp.height = 0;
      return;
    }

    // Blur and photo backings need the backdrop resampled to preview size
    // first; the flat and transparent cases are a straight per-pixel blend.
    let back: Uint8ClampedArray | null = null;
    if (backingKind === "blur" || (backingKind === "photo" && backdropRef.current)) {
      const tmp = document.createElement("canvas");
      tmp.width = pw;
      tmp.height = ph;
      const tctx = tmp.getContext("2d");
      if (tctx) {
        const full = document.createElement("canvas");
        const source = backingKind === "blur" ? src : backdropRef.current!;
        full.width = source.width;
        full.height = source.height;
        const fctx = full.getContext("2d");
        if (fctx) {
          fctx.putImageData(source, 0, 0);
          if (backingKind === "blur") {
            tctx.filter = `blur(${Math.max(1, blurRadius * scale)}px)`;
            tctx.drawImage(full, 0, 0, pw, ph);
          } else {
            // Cover: fill the frame and centre-crop, matching the export path.
            const s = Math.max(pw / source.width, ph / source.height);
            const dw = source.width * s;
            const dh = source.height * s;
            tctx.drawImage(full, (pw - dw) / 2, (ph - dh) / 2, dw, dh);
          }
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
    const sd = src.data;
    const sw = src.width;

    for (let y = 0; y < ph; y++) {
      const sy = Math.min(src.height - 1, Math.floor(y / scale));
      for (let x = 0; x < pw; x++) {
        const sx = Math.min(sw - 1, Math.floor(x / scale));
        const sp = sy * sw + sx;
        const si = sp * 4;
        const di = (y * pw + x) * 4;
        const t = alpha.data[sp] / 255;
        if (flat) {
          dst[di] = flat.r + (sd[si] - flat.r) * t;
          dst[di + 1] = flat.g + (sd[si + 1] - flat.g) * t;
          dst[di + 2] = flat.b + (sd[si + 2] - flat.b) * t;
          dst[di + 3] = 255;
        } else if (back) {
          dst[di] = back[di] + (sd[si] - back[di]) * t;
          dst[di + 1] = back[di + 1] + (sd[si + 1] - back[di + 1]) * t;
          dst[di + 2] = back[di + 2] + (sd[si + 2] - back[di + 2]) * t;
          dst[di + 3] = 255;
        } else {
          dst[di] = sd[si];
          dst[di + 1] = sd[si + 1];
          dst[di + 2] = sd[si + 2];
          dst[di + 3] = (sd[si + 3] * alpha.data[sp]) / 255;
        }
      }
    }
    ctx.putImageData(out, 0, 0);
  }, [backingHex, backingKind, blurRadius, loaded, showOriginal]);

  useEffect(() => {
    redraw();
  }, [redraw, stamp]);

  /* ------------------------------------------------------------ painting -- */

  const toImage = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>): Point => {
      const rect = e.currentTarget.getBoundingClientRect();
      const w = loaded?.width ?? 1;
      const h = loaded?.height ?? 1;
      return {
        x: clamp(((e.clientX - rect.left) / rect.width) * w, 0, w - 1),
        y: clamp(((e.clientY - rect.top) / rect.height) * h, 0, h - 1),
      };
    },
    [loaded],
  );

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (!alphaRef.current || phase.kind === "working") return;
      e.currentTarget.setPointerCapture(e.pointerId);
      const p = toImage(e);
      strokeRef.current = [p];
      paintAlpha(alphaRef.current, [p], {
        radius: brush,
        value: tool === "restore" ? 255 : 0,
        softness: 0.5,
      });
      redraw();
    },
    [brush, phase.kind, redraw, tool, toImage],
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const ring = cursorRef.current;
      if (ring && loaded) {
        const rect = e.currentTarget.getBoundingClientRect();
        const r = brush * (rect.width / loaded.width);
        ring.style.width = `${r * 2}px`;
        ring.style.height = `${r * 2}px`;
        ring.style.left = `${e.clientX - rect.left - r}px`;
        ring.style.top = `${e.clientY - rect.top - r}px`;
        ring.style.opacity = alphaRef.current ? "1" : "0";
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
    const stroke = strokeRef.current;
    strokeRef.current = null;
    if (!stroke) return;
    strokesRef.current.push({
      points: stroke,
      radius: brush,
      value: tool === "restore" ? 255 : 0,
    });
    setStrokeCount(strokesRef.current.length);
    if (alphaRef.current) setStats(matteStats(alphaRef.current));
    setPainted(true);
    setExported(null);
  }, [brush, tool]);

  const undoStroke = useCallback(() => {
    strokesRef.current.pop();
    setPainted(strokesRef.current.length > 0);
    rebuild();
  }, [rebuild]);

  /* -------------------------------------------------------------- export -- */

  const backing = useMemo<Backing>(() => {
    if (backingKind === "color") return { kind: "color", color: hexToRgb(backingHex) };
    if (backingKind === "blur") return { kind: "blur", radius: blurRadius };
    return { kind: "transparent" };
  }, [backingKind, backingHex, blurRadius]);

  const doExport = useCallback(async () => {
    const src = srcRef.current;
    const alpha = alphaRef.current;
    if (!src || !alpha || !loaded) return;
    setExporting(true);
    setError(null);
    await yieldToPaint();
    try {
      // Only PNG carries an alpha channel, so a transparent export is never
      // quietly flattened into a white JPG.
      const fmt = backingKind === "transparent" ? "image/png" : format;
      const backdrop = backdropRef.current;
      const composed =
        backingKind === "photo" && backdrop
          ? compositeOverPhoto(src, alpha, backdrop)
          : replaceBackdrop(src, alpha, backing);
      const canvas = document.createElement("canvas");
      canvas.width = composed.width;
      canvas.height = composed.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("This browser would not give us a canvas to draw on.");
      ctx.putImageData(composed, 0, 0);
      const blob = await encode(canvas, fmt, 0.92);
      canvas.width = 0;
      canvas.height = 0;
      download(blob, `${stem(loaded.name)}-cutout.${fmt === "image/png" ? "png" : "jpg"}`);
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
    abortRef.current?.abort();
    srcRef.current = null;
    baseRef.current = null;
    alphaRef.current = null;
    strokesRef.current = [];
    setHasMatte(false);
    setStrokeCount(0);
    setLoaded(null);
    setStats(null);
    setExported(null);
    setError(null);
    setPainted(false);
    setLastRunMs(null);
    setPhase({ kind: "idle" });
  }, []);

  /* -------------------------------------------------------------- render -- */

  const spec = modelSpec(model);
  const already = cached[model];
  const firstRunBytes = spec.transferBytes + RUNTIME_TRANSFER_BYTES;
  const working = phase.kind === "working";

  const downloadPct =
    working && phase.progress.stage === "download" && phase.progress.total
      ? Math.min(100, Math.round(((phase.progress.loaded ?? 0) / phase.progress.total) * 100))
      : null;

  const lede =
    "Cut a person out of a real photograph — not just a plain wall — with a matting model that " +
    "runs on your own device. Unlimited, full resolution, no account, and the photo is never uploaded.";

  return (
    <ToolPage title="Remove the background from a photo" lede={lede}>
      <div className="mb-8 grid gap-3">
        <Warn>
          <strong>This model was trained on people.</strong> It finds a person and separates them
          from whatever is behind them, including a room, a street or a crowd. Give it a product
          shot, a pet or a logo and it will still return something — and that something will
          usually be wrong. For a green screen or an even, flat studio backdrop — any subject —{" "}
          <a className="underline underline-offset-2" href="/photo/background/">
            keying the colour out
          </a>{" "}
          is instant, exact, and needs no model download.
        </Warn>
        <Note>
          Nothing is sent anywhere. The model file is downloaded from this site once, kept on your
          device, and run in your browser. Open your Network tab and watch.
        </Note>
      </div>

      {error && (
        <div className="mb-6">
          <Warn>{error}</Warn>
        </div>
      )}

      {!loaded ? (
        <DropZone onFiles={open} label="Drop a photo of a person here" />
      ) : (
        <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_340px]">
          {/* ------------------------------------------------- preview --- */}
          <div className="grid min-w-0 gap-4">
            {stats?.degenerate && !working && (
              <Warn>
                <strong>That is not a usable matte.</strong> The model kept{" "}
                {(stats.kept * 100).toFixed(1)}% of the frame, which means it found{" "}
                {stats.kept > 0.5 ? "no background" : "no person"} at all. If there is a person in
                this photo, try the other model; if there is not, this is the wrong tool.
              </Warn>
            )}

            <div className="relative">
              <div
                className="relative overflow-hidden rounded-[18px] ring-1 ring-edge"
                // The chequerboard is what makes transparency readable; without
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
                    hasMatte ? "cursor-none" : "cursor-default"
                  }`}
                />
                <div
                  ref={cursorRef}
                  aria-hidden
                  className="pointer-events-none absolute rounded-full opacity-0 ring-2 ring-coral"
                />
              </div>

              {working && (
                <div className="absolute inset-0 flex items-center justify-center rounded-[18px] bg-night/80 px-6">
                  <div className="w-full max-w-[22rem] rounded-[14px] bg-slab p-4 ring-1 ring-edge">
                    <p className="text-[0.9375rem] font-semibold text-bright">
                      {phase.progress.message}
                    </p>
                    <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-night">
                      <div
                        className="h-full rounded-full bg-coral transition-[width] duration-200"
                        style={{
                          width:
                            downloadPct !== null
                              ? `${downloadPct}%`
                              : phase.progress.stage === "download"
                                ? "8%"
                                : phase.progress.stage === "compile"
                                  ? "55%"
                                  : phase.progress.stage === "preprocess"
                                    ? "70%"
                                    : phase.progress.stage === "run"
                                      ? "85%"
                                      : "97%",
                        }}
                      />
                    </div>
                    <p className="mt-2 text-[0.8125rem] text-muted">
                      {downloadPct !== null
                        ? `${bytes(phase.progress.loaded ?? 0)} of ${bytes(phase.progress.total ?? 0)} · ${downloadPct}%`
                        : `${(elapsed / 1000).toFixed(1)}s`}
                    </p>
                    <div className="mt-3">
                      <Button tone="quiet" onClick={() => abortRef.current?.abort()}>
                        Cancel
                      </Button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <Note>
              {loaded.name} · {loaded.width}×{loaded.height} ({loaded.megapixels.toFixed(1)} MP)
              {stats && !working ? ` · ${(stats.kept * 100).toFixed(1)}% of the frame kept` : ""}
              {lastRunMs !== null ? ` · matte computed in ${(lastRunMs / 1000).toFixed(1)}s` : ""}
              {painted ? " · hand-corrected" : ""}
            </Note>

            <div className="fixed inset-x-0 bottom-0 z-30 flex flex-wrap gap-3 border-t border-edge bg-night/95 px-5 py-3 backdrop-blur-sm sm:static sm:z-auto sm:border-0 sm:bg-transparent sm:px-0 sm:py-0 sm:backdrop-blur-none">
              {!hasMatte ? (
                <Button onClick={runModel} disabled={working}>
                  {/*
                    The size stays in the label -- a visitor should learn what
                    this costs before they tap, not after. But the long form
                    wrapped to three lines in the pinned phone bar, and a 145px
                    bar covered the credits line underneath it. Shorter, same
                    fact.
                  */}
                  {already
                    ? "Remove the background"
                    : `Remove the background (${bytes(firstRunBytes)} download)`}
                </Button>
              ) : (
                <>
                  <Button onClick={doExport} disabled={working || exporting}>
                    {exporting ? "Saving…" : "Download"}
                  </Button>
                  <Button tone="quiet" onClick={runModel} disabled={working}>
                    Run again
                  </Button>
                </>
              )}
              <Button tone="quiet" onClick={reset}>
                Use another photo
              </Button>
            </div>

            {!hasMatte && !already && !working && (
              <Note>
                First run on this device downloads {bytes(spec.transferBytes)} of model weights and{" "}
                {bytes(RUNTIME_TRANSFER_BYTES)} of runtime, from this site. After that it is on
                your device and runs offline. Nothing is uploaded either way.
              </Note>
            )}
            {phase.kind === "failed" && <Warn>{phase.message}</Warn>}
            {exported && <Ok>{exported}</Ok>}
          </div>

          {/* ------------------------------------------------ controls --- */}
          <div className="grid gap-5">
            <Panel title="Model">
              <Row label="Which weights to use">
                <Chips
                  options={MODELS.map((m) => ({
                    id: m.id,
                    label: `${m.label} · ${bytes(m.transferBytes)}${cached[m.id] ? " ✓" : ""}`,
                    title: m.note,
                  }))}
                  value={model}
                  onChange={(v: ModelId) => setModel(v)}
                />
              </Row>
              <Note>
                {spec.note} {cached[model] ? "Already on this device." : "Not downloaded yet."}
              </Note>
              {(cached.fast || cached.best) && (
                <div className="mt-3">
                  <Button
                    tone="quiet"
                    onClick={async () => {
                      await forgetModels();
                      releaseMatteEngine();
                      setCached({ fast: false, best: false });
                    }}
                  >
                    Delete the downloaded models
                  </Button>
                </div>
              )}
            </Panel>

            {hasMatte && (
              <>
                <Panel title="Fix it by hand">
                  <Row label="Brush">
                    <Chips
                      options={[
                        { id: "restore", label: "Add to the subject" },
                        { id: "erase", label: "Remove from the subject" },
                      ]}
                      value={tool}
                      onChange={(v: Tool) => setTool(v)}
                    />
                  </Row>
                  <Row label={`Brush size — ${brush} px`}>
                    <Slider value={brush} min={4} max={200} step={2} onChange={setBrush} />
                  </Row>
                  <Note>
                    Paint on the preview. No matting model gets every strand of hair, and this is
                    the difference between a cut-out that is nearly right and one you can use.
                  </Note>
                  <div className="mt-3 flex flex-wrap gap-3">
                    <Button
                      tone="quiet"
                      onClick={undoStroke}
                      disabled={strokeCount === 0}
                    >
                      Undo stroke
                    </Button>
                    <Button
                      tone="quiet"
                      onClick={() => {
                        strokesRef.current = [];
                        setPainted(false);
                        rebuild();
                      }}
                      disabled={!painted}
                    >
                      Clear corrections
                    </Button>
                  </div>
                </Panel>

                <Panel title="Edges">
                  <Row label={`Soften — ${featherPx} px`}>
                    <Slider value={featherPx} min={0} max={12} step={1} onChange={setFeatherPx} />
                  </Row>
                  <Row
                    label={`${edgePx === 0 ? "Edge" : edgePx > 0 ? "Expand" : "Contract"} — ${Math.abs(edgePx)} px`}
                  >
                    <Slider value={edgePx} min={-8} max={8} step={1} onChange={setEdgePx} />
                  </Row>
                  <Note>
                    Contract trims the last pixel or two, which is a blend of subject and
                    background and the usual source of a pale halo. Expand puts it back.
                  </Note>
                  <div className="mt-4">
                    <Row label="Snap the edge to the photo">
                      <Chips
                        options={[
                          { id: "off", label: "Off" },
                          { id: "on", label: "Snap to edges" },
                        ]}
                        value={refine ? "on" : "off"}
                        onChange={(v) => setRefine(v === "on")}
                      />
                    </Row>
                    <Note>
                      Pulls the matte boundary onto the strongest edge within two pixels. Helps a
                      crisp shoulder; leave it off for hair, where there is no single edge to find.
                    </Note>
                  </div>
                </Panel>

                <Panel title="Behind the subject">
                  <Row label="Backing">
                    <Chips
                      options={[
                        { id: "transparent", label: "Transparent" },
                        { id: "color", label: "Solid colour" },
                        { id: "blur", label: "Blur the original" },
                        {
                          id: "photo",
                          label: backdropName ? "Photo ✓" : "Photo",
                          disabled: !backdropName,
                          title: backdropName ?? "Choose a backdrop photo first",
                        },
                      ]}
                      value={backingKind}
                      onChange={(v: BackingKind) => {
                        setBackingKind(v);
                        setExported(null);
                        setStamp((s) => s + 1);
                      }}
                    />
                  </Row>

                  {backingKind === "color" && (
                    <Row label={`Colour — ${backingHex}`}>
                      <input
                        type="color"
                        value={backingHex}
                        aria-label="Background colour"
                        onChange={(e) => {
                          setBackingHex(e.target.value);
                          setExported(null);
                          setStamp((s) => s + 1);
                        }}
                        className="h-10 w-full cursor-pointer rounded-[10px] border border-edge bg-night p-1"
                      />
                    </Row>
                  )}

                  {backingKind === "blur" && (
                    <Row label={`Blur — ${blurRadius} px`}>
                      <Slider
                        value={blurRadius}
                        min={4}
                        max={80}
                        step={2}
                        onChange={(v) => {
                          setBlurRadius(v);
                          setExported(null);
                          setStamp((s) => s + 1);
                        }}
                      />
                    </Row>
                  )}

                  <Row label="Use another photo as the backdrop">
                    <input
                      type="file"
                      accept="image/*"
                      aria-label="Backdrop photo"
                      onChange={(e) => {
                        void openBackdrop(Array.from(e.target.files ?? []));
                        e.target.value = "";
                      }}
                      className="w-full rounded-[10px] border border-edge bg-night px-3 py-2.5 text-[0.875rem] text-dim file:mr-3 file:rounded-full file:border-0 file:bg-slab file:px-3 file:py-1.5 file:text-[0.8125rem] file:font-semibold file:text-bright"
                    />
                  </Row>
                  <Note>
                    {backdropName
                      ? `${backdropName} — scaled to fill and centre-cropped.`
                      : "It stays on your device like everything else."}
                  </Note>
                </Panel>

                <Panel title="Export">
                  <Row label="Format">
                    <Chips
                      options={[
                        { id: "image/png", label: "PNG" },
                        {
                          id: "image/jpeg",
                          label: "JPG",
                          disabled: backingKind === "transparent",
                          title:
                            backingKind === "transparent"
                              ? "JPG has no transparency — pick a backing first"
                              : undefined,
                        },
                      ]}
                      value={backingKind === "transparent" ? "image/png" : format}
                      onChange={(v: "image/png" | "image/jpeg") => setFormat(v)}
                    />
                  </Row>
                  <Note>
                    Exported at the photo&rsquo;s full {loaded.width}×{loaded.height}, every time,
                    with no watermark and no limit on how many.
                  </Note>
                  <div className="mt-3">
                    <Chips
                      options={[
                        { id: "cut", label: "Show the cut-out" },
                        { id: "orig", label: "Show the original" },
                      ]}
                      value={showOriginal ? "orig" : "cut"}
                      onChange={(v) => setShowOriginal(v === "orig")}
                    />
                  </div>
                </Panel>
              </>
            )}
          </div>
        </div>
      )}

      {/* ----------------------------------------------------- the copy --- */}
      <section className="mt-16 max-w-[68ch] text-[1.0625rem] leading-[1.7] text-dim">
        <h2 className="mb-4 font-display text-[1.5rem] font-bold tracking-[-0.02em] text-bright">
          How this background remover works
        </h2>
        <p className="mb-4">
          Drop in a photo of a person and this page separates them from whatever is behind them —
          a room, a street, a crowd — and gives you a transparent PNG, or the same cut-out over a
          solid colour, a blur, or a photo of your own. It is free and unlimited: there is no
          sign-up, no credit, no daily cap, no watermark, and no file-size limit. Your photo is
          exported at its original resolution, not a downsized preview.
        </p>
        <p className="mb-4">
          Nothing is uploaded. The matting model is downloaded from this site once, kept on your
          device and run inside your browser, so the photo never leaves your computer and the tool
          keeps working offline. Be aware of what the model is: MODNet is trained on humans. On
          people it is good, though fine flyaway hair against a busy background is where every
          model of this kind struggles — so there is a brush here to add to or remove from the
          cut-out by hand. If your subject is already on a green screen or an even studio backdrop,{" "}
          <a className="underline underline-offset-2" href="/photo/background/">
            the green-screen and flat-backdrop keyer
          </a>{" "}
          is instant and needs no model download at all.
        </p>
        <p>
          Model and runtime credits are on the{" "}
          <a className="underline underline-offset-2" href="/licences/">
            credits page
          </a>
          .
        </p>
      </section>
    </ToolPage>
  );
}
