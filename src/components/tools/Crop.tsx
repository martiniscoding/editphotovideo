"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FORMATS, encode, formatBytes, type EncodeFormat } from "../../editor/encode";
import {
  HANDLES,
  canvasFromPixels,
  centredRect,
  cropPixels,
  moveRect,
  ratioLabel,
  release,
  resizeRect,
  roundRect,
  scaleTo,
  toRatio,
  type Handle,
  type Rect,
} from "../../editor/geometry";
import {
  Button,
  Chips,
  DropZone,
  Note,
  Ok,
  Panel,
  Row,
  TextInput,
  ToolPage,
  Warn,
  bytes,
  decode,
  download,
  imageData,
  stem,
} from "./ToolShell";

/**
 * "Crop image online" — drag a box, get that box.
 *
 * Two decisions shape the whole component.
 *
 * **The selection is DOM, not canvas.** The photo is an <img>; the crop
 * rectangle is a positioned <div> with eight <button> handles inside it. A
 * canvas-drawn selection means hand-rolling hit testing, hover states and
 * focus rings, and it means the thing is unusable without a pointer. Buttons
 * are focusable, announce themselves, and take arrow keys for free — which is
 * the whole of the keyboard story below.
 *
 * **Geometry is kept in source pixels.** The rectangle is stored in the
 * photo's own coordinates and converted to CSS only at paint time, so the
 * numbers on screen are the numbers you get, a browser resize cannot drift the
 * selection, and a crop on a phone lands on the same pixel as one on a
 * desktop.
 */

const RATIOS: ReadonlyArray<{ id: string; label: string; value: number | null }> = [
  { id: "free", label: "Free", value: null },
  { id: "1-1", label: "1:1", value: 1 },
  { id: "4-5", label: "4:5", value: 4 / 5 },
  { id: "16-9", label: "16:9", value: 16 / 9 },
  { id: "9-16", label: "9:16", value: 9 / 16 },
  { id: "3-2", label: "3:2", value: 3 / 2 },
  { id: "2-3", label: "2:3", value: 2 / 3 },
  { id: "4-3", label: "4:3", value: 4 / 3 },
  { id: "3-4", label: "3:4", value: 3 / 4 },
  { id: "custom", label: "Custom", value: null },
];

const OFFERED: readonly EncodeFormat[] = ["image/jpeg", "image/png", "image/webp"];

/** Where each handle sits inside the selection, and which way it stretches. */
const HANDLE_STYLE: Record<Handle, { style: React.CSSProperties; cursor: string; name: string }> = {
  nw: { style: { left: 0, top: 0 }, cursor: "nwse-resize", name: "top left corner" },
  n: { style: { left: "50%", top: 0 }, cursor: "ns-resize", name: "top edge" },
  ne: { style: { left: "100%", top: 0 }, cursor: "nesw-resize", name: "top right corner" },
  e: { style: { left: "100%", top: "50%" }, cursor: "ew-resize", name: "right edge" },
  se: { style: { left: "100%", top: "100%" }, cursor: "nwse-resize", name: "bottom right corner" },
  s: { style: { left: "50%", top: "100%" }, cursor: "ns-resize", name: "bottom edge" },
  sw: { style: { left: 0, top: "100%" }, cursor: "nesw-resize", name: "bottom left corner" },
  w: { style: { left: 0, top: "50%" }, cursor: "ew-resize", name: "left edge" },
};

function extFor(id: EncodeFormat): string {
  return FORMATS.find((f) => f.id === id)?.ext ?? "jpg";
}

function labelFor(id: EncodeFormat): string {
  return FORMATS.find((f) => f.id === id)?.label ?? id;
}

function int(text: string): number | null {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return n > 0 ? n : null;
}

type Source = { file: File; bitmap: ImageBitmap; url: string };

type Drag = { handle: Handle | "move"; startRect: Rect; px: number; py: number; scale: number };

