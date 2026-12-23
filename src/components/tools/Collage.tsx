"use client";

/**
 * Collage maker.
 *
 * The editor's object model holds text and shapes, not photos, so a layout of
 * several photos cannot live inside it. It does not need to: the job is its
 * own job. Someone making a collage has a handful of pictures, wants them
 * arranged on one canvas of a known shape, and wants a file back. No layers,
 * no canvas tools, no undo stack.
 *
 * All the geometry lives in src/editor/collage.ts, which knows nothing about
 * canvases. This file does nothing but paint what that module returns and put
 * controls around it, which is why the layouts can be tested with numbers
 * instead of screenshots.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  Chips,
  DropZone,
  Note,
  Ok,
  Panel,
  Row,
  Slider,
  TextInput,
  ToolPage,
  Warn,
  bytes,
  decode,
  download,
  stem,
} from "./ToolShell";
import {
  ASPECT_PRESETS,
  canvasFor,
  layout as layoutCollage,
  placement,
  type CollageLayout,
  type FitMode,
  type LayoutFamily,
  type Rect,
} from "../../editor/collage";
import { encode, type EncodeFormat } from "../../editor/encode";

/* ----------------------------------------------------------------- types ---- */

type Item = {
  id: string;
  file: File;
  /** Object URL for the thumbnail. Revoked when the item goes. */
  url: string;
  bitmap: ImageBitmap;
  width: number;
  height: number;
  fit: FitMode;
  /** Focal point for a cover crop, 0..1. */
  fx: number;
  fy: number;
};

type Style = {
  spacing: number;
  padding: number;
  radius: number;
  background: string;
  transparent: boolean;
};

const MAX_PHOTOS = 20;

const FAMILY_OPTIONS: ReadonlyArray<{ id: LayoutFamily; label: string; title: string }> = [
  { id: "grid", label: "Grid", title: "Even cells, as close to the canvas shape as they can get" },
  { id: "feature", label: "Feature", title: "One large photo with the rest banked beside it" },
  { id: "mosaic", label: "Mosaic", title: "Justified rows — every photo keeps its own shape" },
  { id: "strip", label: "Strip", title: "One row or column: before/after, story panels" },
];

const FORMAT_OPTIONS: ReadonlyArray<{ id: EncodeFormat; label: string; title: string }> = [
  { id: "image/png", label: "PNG", title: "Lossless, keeps a transparent background" },
  { id: "image/jpeg", label: "JPG", title: "Smaller file, no transparency" },
  { id: "image/webp", label: "WebP", title: "Smaller than PNG, keeps transparency" },
];

const SIZE_OPTIONS: ReadonlyArray<{ id: string; label: string; px: number }> = [
  { id: "1080", label: "1080 px", px: 1080 },
  { id: "1440", label: "1440 px", px: 1440 },
  { id: "2048", label: "2048 px", px: 2048 },
  { id: "3000", label: "3000 px", px: 3000 },
];

const FIT_OPTIONS: ReadonlyArray<{ id: FitMode; label: string; title: string }> = [
  { id: "cover", label: "Fill", title: "Fills the cell; the overflow is cropped" },
  { id: "contain", label: "Whole photo", title: "Shows all of it; background around the edges" },
];

/** The preview never needs more than this many pixels on its long edge. */
const PREVIEW_EDGE = 1200;

let nextId = 0;

/* ---------------------------------------------------------------- drawing ---- */

function roundedPath(ctx: CanvasRenderingContext2D, r: Rect, radius: number) {
  const k = Math.max(0, Math.min(radius, r.w / 2, r.h / 2));
  ctx.beginPath();
  // roundRect is in every browser that ships ImageBitmap today, but a missing
  // one should cost square corners, not a blank canvas.
  if (k > 0 && typeof ctx.roundRect === "function") ctx.roundRect(r.x, r.y, r.w, r.h, k);
  else ctx.rect(r.x, r.y, r.w, r.h);
}

/**
 * Paint a layout onto a canvas, sized `scale` times the layout's own pixels.
 *
 * The same function draws the preview and the export — one code path, so what
 * is on screen is what lands in the file.
 */