export default function Crop() {
  const [source, setSource] = useState<Source | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [rect, setRect] = useState<Rect>({ x: 0, y: 0, w: 1, h: 1 });
  const [ratioId, setRatioId] = useState("free");
  const [customW, setCustomW] = useState("3");
  const [customH, setCustomH] = useState("2");

  const [exact, setExact] = useState(false);
  const [outW, setOutW] = useState("1000");
  const [outH, setOutH] = useState("1000");

  const [format, setFormat] = useState<EncodeFormat>("image/jpeg");
  const [quality, setQuality] = useState(92);

  const [result, setResult] = useState<{ blob: Blob; w: number; h: number } | null>(null);
  const [busy, setBusy] = useState(false);

  const stageRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const pixels = useRef<ImageData | null>(null);

  useEffect(() => {
    if (!source) return;
    const url = source.url;
    const bitmap = source.bitmap;
    return () => {
      URL.revokeObjectURL(url);
      bitmap.close();
    };
  }, [source]);

  /* ------------------------------------------------------------- ratios ---- */

  const ratio = useMemo(() => {
    if (ratioId === "custom") {
      const w = Number(customW);
      const h = Number(customH);
      return Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? w / h : null;
    }
    if (exact) {
      const w = int(outW);
      const h = int(outH);
      return w !== null && h !== null ? w / h : null;
    }
    return RATIOS.find((r) => r.id === ratioId)?.value ?? null;
  }, [ratioId, customW, customH, exact, outW, outH]);

  /* ------------------------------------------------------------- intake ---- */

  const take = useCallback(async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    setError(null);
    setResult(null);
    try {
      const bitmap = await decode(file);
      pixels.current = null;
      setSource({ file, bitmap, url: URL.createObjectURL(file) });
      setRect(centredRect(bitmap.width, bitmap.height, null, 0.8));
      const t = file.type.toLowerCase();
      setFormat(t === "image/png" || t === "image/webp" ? (t as EncodeFormat) : "image/jpeg");
    } catch (e) {
      setError(e instanceof Error ? e.message : "That file could not be opened.");
    }
  }, []);

  /* Changing the shape re-shapes what is already selected rather than throwing
     it away — the person has usually already found their subject. Done here, in
     the handlers, rather than in an effect watching `ratio`: an effect would
     fight the drag that is in progress when a ratio is typed one digit at a
     time. */
  const reshape = useCallback(
    (r: number | null) => {
      setResult(null);
      if (r === null || !source) return;
      setRect((cur) =>
        Math.abs(cur.w / cur.h - r) < 0.002
          ? cur
          : toRatio(cur, r, source.bitmap.width, source.bitmap.height),
      );
    },
    [source],
  );

  const applyRatio = useCallback(
    (id: string) => {
      setRatioId(id);
      if (id === "custom") {
        const w = Number(customW);
        const h = Number(customH);
        reshape(w > 0 && h > 0 ? w / h : null);
        return;
      }
      reshape(RATIOS.find((x) => x.id === id)?.value ?? null);
    },
    [customW, customH, reshape],
  );

  /** A W:H pair typed into any of the four number boxes. */
  const reshapeFrom = useCallback(
    (wText: string, hText: string) => {
      const w = Number(wText.trim());
      const h = Number(hText.trim());
      reshape(Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? w / h : null);
    },
    [reshape],
  );

  /* --------------------------------------------------------- the pointer ---- */

  /** CSS pixels per source pixel, as the stage is currently laid out. */
  const stageScale = useCallback(() => {
    const el = stageRef.current;
    if (!el || !source) return 1;
    return el.clientWidth / source.bitmap.width || 1;
  }, [source]);

  const onPointerDown = useCallback(
    (handle: Handle | "move") => (e: React.PointerEvent) => {
      if (!source) return;
      e.preventDefault();
      e.stopPropagation();
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      drag.current = {
        handle,
        startRect: rect,
        px: e.clientX,
        py: e.clientY,
        scale: stageScale(),
      };
      setResult(null);
    },
    [source, rect, stageScale],
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent) => {
      const d = drag.current;
      if (!d || !source) return;
      const dx = (e.clientX - d.px) / d.scale;
      const dy = (e.clientY - d.py) / d.scale;
      const bw = source.bitmap.width;
      const bh = source.bitmap.height;
      setRect(
        d.handle === "move"
          ? moveRect(d.startRect, dx, dy, bw, bh)
          : resizeRect(d.startRect, d.handle, dx, dy, bw, bh, ratio, 8),
      );
    },
    [source, ratio],
  );

  const onPointerUp = useCallback((e: React.PointerEvent) => {
    if (!drag.current) return;
    drag.current = null;
    const el = e.currentTarget as HTMLElement;
    if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId);
  }, []);

  /* -------------------------------------------------------- the keyboard ---- */

  /**
   * Arrows nudge by a pixel, shift+arrows by ten. On the move area they slide
   * the selection; on a handle they drag that handle, so the entire crop —
   * position, size and ratio — is reachable without a pointer.
   */
  const onKey = useCallback(
    (handle: Handle | "move") => (e: React.KeyboardEvent) => {
      if (!source) return;
      const step = e.shiftKey ? 10 : 1;
      let dx = 0;
      let dy = 0;
      if (e.key === "ArrowLeft") dx = -step;
      else if (e.key === "ArrowRight") dx = step;
      else if (e.key === "ArrowUp") dy = -step;
      else if (e.key === "ArrowDown") dy = step;
      else return;
      e.preventDefault();
      const bw = source.bitmap.width;
      const bh = source.bitmap.height;
      setResult(null);
      setRect((cur) =>
        handle === "move"
          ? moveRect(cur, dx, dy, bw, bh)
          : resizeRect(cur, handle, dx, dy, bw, bh, ratio, 8),
      );
    },
    [source, ratio],
  );

  /* -------------------------------------------------------------- output ---- */

  const sel = roundRect(rect);
  const outSize = useMemo(() => {
    if (!exact) return { w: sel.w, h: sel.h };
    const w = int(outW);
    const h = int(outH);
    if (w === null || h === null) return { w: sel.w, h: sel.h };
    return { w, h };
  }, [exact, outW, outH, sel.w, sel.h]);

  const lossy = format === "image/jpeg" || format === "image/webp";
  const upscaling = exact && outSize.w * outSize.h > sel.w * sel.h * 1.02;

  const run = useCallback(async () => {
    if (!source || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (!pixels.current) pixels.current = imageData(source.bitmap);
      let out = cropPixels(pixels.current, rect);
      if (exact && (out.width !== outSize.w || out.height !== outSize.h)) {
        out = scaleTo(out, outSize.w, outSize.h);
      }
      const canvas = canvasFromPixels(out, format === "image/jpeg" ? "#ffffff" : undefined);
      try {
        const blob = await encode(canvas, format, lossy ? quality / 100 : undefined);
        setResult({ blob, w: out.width, h: out.height });
      } finally {
        release(canvas);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Cropping failed.");
    } finally {
      setBusy(false);
    }
  }, [source, busy, rect, exact, outSize.w, outSize.h, format, lossy, quality]);

  const reset = useCallback(() => {
    if (!source) return;
    setResult(null);
    setRect(centredRect(source.bitmap.width, source.bitmap.height, ratio, 1));
  }, [source, ratio]);

  /* ---------------------------------------------------------------- view ---- */

  const pct = source
    ? {
        left: `${(sel.x / source.bitmap.width) * 100}%`,
        top: `${(sel.y / source.bitmap.height) * 100}%`,
        width: `${(sel.w / source.bitmap.width) * 100}%`,
        height: `${(sel.h / source.bitmap.height) * 100}%`,
      }
    : null;

  return (
    <ToolPage
      title="Crop a photo"
      lede="Drag a box over the part you want, or type the exact size you need. Fixed ratios, live pixel dimensions, full keyboard control — and the photo never leaves your device."
    >
      {!source ? (
        <div className="grid gap-5">
          <DropZone onFiles={(f) => void take(f)} />
          {error && <Warn>{error}</Warn>}
          <Note>
            JPG, PNG, WebP, GIF, BMP — anything your browser can open. iPhone HEIC files will
            not open in Chrome.
          </Note>
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] lg:items-start">
          <div className="grid gap-4">
            <div className="rounded-[18px] bg-slab p-3 ring-1 ring-edge sm:p-4">
              <div
                ref={stageRef}
                className="relative mx-auto w-full touch-none select-none overflow-hidden rounded-[12px] bg-slab-2"
                style={{ aspectRatio: `${source.bitmap.width} / ${source.bitmap.height}` }}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
              >
                {/* The person's own photo from a blob URL; next/image cannot help. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={source.url}
                  alt={source.file.name}
                  draggable={false}
                  className="pointer-events-none absolute inset-0 h-full w-full"
                />
                {/* Everything outside the selection, dimmed by four strips —
                    one shaded box with a hole needs a mask, and a mask on a
                    photo is a repaint per pointer move. */}
                {pct && (
                  <>
                    <div className="pointer-events-none absolute left-0 right-0 top-0 bg-black/45" style={{ height: pct.top }} />
                    <div className="pointer-events-none absolute bottom-0 left-0 right-0 bg-black/45" style={{ top: `calc(${pct.top} + ${pct.height})` }} />
                    <div className="pointer-events-none absolute left-0 bg-black/45" style={{ top: pct.top, height: pct.height, width: pct.left }} />
                    <div className="pointer-events-none absolute right-0 bg-black/45" style={{ top: pct.top, height: pct.height, left: `calc(${pct.left} + ${pct.width})` }} />

                    <div
                      role="application"
                      tabIndex={0}
                      aria-label={`Crop selection, ${sel.w} by ${sel.h} pixels at ${sel.x}, ${sel.y}. Arrow keys move it, shift and arrow keys move it faster.`}
                      onPointerDown={onPointerDown("move")}
                      onKeyDown={onKey("move")}
                      className="absolute cursor-move outline-offset-2 ring-2 ring-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet"
                      style={{ left: pct.left, top: pct.top, width: pct.width, height: pct.height }}
                    >
                      {/* Thirds, the oldest useful framing aid there is. */}
                      <div className="pointer-events-none absolute inset-0 opacity-70">
                        <div className="absolute left-1/3 top-0 h-full w-px bg-white/60" />
                        <div className="absolute left-2/3 top-0 h-full w-px bg-white/60" />
                        <div className="absolute left-0 top-1/3 h-px w-full bg-white/60" />
                        <div className="absolute left-0 top-2/3 h-px w-full bg-white/60" />
                      </div>
                      {HANDLES.map((h) => (
                        <button
                          key={h}
                          type="button"
                          aria-label={`Drag the ${HANDLE_STYLE[h].name}. Arrow keys resize, shift and arrow keys resize faster.`}
                          onPointerDown={onPointerDown(h)}
                          onKeyDown={onKey(h)}
                          className="absolute h-5 w-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-coral bg-paper focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet"
                          style={{ ...HANDLE_STYLE[h].style, cursor: HANDLE_STYLE[h].cursor }}
                        />
                      ))}
                    </div>
                  </>
                )}
              </div>
              <p className="mt-3 text-center text-[0.875rem] text-muted">
                Selection{" "}
                <span className="font-semibold text-bright">
                  {sel.w} × {sel.h} px
                </span>{" "}
                · {ratioLabel(sel.w, sel.h)} · from {sel.x}, {sel.y}
              </p>
            </div>

            <Note>
              Keyboard: tab to the selection and use the arrow keys to move it, or tab on to a
              handle and use the arrows to resize from that corner or edge. Hold shift to move
              ten pixels at a time.
            </Note>
          </div>

          <div className="grid gap-5">
            <Panel title="Your photo">
              <p className="truncate text-[0.9375rem] font-semibold text-bright">
                {source.file.name}
              </p>
              <p className="mt-1.5 text-[0.875rem] text-muted">
                {source.bitmap.width} × {source.bitmap.height} px · {bytes(source.file.size)}
              </p>
              <div className="mt-4 flex flex-wrap gap-3">
                <Button
                  tone="quiet"
                  onClick={() => {
                    pixels.current = null;
                    setSource(null);
                    setResult(null);
                    setError(null);
                  }}
                >
                  Use another photo
                </Button>
                <Button tone="quiet" onClick={reset}>
                  Reset selection
                </Button>
              </div>
            </Panel>

            <Panel title="Shape">
              <Chips
                options={RATIOS.map((r) => ({ id: r.id, label: r.label }))}
                value={ratioId}
                onChange={applyRatio}
              />
              {ratioId === "custom" && (
                <div className="mt-4 grid grid-cols-2 gap-3">
                  <label className="block">
                    <span className="mb-2 block text-[0.875rem] font-semibold text-dim">
                      Width part
                    </span>
                    <TextInput
                      value={customW}
                      inputMode="numeric"
                      onChange={(e) => {
                        setCustomW(e.target.value);
                        reshapeFrom(e.target.value, customH);
                      }}
                    />
                  </label>
                  <label className="block">
                    <span className="mb-2 block text-[0.875rem] font-semibold text-dim">
                      Height part
                    </span>
                    <TextInput
                      value={customH}
                      inputMode="numeric"
                      onChange={(e) => {
                        setCustomH(e.target.value);
                        reshapeFrom(customW, e.target.value);
                      }}
                    />
                  </label>
                </div>
              )}
              <div className="mt-3">
                <Note>
                  {ratio === null
                    ? "Free: every handle moves on its own."
                    : "Locked: the selection keeps this shape however you drag it."}
                </Note>
              </div>
            </Panel>

            <Panel title="Crop to a size">
              <label className="flex items-center gap-2.5 text-[0.9375rem] text-bright">
                <input
                  type="checkbox"
                  checked={exact}
                  onChange={(e) => {
                    setExact(e.target.checked);
                    setResult(null);
                    if (e.target.checked) reshapeFrom(outW, outH);
                  }}
                  className="h-4 w-4 accent-[var(--color-violet)]"
                />
                Give me an exact output size
              </label>
              {exact && (
                <>
                  <div className="mt-4 grid grid-cols-2 gap-3">
                    <label className="block">
                      <span className="mb-2 block text-[0.875rem] font-semibold text-dim">
                        Width (px)
                      </span>
                      <TextInput
                        value={outW}
                        inputMode="numeric"
                        onChange={(e) => {
                          setOutW(e.target.value);
                          reshapeFrom(e.target.value, outH);
                        }}
                      />
                    </label>
                    <label className="block">
                      <span className="mb-2 block text-[0.875rem] font-semibold text-dim">
                        Height (px)
                      </span>
                      <TextInput
                        value={outH}
                        inputMode="numeric"
                        onChange={(e) => {
                          setOutH(e.target.value);
                          reshapeFrom(outW, e.target.value);
                        }}
                      />
                    </label>
                  </div>
                  <div className="mt-3">
                    <Note>
                      The selection is locked to {ratioLabel(outSize.w, outSize.h)} so nothing
                      is stretched, and whatever you select is scaled to exactly{" "}
                      {outSize.w} × {outSize.h}.
                    </Note>
                  </div>
                  {upscaling && (
                    <div className="mt-3">
                      <Warn>
                        You have selected {sel.w} × {sel.h} px and asked for{" "}
                        {outSize.w} × {outSize.h}. The missing pixels have to be invented by
                        filtering, so the result will be softer than a real photo that size.
                        Select a larger area if you can.
                      </Warn>
                    </div>
                  )}
                </>
              )}
            </Panel>

            <Panel title="Save as">
              <Chips
                options={OFFERED.map((id) => ({ id, label: labelFor(id) }))}
                value={format}
                onChange={(f) => {
                  setFormat(f);
                  setResult(null);
                }}
              />
              {lossy && (
                <div className="mt-4">
                  <Row label={`Quality — ${quality}`}>
                    <input
                      type="range"
                      min={40}
                      max={100}
                      value={quality}
                      onChange={(e) => {
                        setQuality(Number(e.target.value));
                        setResult(null);
                      }}
                      className="w-full accent-[var(--color-violet)]"
                      aria-label="Quality"
                    />
                  </Row>
                </div>
              )}
              <Note>
                Cropping itself takes the pixels you selected untouched. PNG then saves them
                exactly; JPG and WebP re-compress them.
              </Note>
            </Panel>

            <Panel title="Result">
              {/* Sticky on a phone: this row sat near y=1658 against a 664px screen. */}
              <div className="fixed inset-x-0 bottom-0 z-30 flex flex-wrap items-center gap-3 border-t border-edge bg-night/95 px-5 py-3 backdrop-blur-sm sm:static sm:z-auto sm:border-0 sm:bg-transparent sm:px-0 sm:py-0 sm:backdrop-blur-none">
                <Button onClick={() => void run()} disabled={busy}>
                  {busy ? "Cropping…" : result ? "Crop again" : "Crop"}
                </Button>
                {result && (
                  <Button
                    tone="quiet"
                    onClick={() =>
                      download(
                        result.blob,
                        `${stem(source.file.name)}-${result.w}x${result.h}.${extFor(format)}`,
                      )
                    }
                  >
                    Download {labelFor(format)}
                  </Button>
                )}
              </div>
              <div className="mt-4">
                {result ? (
                  <Ok>
                    {result.w} × {result.h} px · {formatBytes(result.blob.size)}. Your original
                    file is untouched.
                  </Ok>
                ) : (
                  <Note>
                    Nothing yet. The selection above is {sel.w} × {sel.h} px — press Crop when
                    it is where you want it.
                  </Note>
                )}
              </div>
              {error && (
                <div className="mt-4">
                  <Warn>{error}</Warn>
                </div>
              )}
            </Panel>
          </div>
        </div>
      )}

      <section className="mt-14 max-w-[64ch] border-t border-edge pt-10">
        <h2 className="font-display text-[1.25rem] font-bold tracking-[-0.015em] text-bright">
          About cropping a photo
        </h2>
        <p className="mt-3 text-[0.9375rem] leading-[1.7] text-dim">
          Cropping keeps part of a photo and throws the rest away. Drag the box to frame your
          subject, or lock it to a shape first — 1:1 for a profile picture, 16:9 for a banner,
          4:5 for a tall feed — and the box keeps that shape however you pull it. The pixel
          dimensions under the photo are the real output, so you can see before you commit
          whether what is left is still big enough for what you need it for.
        </p>
        <p className="mt-3 text-[0.9375rem] leading-[1.7] text-dim">
          The selected pixels are copied out exactly; nothing is resampled unless you ask for a
          specific output size, in which case the selection is scaled to match. Cropping cannot
          widen a photo or fill in what was outside the frame. Everything happens in this tab —
          no upload, no sign-up, no watermark — and your original file is left as it was.
        </p>
      </section>
    </ToolPage>
  );
}