function paint(
  canvas: HTMLCanvasElement,
  plan: CollageLayout,
  items: readonly Item[],
  style: Style,
  scale: number,
): void {
  const w = Math.max(1, Math.round(plan.width * scale));
  const h = Math.max(1, Math.round(plan.height * scale));
  canvas.width = w;
  canvas.height = h;

  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(w / plan.width, 0, 0, h / plan.height, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  // clearRect, not fillRect: a transparent background has to leave alpha at 0
  // all the way into the PNG, and painting white over it would not.
  ctx.clearRect(0, 0, plan.width, plan.height);
  if (!style.transparent) {
    ctx.fillStyle = style.background;
    ctx.fillRect(0, 0, plan.width, plan.height);
  }

  plan.cells.forEach((cell, i) => {
    const item = items[i];
    if (!item) return;
    const p = placement(item.width, item.height, cell, item.fit, { x: item.fx, y: item.fy });
    ctx.save();
    roundedPath(ctx, cell, style.radius);
    ctx.clip();
    ctx.drawImage(item.bitmap, p.sx, p.sy, p.sw, p.sh, p.dx, p.dy, p.dw, p.dh);
    ctx.restore();
  });
}

/* ------------------------------------------------------------------ page ---- */

export default function Collage() {
  const [items, setItems] = useState<Item[]>([]);
  const [family, setFamily] = useState<LayoutFamily>("grid");
  const [aspectId, setAspectId] = useState<string>("1-1");
  const [customW, setCustomW] = useState("3");
  const [customH, setCustomH] = useState("4");
  const [sizeId, setSizeId] = useState<string>("2048");
  const [spacing, setSpacing] = useState(14);
  const [padding, setPadding] = useState(14);
  const [radius, setRadius] = useState(10);
  const [background, setBackground] = useState("#ffffff");
  const [transparent, setTransparent] = useState(false);
  const [format, setFormat] = useState<EncodeFormat>("image/png");
  const [quality, setQuality] = useState(90);
  const [featureIndex, setFeatureIndex] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ size: number; w: number; h: number } | null>(null);

  const previewRef = useRef<HTMLCanvasElement>(null);

  // Bitmaps and object URLs outlive React state unless they are let go by hand.
  const live = useRef<{ urls: Set<string>; bitmaps: Set<ImageBitmap> }>({
    urls: new Set(),
    bitmaps: new Set(),
  });
  useEffect(() => {
    const held = live.current;
    return () => {
      for (const u of held.urls) URL.revokeObjectURL(u);
      for (const b of held.bitmaps) b.close();
      held.urls.clear();
      held.bitmaps.clear();
    };
  }, []);

  /* ------------------------------------------------------------- inputs ---- */

  const addFiles = useCallback(async (files: File[]) => {
    setError(null);
    setResult(null);
    const added: Item[] = [];
    const failures: string[] = [];
    for (const file of files) {
      try {
        const bitmap = await decode(file);
        const url = URL.createObjectURL(file);
        live.current.urls.add(url);
        live.current.bitmaps.add(bitmap);
        added.push({
          id: `c${nextId++}`,
          file,
          url,
          bitmap,
          width: bitmap.width,
          height: bitmap.height,
          fit: "cover",
          fx: 0.5,
          fy: 0.5,
        });
      } catch (e) {
        failures.push(e instanceof Error ? e.message : `${file.name} could not be read.`);
      }
    }
    if (added.length) {
      // Append rather than replace: an order someone has just arranged should
      // survive dropping in one more photo.
      setItems((prev) => [...prev, ...added].slice(0, MAX_PHOTOS));
    }
    if (failures.length) setError(failures.join(" "));
  }, []);

  const move = useCallback((id: string, by: number) => {
    setResult(null);
    setItems((prev) => {
      const at = prev.findIndex((p) => p.id === id);
      const to = at + by;
      if (at < 0 || to < 0 || to >= prev.length) return prev;
      const next = prev.slice();
      const [item] = next.splice(at, 1);
      next.splice(to, 0, item);
      return next;
    });
  }, []);

  const dropOn = useCallback(
    (targetId: string) => {
      const sourceId = dragId;
      setDragId(null);
      if (!sourceId || sourceId === targetId) return;
      setResult(null);
      setItems((prev) => {
        const from = prev.findIndex((p) => p.id === sourceId);
        const to = prev.findIndex((p) => p.id === targetId);
        if (from < 0 || to < 0) return prev;
        const next = prev.slice();
        const [item] = next.splice(from, 1);
        next.splice(to, 0, item);
        return next;
      });
    },
    [dragId],
  );

  const remove = useCallback((id: string) => {
    setResult(null);
    setOpenId((cur) => (cur === id ? null : cur));
    setItems((prev) => {
      const gone = prev.find((p) => p.id === id);
      if (gone) {
        URL.revokeObjectURL(gone.url);
        live.current.urls.delete(gone.url);
        gone.bitmap.close();
        live.current.bitmaps.delete(gone.bitmap);
      }
      return prev.filter((p) => p.id !== id);
    });
  }, []);

  const patch = useCallback((id: string, change: Partial<Item>) => {
    setResult(null);
    setItems((prev) => prev.map((p) => (p.id === id ? { ...p, ...change } : p)));
  }, []);

  const setAllFits = useCallback((fit: FitMode) => {
    setResult(null);
    setItems((prev) => prev.map((p) => ({ ...p, fit })));
  }, []);

  const clearAll = useCallback(() => {
    setResult(null);
    setError(null);
    setOpenId(null);
    setItems((prev) => {
      for (const item of prev) {
        URL.revokeObjectURL(item.url);
        live.current.urls.delete(item.url);
        item.bitmap.close();
        live.current.bitmaps.delete(item.bitmap);
      }
      return [];
    });
  }, []);

  /* -------------------------------------------------------------- layout ---- */

  const ratio = useMemo(() => {
    if (aspectId === "custom") {
      const w = Number(customW);
      const h = Number(customH);
      if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) return w / h;
      return 1;
    }
    return ASPECT_PRESETS.find((a) => a.id === aspectId)?.ratio ?? 1;
  }, [aspectId, customW, customH]);

  const longEdge = SIZE_OPTIONS.find((s) => s.id === sizeId)?.px ?? 2048;
  const canvasSize = useMemo(() => canvasFor(ratio, longEdge), [ratio, longEdge]);

  const plan = useMemo(
    () =>
      layoutCollage({
        count: items.length,
        width: canvasSize.width,
        height: canvasSize.height,
        spacing,
        padding,
        family,
        ratios: items.map((i) => i.width / i.height),
        featureIndex,
      }),
    [items, canvasSize, spacing, padding, family, featureIndex],
  );

  const style = useMemo<Style>(
    () => ({ spacing, padding, radius, background, transparent }),
    [spacing, padding, radius, background, transparent],
  );

  // Redraw the preview whenever anything it depends on moves. No state is set
  // here, so this stays a pure side effect on a canvas the component owns.
  useEffect(() => {
    const canvas = previewRef.current;
    if (!canvas || plan.cells.length === 0) return;
    const scale = Math.min(1, PREVIEW_EDGE / Math.max(plan.width, plan.height));
    paint(canvas, plan, items, style, scale);
  }, [plan, items, style]);

  /* -------------------------------------------------------------- export ---- */

  const save = useCallback(async () => {
    if (!items.length || busy) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const canvas = document.createElement("canvas");
      paint(canvas, plan, items, style, 1);
      const blob = await encode(canvas, format, quality);
      const ext = format === "image/jpeg" ? "jpg" : format === "image/webp" ? "webp" : "png";
      download(blob, `${stem(items[0].file.name)}-collage.${ext}`);
      setResult({ size: blob.size, w: canvas.width, h: canvas.height });
      canvas.width = 0;
      canvas.height = 0;
    } catch (e) {
      setError(e instanceof Error ? e.message : "The collage could not be saved.");
    } finally {
      setBusy(false);
    }
  }, [items, busy, plan, style, format, quality]);

  /* ----------------------------------------------------------------- UI ---- */

  const lossyAlpha = transparent && format === "image/jpeg";
  const aspectOptions = useMemo(
    () => [
      ...ASPECT_PRESETS.map((a) => ({ id: a.id, label: a.label, title: a.hint })),
      { id: "custom", label: "Custom", title: "Any ratio you like" },
    ],
    [],
  );

  return (
    <ToolPage
      title="Make a photo collage"
      lede="Put several photos on one canvas — a grid, a mosaic that keeps each photo's own shape, one big picture with the rest beside it, or a simple strip. It is drawn in this tab, so nothing is uploaded and there is no watermark."
    >
      {items.length === 0 ? (
        <div className="space-y-6">
          <DropZone
            multiple
            onFiles={addFiles}
            label="Drop your photos here"
            hint="or click to choose several — they never leave your device"
          />
          <Panel title="What you get">
            <div className="space-y-3">
              <Note>
                Four layouts: an even grid, a feature layout with one large photo, a mosaic
                of justified rows where every photo keeps its own proportions, and a strip
                for before-and-after pairs.
              </Note>
              <Note>
                Square, 4:5, 9:16, 16:9, 3:2 and A4 output, plus any ratio you type. Spacing,
                outer margin, rounded corners and a background colour — including a
                transparent one, which survives into a PNG or WebP.
              </Note>
              <Note>
                Up to {MAX_PHOTOS} photos. Nothing is uploaded: the collage is drawn by your
                own browser and only exists on your device.
              </Note>
            </div>
          </Panel>
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[1.25fr_1fr] lg:items-start">
          {/* ---------------------------------------------------- preview ---- */}
          <div className="space-y-6">
            <Panel title="Preview">
              <div
                className="flex items-center justify-center rounded-[14px] p-3"
                style={
                  transparent
                    ? {
                        // The usual chequerboard, drawn with gradients so it
                        // costs no image and no new dependency.
                        backgroundImage:
                          "linear-gradient(45deg,#e6e1ee 25%,transparent 25%),linear-gradient(-45deg,#e6e1ee 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#e6e1ee 75%),linear-gradient(-45deg,transparent 75%,#e6e1ee 75%)",
                        backgroundSize: "16px 16px",
                        backgroundPosition: "0 0,0 8px,8px -8px,-8px 0",
                        backgroundColor: "#ffffff",
                      }
                    : { background: "var(--color-slab-2)" }
                }
              >
                <canvas
                  ref={previewRef}
                  aria-label={`Collage preview, ${items.length} photos, ${canvasSize.width} by ${canvasSize.height} pixels`}
                  className="h-auto max-h-[62vh] w-auto max-w-full rounded-[8px]"
                />
              </div>
              <p className="mt-3 text-[0.8125rem] text-muted">
                {canvasSize.width} × {canvasSize.height} px
                {plan.family === "mosaic" && plan.rows
                  ? ` · ${plan.rows} ${plan.rows === 1 ? "row" : "rows"}, each ${Math.round(plan.rowHeight ?? 0)} px tall`
                  : plan.cols && plan.rows
                    ? ` · ${plan.cols} × ${plan.rows}`
                    : ""}
              </p>
            </Panel>

            {/* -------------------------------------------------- photos ---- */}
            <Panel title={`${items.length} ${items.length === 1 ? "photo" : "photos"}, in this order`}>
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {items.map((item, index) => (
                  <li
                    key={item.id}
                    draggable
                    onDragStart={() => setDragId(item.id)}
                    onDragEnd={() => setDragId(null)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      dropOn(item.id);
                    }}
                    className={`rounded-[14px] bg-night p-2 ring-1 transition-opacity ${
                      dragId === item.id ? "opacity-40 ring-violet" : "ring-edge"
                    }`}
                  >
                    <div className="relative aspect-square overflow-hidden rounded-[10px] bg-slab-2">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={item.url}
                        alt={item.file.name}
                        className={`h-full w-full ${item.fit === "cover" ? "object-cover" : "object-contain"}`}
                        style={
                          item.fit === "cover"
                            ? { objectPosition: `${item.fx * 100}% ${item.fy * 100}%` }
                            : undefined
                        }
                        draggable={false}
                      />
                      <span className="absolute left-1.5 top-1.5 rounded-full bg-violet px-2 py-0.5 text-[0.75rem] font-bold text-on-violet">
                        {index + 1}
                      </span>
                      {family === "feature" && index === featureIndex && (
                        <span className="absolute right-1.5 top-1.5 rounded-full bg-night px-2 py-0.5 text-[0.75rem] font-bold text-bright ring-1 ring-coral">
                          big
                        </span>
                      )}
                    </div>
                    <p className="mt-2 truncate text-[0.8125rem] text-dim" title={item.file.name}>
                      {item.file.name}
                    </p>
                    <p className="text-[0.75rem] text-muted">
                      {item.width} × {item.height}
                    </p>

                    <div className="mt-2 flex gap-1">
                      <button
                        type="button"
                        onClick={() => move(item.id, -1)}
                        disabled={index === 0 || busy}
                        aria-label={`Move ${item.file.name} earlier`}
                        className="flex-1 rounded-[8px] bg-slab py-1.5 text-[0.8125rem] font-semibold text-dim ring-1 ring-edge enabled:hover:text-bright disabled:opacity-35"
                      >
                        ←
                      </button>
                      <button
                        type="button"
                        onClick={() => move(item.id, 1)}
                        disabled={index === items.length - 1 || busy}
                        aria-label={`Move ${item.file.name} later`}
                        className="flex-1 rounded-[8px] bg-slab py-1.5 text-[0.8125rem] font-semibold text-dim ring-1 ring-edge enabled:hover:text-bright disabled:opacity-35"
                      >
                        →
                      </button>
                      <button
                        type="button"
                        onClick={() => setOpenId(openId === item.id ? null : item.id)}
                        aria-expanded={openId === item.id}
                        aria-label={`Framing options for ${item.file.name}`}
                        className="flex-1 rounded-[8px] bg-slab py-1.5 text-[0.8125rem] font-semibold text-dim ring-1 ring-edge hover:text-bright"
                      >
                        Frame
                      </button>
                      <button
                        type="button"
                        onClick={() => remove(item.id)}
                        disabled={busy}
                        aria-label={`Remove ${item.file.name}`}
                        className="flex-1 rounded-[8px] bg-slab py-1.5 text-[0.8125rem] font-semibold text-coral ring-1 ring-edge enabled:hover:bg-coral-dim disabled:opacity-35"
                      >
                        ✕
                      </button>
                    </div>

                    {openId === item.id && (
                      <div className="mt-2 space-y-2 rounded-[10px] bg-slab p-2 ring-1 ring-edge">
                        <Chips
                          options={FIT_OPTIONS}
                          value={item.fit}
                          onChange={(v) => patch(item.id, { fit: v })}
                        />
                        {item.fit === "cover" && (
                          <>
                            <label className="block">
                              <span className="mb-1 block text-[0.75rem] font-semibold text-dim">
                                Focus left/right · {Math.round(item.fx * 100)}%
                              </span>
                              <Slider
                                value={Math.round(item.fx * 100)}
                                min={0}
                                max={100}
                                onChange={(v) => patch(item.id, { fx: v / 100 })}
                              />
                            </label>
                            <label className="block">
                              <span className="mb-1 block text-[0.75rem] font-semibold text-dim">
                                Focus up/down · {Math.round(item.fy * 100)}%
                              </span>
                              <Slider
                                value={Math.round(item.fy * 100)}
                                min={0}
                                max={100}
                                onChange={(v) => patch(item.id, { fy: v / 100 })}
                              />
                            </label>
                          </>
                        )}
                        {family === "feature" && (
                          <button
                            type="button"
                            onClick={() => setFeatureIndex(index)}
                            disabled={index === featureIndex}
                            className="w-full rounded-[8px] bg-night py-1.5 text-[0.8125rem] font-semibold text-dim ring-1 ring-edge enabled:hover:text-bright disabled:opacity-35"
                          >
                            {index === featureIndex ? "This is the big one" : "Make this the big one"}
                          </button>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
              <p className="mt-4 text-[0.8125rem] text-muted">
                Use ← and → to change the order, or drag one thumbnail onto another to move
                it there. <strong className="font-semibold text-dim">Frame</strong> decides
                whether a photo fills its cell or fits inside it, and where a filled photo is
                cropped from.
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                <Button tone="quiet" onClick={() => setAllFits("cover")}>
                  Fill every cell
                </Button>
                <Button tone="quiet" onClick={() => setAllFits("contain")}>
                  Show every photo whole
                </Button>
                <Button tone="quiet" onClick={clearAll}>
                  Start over
                </Button>
              </div>
            </Panel>

            {items.length < MAX_PHOTOS ? (
              <DropZone
                multiple
                onFiles={addFiles}
                label="Add more photos"
                hint="they go on the end, so the order you have stays put"
              />
            ) : (
              <Note>
                That is {MAX_PHOTOS} photos, as many as this page takes. Beyond that the cells
                are smaller than a thumbnail and nobody can see what is in them.
              </Note>
            )}
          </div>

          {/* ---------------------------------------------------- options ---- */}
          <div className="space-y-6">
            <Panel title="Layout">
              <Row label="Arrangement">
                <Chips options={FAMILY_OPTIONS} value={family} onChange={setFamily} />
              </Row>
              {family === "mosaic" && (
                <Note>
                  Rows are all the same height and every photo keeps its own proportions, so a
                  row with room to spare is centred rather than stretched. Nothing is ever
                  distorted.
                </Note>
              )}
              {family === "feature" && (
                <Note>
                  Photo {featureIndex + 1} gets the large cell. Open{" "}
                  <strong className="font-semibold text-dim">Frame</strong> on any photo to
                  hand it over.
                </Note>
              )}
              <div className="mt-4">
                <Row label="Shape">
                  <Chips options={aspectOptions} value={aspectId} onChange={setAspectId} />
                </Row>
              </div>
              {aspectId === "custom" && (
                <div className="flex items-end gap-2">
                  <label className="flex-1">
                    <span className="mb-2 block text-[0.875rem] font-semibold text-dim">Width</span>
                    <TextInput
                      type="number"
                      min={1}
                      value={customW}
                      onChange={(e) => setCustomW(e.target.value)}
                    />
                  </label>
                  <span className="pb-3 text-dim">:</span>
                  <label className="flex-1">
                    <span className="mb-2 block text-[0.875rem] font-semibold text-dim">Height</span>
                    <TextInput
                      type="number"
                      min={1}
                      value={customH}
                      onChange={(e) => setCustomH(e.target.value)}
                    />
                  </label>
                </div>
              )}
              <Row label="Longest edge">
                <Chips
                  options={SIZE_OPTIONS.map((s) => ({ id: s.id, label: s.label }))}
                  value={sizeId}
                  onChange={setSizeId}
                />
              </Row>
            </Panel>

            <Panel title="Look">
              <Row label={`Gap between photos · ${spacing} px`}>
                <Slider value={spacing} min={0} max={80} onChange={setSpacing} />
              </Row>
              <Row label={`Outer margin · ${padding} px`}>
                <Slider value={padding} min={0} max={120} onChange={setPadding} />
              </Row>
              <Row label={`Corner rounding · ${radius} px`}>
                <Slider value={radius} min={0} max={80} onChange={setRadius} />
              </Row>
              <Row label="Background">
                <div className="flex items-center gap-3">
                  <input
                    type="color"
                    value={background}
                    disabled={transparent}
                    aria-label="Background colour"
                    onChange={(e) => setBackground(e.target.value)}
                    className="h-10 w-14 cursor-pointer rounded-[10px] border border-edge bg-night disabled:opacity-40"
                  />
                  <TextInput
                    value={background}
                    disabled={transparent}
                    aria-label="Background colour as a hex code"
                    onChange={(e) => setBackground(e.target.value)}
                    className="flex-1"
                  />
                </div>
              </Row>
              <label className="flex items-center gap-2.5 text-[0.9375rem] text-dim">
                <input
                  type="checkbox"
                  checked={transparent}
                  onChange={(e) => setTransparent(e.target.checked)}
                  className="h-4 w-4 accent-[var(--color-violet)]"
                />
                Transparent background
              </label>
            </Panel>

            <Panel title="Save">
              <Row label="Format">
                <Chips options={FORMAT_OPTIONS} value={format} onChange={setFormat} />
              </Row>
              {format !== "image/png" && (
                <Row label={`Quality · ${quality}`}>
                  <Slider value={quality} min={40} max={100} onChange={setQuality} />
                </Row>
              )}
              {lossyAlpha && (
                <div className="mb-4">
                  <Warn>
                    A JPG cannot hold transparency — the empty areas would come out black.
                    Choose PNG or WebP, or turn the transparent background off.
                  </Warn>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-3 fixed inset-x-0 bottom-0 z-30 border-t border-edge bg-night/95 px-5 py-3 backdrop-blur-sm sm:static sm:z-auto sm:border-0 sm:bg-transparent sm:px-0 sm:py-0 sm:backdrop-blur-none">
                <Button onClick={save} disabled={busy || lossyAlpha}>
                  {busy ? "Drawing…" : "Download the collage"}
                </Button>
              </div>
              <div className="mt-4 space-y-3">
                {error && <Warn>{error}</Warn>}
                {result && (
                  <Ok>
                    Saved {result.w} × {result.h} px, {bytes(result.size)}.
                  </Ok>
                )}
                <Note>
                  The file is drawn at the full size above, not at the preview&apos;s
                  resolution. Everything happens in this tab — no upload, no account, no
                  watermark.
                </Note>
              </div>
            </Panel>
          </div>
        </div>
      )}
    </ToolPage>
  );
}
