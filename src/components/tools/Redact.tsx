"use client";

import { useCallback, useEffect, useRef, useState } from "react";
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
  toCanvas,
} from "./ToolShell";
import {
  applyAll,
  regionBox,
  residual,
  scaleRegion,
  type RedactMode,
  type Region,
  type RegionKind,
  type Residual,
} from "../../editor/redact";
import { encode, type EncodeFormat } from "../../editor/encode";
import { describeMetadata, readExif, type ExifData } from "../../editor/exif";

/**
 * Blur, pixelate or black out part of a photo — and mean it.
 *
 * Two things make this page worth having rather than sending people to the
 * editor. The first is that it is the one job where "nothing is uploaded" and
 * the job itself are the same sentence: you are hiding a face, a number plate,
 * an address or a bank card precisely because it is sensitive, and every
 * competitor asks you to post that file to their server first.
 *
 * The second is that the three ways of hiding are not equally safe and the
 * rest of the web pretends they are. Blur and pixelation keep a reduced copy
 * of what was there; against digits and short text that is often enough to
 * guess back. So the page says it, and after an export it *measures* what
 * survived — by decoding the finished file again and counting the distinct
 * tones left inside each region — rather than offering a green tick on faith.
 */

/* ---------------------------------------------------------------- state ---- */

type Source = {
  file: File;
  bitmap: ImageBitmap;
  width: number;
  height: number;
};

type Meta = {
  exif: ExifData | null;
  describe: Awaited<ReturnType<typeof describeMetadata>>;
};

type Verified = {
  size: number;
  width: number;
  height: number;
  format: EncodeFormat;
  /** Metadata found in the finished file. */
  after: Awaited<ReturnType<typeof describeMetadata>>;
  /** What survived inside each region, measured on the decoded output. */
  regions: Array<{ id: string; mode: RedactMode; stat: Residual }>;
};

const PREVIEW_EDGE = 1100;

const KINDS: ReadonlyArray<{ id: RegionKind; label: string; title: string }> = [
  { id: "rect", label: "Rectangle", title: "Drag a box — best for plates, text and documents" },
  { id: "ellipse", label: "Ellipse", title: "Drag an oval — best for faces" },
  { id: "brush", label: "Brush", title: "Paint over an awkward shape" },
];

const MODES: ReadonlyArray<{ id: RedactMode; label: string; title: string }> = [
  { id: "fill", label: "Solid fill", title: "A flat block. Nothing of the original survives." },
  { id: "pixelate", label: "Pixelate", title: "Mosaic blocks. Reduced, not removed." },
  { id: "blur", label: "Blur", title: "Softened. Reduced, not removed." },
];

const FORMATS: ReadonlyArray<{ id: EncodeFormat; label: string; ext: string; lossy: boolean }> = [
  { id: "image/png", label: "PNG", ext: "png", lossy: false },
  { id: "image/jpeg", label: "JPG", ext: "jpg", lossy: true },
  { id: "image/webp", label: "WebP", ext: "webp", lossy: true },
];

function newId(): string {
  return Math.random().toString(36).slice(2, 10);
}

function modeLabel(m: RedactMode): string {
  return MODES.find((x) => x.id === m)?.label ?? m;
}

/* ------------------------------------------------------------- component ---- */

export default function Redact() {
  const [source, setSource] = useState<Source | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [regions, setRegions] = useState<Region[]>([]);
  const [past, setPast] = useState<Region[][]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<Region | null>(null);

  const [kind, setKind] = useState<RegionKind>("rect");
  const [mode, setMode] = useState<RedactMode>("fill");
  const [block, setBlock] = useState(16);
  const [radius, setRadius] = useState(14);
  const [stroke, setStroke] = useState(48);
  const [fill, setFill] = useState("#16101c");

  const [format, setFormat] = useState<EncodeFormat>("image/png");
  const [quality, setQuality] = useState(90);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Verified | null>(null);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragging = useRef(false);
  // The decoded bitmap is a resource, not state: it is released here, in an
  // event handler, so that no state updater ever has a side effect. React may
  // call an updater more than once, and an updater that closes a bitmap or
  // pushes an undo step would do it twice.
  const live = useRef<ImageBitmap | null>(null);

  /* ------------------------------------------------------------- load ---- */

  const load = useCallback(async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    setError(null);
    setResult(null);
    try {
      const bitmap = await decode(file);
      live.current?.close();
      live.current = bitmap;
      setSource({ file, bitmap, width: bitmap.width, height: bitmap.height });
      setRegions([]);
      setPast([]);
      setSelected(null);
      const [exif, describe] = await Promise.all([readExif(file), describeMetadata(file)]);
      setMeta({ exif, describe });
    } catch (e) {
      setError(e instanceof Error ? e.message : "That photo could not be opened.");
    }
  }, []);

  const reset = useCallback(() => {
    live.current?.close();
    live.current = null;
    setSource(null);
    setMeta(null);
    setRegions([]);
    setPast([]);
    setSelected(null);
    setResult(null);
    setError(null);
  }, []);

  /* ----------------------------------------------------------- regions ---- */

  // Every change to the region list goes through here so undo is one stack and
  // never misses a step.
  const commit = useCallback(
    (next: Region[]) => {
      setPast((p) => [...p.slice(-29), regions]);
      setRegions(next);
      setResult(null);
    },
    [regions],
  );

  const undo = useCallback(() => {
    if (past.length === 0) return;
    setRegions(past[past.length - 1]);
    setPast(past.slice(0, -1));
    setResult(null);
  }, [past]);

  const removeRegion = useCallback(
    (id: string) => {
      commit(regions.filter((r) => r.id !== id));
      setSelected((s) => (s === id ? null : s));
    },
    [commit, regions],
  );

  const patch = useCallback(
    (id: string, change: Partial<Region>) => {
      commit(regions.map((r) => (r.id === id ? { ...r, ...change } : r)));
    },
    [commit, regions],
  );

  const defaults = useCallback(
    (): Pick<Region, "mode" | "strength" | "fill" | "stroke"> => ({
      mode,
      strength: mode === "pixelate" ? block : mode === "blur" ? radius : 0,
      fill,
      stroke,
    }),
    [mode, block, radius, fill, stroke],
  );

  /** Place a region in the middle of the photo — the keyboard-only route in. */
  const addCentred = useCallback(() => {
    if (!source) return;
    const w = Math.round(source.width * 0.3);
    const h = Math.round(source.height * 0.2);
    const r: Region = {
      id: newId(),
      kind: kind === "brush" ? "rect" : kind,
      x: Math.round((source.width - w) / 2),
      y: Math.round((source.height - h) / 2),
      w,
      h,
      points: [],
      ...defaults(),
    };
    commit([...regions, r]);
    setSelected(r.id);
  }, [source, kind, defaults, commit, regions]);

  /* ------------------------------------------------------------ canvas ---- */

  const scale = source ? Math.min(1, PREVIEW_EDGE / Math.max(source.width, source.height)) : 1;

  // Repaint whenever anything visible changes. The preview is the real
  // redaction, run on a scaled copy: the export repeats it at full size.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !source) return;
    const w = Math.max(1, Math.round(source.width * scale));
    const h = Math.max(1, Math.round(source.height * scale));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;

    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(source.bitmap, 0, 0, w, h);

    if (regions.length > 0) {
      const data = ctx.getImageData(0, 0, w, h);
      applyAll(
        data,
        regions.map((r) => scaleRegion(r, scale)),
      );
      ctx.putImageData(data, 0, 0);
    }

    // Outlines, drawn on the preview only — they are never part of an export.
    const line = Math.max(1, Math.round(w / 500));
    for (const r of regions) {
      const b = regionBox(scaleRegion(r, scale));
      ctx.lineWidth = line;
      ctx.strokeStyle = r.id === selected ? "#5a46d6" : "rgba(90,70,214,0.45)";
      ctx.setLineDash(r.id === selected ? [] : [line * 4, line * 3]);
      ctx.strokeRect(b.x - line, b.y - line, b.w + line * 2, b.h + line * 2);
    }
    if (draft) {
      const b = regionBox(scaleRegion(draft, scale));
      ctx.lineWidth = line;
      ctx.setLineDash([line * 3, line * 3]);
      ctx.strokeStyle = "#c75429";
      ctx.strokeRect(b.x, b.y, b.w, b.h);
    }
    ctx.setLineDash([]);
  }, [source, regions, draft, selected, scale]);

  const pointAt = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const canvas = canvasRef.current;
      if (!canvas || !source) return { x: 0, y: 0 };
      const rect = canvas.getBoundingClientRect();
      const x = ((e.clientX - rect.left) / rect.width) * source.width;
      const y = ((e.clientY - rect.top) / rect.height) * source.height;
      return {
        x: Math.min(source.width, Math.max(0, x)),
        y: Math.min(source.height, Math.max(0, y)),
      };
    },
    [source],
  );

  const onDown = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (!source || busy) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      dragging.current = true;
      const p = pointAt(e);
      setDraft({
        id: newId(),
        kind,
        x: p.x,
        y: p.y,
        w: 0,
        h: 0,
        points: kind === "brush" ? [p] : [],
        ...defaults(),
      });
    },
    [source, busy, pointAt, kind, defaults],
  );

  const onMove = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (!dragging.current) return;
      const p = pointAt(e);
      setDraft((d) => {
        if (!d) return d;
        if (d.kind === "brush") return { ...d, points: [...d.points, p] };
        return { ...d, w: p.x - d.x, h: p.y - d.y };
      });
    },
    [pointAt],
  );

  const onUp = useCallback(() => {
    if (!dragging.current) return;
    dragging.current = false;
    const d = draft;
    setDraft(null);
    if (!d) return;
    const b = regionBox(d);
    const enough = d.kind === "brush" ? d.points.length > 1 : b.w >= 4 && b.h >= 4;
    if (!enough) return;
    const fixed: Region = d.kind === "brush" ? d : { ...d, x: b.x, y: b.y, w: b.w, h: b.h };
    commit([...regions, fixed]);
    setSelected(fixed.id);
  }, [draft, regions, commit]);

  /** Arrows move the selected region, Shift+arrows resize it. No mouse needed. */
  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLCanvasElement>) => {
      if (!source) return;
      if ((e.key === "z" || e.key === "Z") && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        undo();
        return;
      }
      const sel = regions.find((r) => r.id === selected) ?? regions[regions.length - 1];
      if (!sel) return;
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        removeRegion(sel.id);
        return;
      }
      const dirs: Record<string, [number, number]> = {
        ArrowLeft: [-1, 0],
        ArrowRight: [1, 0],
        ArrowUp: [0, -1],
        ArrowDown: [0, 1],
      };
      const d = dirs[e.key];
      if (!d) return;
      e.preventDefault();
      if (sel.id !== selected) setSelected(sel.id);
      // One per cent of the long edge per press, or a single pixel with Alt.
      const step = e.altKey ? 1 : Math.max(1, Math.round(Math.max(source.width, source.height) / 100));
      if (e.shiftKey) {
        if (sel.kind === "brush") return;
        patch(sel.id, {
          w: Math.max(4, sel.w + d[0] * step),
          h: Math.max(4, sel.h + d[1] * step),
        });
      } else if (sel.kind === "brush") {
        patch(sel.id, {
          points: sel.points.map((p) => ({ x: p.x + d[0] * step, y: p.y + d[1] * step })),
        });
      } else {
        patch(sel.id, { x: sel.x + d[0] * step, y: sel.y + d[1] * step });
      }
    },
    [source, regions, selected, patch, removeRegion, undo],
  );

  /* ------------------------------------------------------------ export ---- */

  const save = useCallback(async () => {
    if (!source || busy || regions.length === 0) return;
    setBusy(true);
    setError(null);
    setResult(null);
    const canvas = toCanvas(source.bitmap);
    try {
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("This browser would not give us a canvas to draw on.");
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
      // The pixels are overwritten inside the ImageData, then that ImageData
      // becomes the file. There is no layer: what was under a region is gone
      // before anything is encoded.
      applyAll(data, regions);
      ctx.putImageData(data, 0, 0);

      const blob = await encode(canvas, format, quality / 100);

      // Check the finished file rather than our own intentions: decode it
      // again and measure what is actually inside each region.
      const after = await describeMetadata(blob);
      const back = await createImageBitmap(blob);
      const probe = document.createElement("canvas");
      probe.width = back.width;
      probe.height = back.height;
      const pctx = probe.getContext("2d", { willReadFrequently: true });
      let stats: Verified["regions"] = [];
      if (pctx) {
        pctx.drawImage(back, 0, 0);
        const out = pctx.getImageData(0, 0, probe.width, probe.height);
        stats = regions.map((r) => ({ id: r.id, mode: r.mode, stat: residual(out, r) }));
      }
      back.close();
      probe.width = 0;
      probe.height = 0;

      const ext = FORMATS.find((f) => f.id === format)?.ext ?? "png";
      download(blob, `${stem(source.file.name)}-redacted.${ext}`);
      setResult({
        size: blob.size,
        width: canvas.width,
        height: canvas.height,
        format,
        after,
        regions: stats,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "The redacted photo could not be saved.");
    } finally {
      canvas.width = 0;
      canvas.height = 0;
      setBusy(false);
    }
  }, [source, busy, regions, format, quality]);

  /* ---------------------------------------------------------------- UI ---- */

  const sel = regions.find((r) => r.id === selected) ?? null;
  const risky = regions.filter((r) => r.mode !== "fill");
  const lossy = FORMATS.find((f) => f.id === format)?.lossy ?? false;
  const gps = meta?.exif?.gps ?? null;

  return (
    <ToolPage
      title="Blur a face in a photo"
      lede="Blur, pixelate or black out a face, a number plate, an address or a bank card — in this tab, on your own device. The photo is never uploaded, and the hidden pixels are destroyed in the file you download, not covered over."
    >
      {!source ? (
        <div className="space-y-6">
          <DropZone
            onFiles={load}
            label="Drop the photo you need to redact"
            hint="or click to choose one — it is opened by this tab and never uploaded"
          />
          {error && <Warn>{error}</Warn>}
          <Copy />
        </div>
      ) : (
        <div className="space-y-6">
          {gps && (
            <Warn>
              This photo records where it was taken: {gps.lat.toFixed(5)}, {gps.lon.toFixed(5)}.
              Hiding a face does nothing about that. The file you download from here has no
              metadata at all — the location, the camera and the timestamp are dropped as part of
              the export, and you cannot keep them on this page.
            </Warn>
          )}

          <div className="grid gap-6 lg:grid-cols-[1.3fr_1fr] lg:items-start">
            {/* ------------------------------------------------ canvas ---- */}
            <div className="space-y-6">
              <Panel title="Draw over what you need to hide">
                <div className="rounded-[14px] bg-slab-2 p-3">
                  <canvas
                    ref={canvasRef}
                    tabIndex={0}
                    role="img"
                    aria-label={`${source.file.name}, ${source.width} by ${source.height} pixels, with ${regions.length} ${regions.length === 1 ? "region" : "regions"} hidden. Focus this and use the arrow keys to move the selected region, Shift with the arrow keys to resize it, Delete to remove it.`}
                    onPointerDown={onDown}
                    onPointerMove={onMove}
                    onPointerUp={onUp}
                    onPointerCancel={onUp}
                    onKeyDown={onKeyDown}
                    className="mx-auto block h-auto max-h-[62vh] w-auto max-w-full touch-none rounded-[8px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-violet)]"
                  />
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <Button tone="quiet" onClick={addCentred}>
                    Add a region in the middle
                  </Button>
                  <Button tone="quiet" onClick={undo} disabled={past.length === 0}>
                    Undo
                  </Button>
                  <Button tone="quiet" onClick={reset}>
                    Start over
                  </Button>
                  <span className="text-[0.8125rem] text-muted">
                    {source.width} × {source.height} px · preview at {Math.round(scale * 100)}%
                  </span>
                </div>
                <div className="mt-3">
                  <Note>
                    Drag on the photo to cover something. Without a mouse: add a region in the
                    middle, click into the canvas (or Tab to it), then use the arrow keys to move
                    it, Shift with the arrow keys to resize it, Alt for single pixels, and Delete
                    to remove it. Every region also has typed X, Y, width and height below.
                  </Note>
                </div>
              </Panel>

              <Panel title={`${regions.length} ${regions.length === 1 ? "region" : "regions"}`}>
                {regions.length === 0 ? (
                  <Note>Nothing is hidden yet. Drag a box over the photo above.</Note>
                ) : (
                  <ul className="space-y-3">
                    {regions.map((r, i) => {
                      const b = regionBox(r);
                      const blocks =
                        r.mode === "pixelate"
                          ? {
                              across: Math.ceil(b.w / Math.max(2, r.strength)),
                              down: Math.ceil(b.h / Math.max(2, r.strength)),
                            }
                          : null;
                      return (
                        <li
                          key={r.id}
                          className={`rounded-[12px] p-3 ring-1 ${r.id === selected ? "bg-night ring-violet" : "bg-night ring-edge"}`}
                        >
                          <div className="flex flex-wrap items-center gap-3">
                            <button
                              type="button"
                              onClick={() => setSelected(r.id)}
                              aria-pressed={r.id === selected}
                              className="text-[0.9375rem] font-semibold text-bright underline-offset-4 hover:underline"
                            >
                              {i + 1}. {KINDS.find((k) => k.id === r.kind)?.label} ·{" "}
                              {modeLabel(r.mode)}
                            </button>
                            <span className="text-[0.8125rem] text-muted">
                              {Math.round(b.w)} × {Math.round(b.h)} px
                              {blocks ? ` · ${blocks.across} × ${blocks.down} blocks` : ""}
                            </span>
                            <button
                              type="button"
                              onClick={() => removeRegion(r.id)}
                              aria-label={`Remove region ${i + 1}`}
                              className="ml-auto rounded-full bg-slab px-3 py-1 text-[0.8125rem] font-semibold text-dim ring-1 ring-edge hover:text-bright"
                            >
                              Remove
                            </button>
                          </div>
                          {blocks && blocks.across >= 6 && (
                            <p className="mt-2 text-[0.8125rem] leading-[1.5] text-dim">
                              {blocks.across} × {blocks.down} blocks of the original still show
                              through. If this is text, digits or a plate, switch it to solid
                              fill.
                            </p>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Panel>

              {meta && (
                <Panel title="What the original carried">
                  <Note>
                    {meta.describe.exif || meta.describe.xmp || meta.describe.comment
                      ? `${bytes(meta.describe.bytes)} of metadata${meta.describe.gps ? ", including GPS coordinates" : ""}${meta.exif?.camera?.model ? `, camera ${meta.exif.camera.model}` : ""}${meta.exif?.shot?.dateTaken ? `, taken ${meta.exif.shot.dateTaken}` : ""}. None of it is written to your download.`
                      : "No Exif, GPS or comments found in this file. Your download has none either."}
                  </Note>
                </Panel>
              )}
            </div>

            {/* ----------------------------------------------- controls ---- */}
            <div className="space-y-6">
              <Panel title="How to hide it">
                <Row label="Shape to draw">
                  <Chips options={KINDS} value={kind} onChange={setKind} />
                </Row>
                <Row label={sel ? `Method for region ${regions.indexOf(sel) + 1}` : "Method"}>
                  <Chips
                    options={MODES}
                    value={sel ? sel.mode : mode}
                    onChange={(m) => {
                      setMode(m);
                      if (sel) {
                        patch(sel.id, {
                          mode: m,
                          strength: m === "pixelate" ? block : m === "blur" ? radius : 0,
                        });
                      }
                    }}
                  />
                </Row>

                {(sel ? sel.mode : mode) === "pixelate" && (
                  <Row label={`Block size — ${sel ? Math.round(sel.strength) : block} px`}>
                    <Slider
                      value={sel ? Math.round(sel.strength) : block}
                      min={4}
                      max={160}
                      onChange={(v) => {
                        setBlock(v);
                        if (sel && sel.mode === "pixelate") patch(sel.id, { strength: v });
                      }}
                    />
                  </Row>
                )}

                {(sel ? sel.mode : mode) === "blur" && (
                  <Row label={`Blur radius — ${sel ? Math.round(sel.strength) : radius} px`}>
                    <Slider
                      value={sel ? Math.round(sel.strength) : radius}
                      min={2}
                      max={120}
                      onChange={(v) => {
                        setRadius(v);
                        if (sel && sel.mode === "blur") patch(sel.id, { strength: v });
                      }}
                    />
                  </Row>
                )}

                {(sel ? sel.mode : mode) === "fill" && (
                  <Row label="Fill colour">
                    <div className="flex items-center gap-3">
                      <input
                        type="color"
                        value={sel ? sel.fill : fill}
                        aria-label="Fill colour"
                        onChange={(e) => {
                          setFill(e.target.value);
                          if (sel && sel.mode === "fill") patch(sel.id, { fill: e.target.value });
                        }}
                        className="h-10 w-14 shrink-0 cursor-pointer rounded-[10px] border border-edge bg-night"
                      />
                      <TextInput
                        value={sel ? sel.fill : fill}
                        aria-label="Fill colour as a hex code"
                        onChange={(e) => {
                          const v = e.target.value;
                          setFill(v);
                          if (sel && sel.mode === "fill" && /^#[0-9a-f]{6}$/i.test(v)) {
                            patch(sel.id, { fill: v });
                          }
                        }}
                      />
                    </div>
                  </Row>
                )}

                {kind === "brush" && !sel && (
                  <Row label={`Brush width — ${stroke} px`}>
                    <Slider value={stroke} min={8} max={400} onChange={setStroke} />
                  </Row>
                )}

                <div className="mt-4">
                  {(sel ? sel.mode : mode) === "fill" ? (
                    <Ok>
                      A solid fill replaces every pixel with one colour. There is nothing left to
                      recover, whatever the photo contained.
                    </Ok>
                  ) : (
                    <Warn>
                      {modeLabel(sel ? sel.mode : mode)} leaves a reduced copy of the original
                      behind — the averages, or the softened shape. For a face in a snapshot that
                      is usually fine. For text, digits, a number plate, a signature or a
                      document, it is not: there are only so many candidates, and software can
                      try them all and compare. Use solid fill for those.
                    </Warn>
                  )}
                </div>
              </Panel>

              {sel && (
                <Panel title={`Region ${regions.indexOf(sel) + 1}, by the numbers`}>
                  {sel.kind === "brush" ? (
                    <Note>
                      A brush stroke has no box to type. Move it with the arrow keys while the
                      canvas has focus, or remove it and draw a rectangle instead.
                    </Note>
                  ) : (
                    <div className="grid grid-cols-2 gap-3">
                      {(
                        [
                          ["x", "Left (px)"],
                          ["y", "Top (px)"],
                          ["w", "Width (px)"],
                          ["h", "Height (px)"],
                        ] as const
                      ).map(([key, label]) => (
                        <Row key={key} label={label}>
                          <TextInput
                            type="number"
                            value={Math.round(sel[key])}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              if (Number.isFinite(v)) patch(sel.id, { [key]: v });
                            }}
                          />
                        </Row>
                      ))}
                    </div>
                  )}
                </Panel>
              )}

              <Panel title="Save it">
                <Row label="Format">
                  <Chips
                    options={FORMATS.map((f) => ({ id: f.id, label: f.label }))}
                    value={format}
                    onChange={setFormat}
                  />
                </Row>
                {lossy && (
                  <>
                    <Row label={`Quality — ${quality}`}>
                      <Slider value={quality} min={40} max={100} onChange={setQuality} />
                    </Row>
                    <div className="mb-4">
                      <Warn>
                        {FORMATS.find((f) => f.id === format)?.label} is lossy. Heavy compression
                        rings around a hard redaction edge, and those ripples trace the shape of
                        what you covered. PNG is the safe default here.
                      </Warn>
                    </div>
                  </>
                )}
                <div className="flex flex-wrap items-center gap-3 fixed inset-x-0 bottom-0 z-30 border-t border-edge bg-night/95 px-5 py-3 backdrop-blur-sm sm:static sm:z-auto sm:border-0 sm:bg-transparent sm:px-0 sm:py-0 sm:backdrop-blur-none">
                  <Button onClick={save} disabled={busy || regions.length === 0}>
                    {busy ? "Working…" : "Redact and download"}
                  </Button>
                  <span className="text-[0.8125rem] text-muted">
                    {bytes(source.file.size)} in · metadata always removed
                  </span>
                </div>
                {regions.length === 0 && (
                  <div className="mt-3">
                    <Note>Draw at least one region first.</Note>
                  </div>
                )}
                {risky.length > 0 && regions.length > 0 && (
                  <div className="mt-3">
                    <Note>
                      {risky.length} of {regions.length}{" "}
                      {regions.length === 1 ? "region uses" : "regions use"} blur or pixelation,
                      which reduce rather than remove.
                    </Note>
                  </div>
                )}
              </Panel>

              {error && <Warn>{error}</Warn>}

              {result && (
                <Panel title="Checked in the file you just downloaded">
                  <div className="space-y-3">
                    <Ok>
                      {result.width} × {result.height} px, {bytes(result.size)}. The file was
                      decoded again after saving and every region re-measured in it — these are
                      the pixels on your disk, not a preview.
                    </Ok>
                    <ul className="space-y-2">
                      {result.regions.map((r, i) => (
                        <li key={r.id} className="text-[0.875rem] leading-[1.6] text-dim">
                          <span className="font-semibold text-bright">
                            Region {i + 1}, {modeLabel(r.mode)}:
                          </span>{" "}
                          {r.stat.pixels === 0
                            ? "outside the photo, nothing written."
                            : r.stat.distinct === 1
                              ? `${r.stat.pixels.toLocaleString()} px, one single colour. Nothing of the original is left.`
                              : r.mode === "fill"
                                ? `${r.stat.pixels.toLocaleString()} px, written as one flat colour — but the ${FORMATS.find((f) => f.id === result.format)?.label} encoder gave it back as ${r.stat.distinct.toLocaleString()} near-identical tones (brightness ±${r.stat.spread.toFixed(1)} of 255). That is compression noise around the block, not the original showing through. Save as PNG and it stays exactly one colour.`
                                : `${r.stat.pixels.toLocaleString()} px, ${r.stat.distinct.toLocaleString()} distinct colours left, brightness varying by ±${r.stat.spread.toFixed(1)} of 255${r.stat.blocks ? `, in a ${r.stat.blocks.across} × ${r.stat.blocks.down} grid` : ""}. That is a reduced version of what was there, not nothing.`}
                        </li>
                      ))}
                    </ul>
                    <Ok>
                      Metadata in the saved file:{" "}
                      {result.after.exif || result.after.gps || result.after.xmp || result.after.comment
                        ? "some remains — this should not happen, please tell us."
                        : `none. No Exif, no GPS, no XMP, no comments — the export writes fresh pixels into a new file and carries nothing across.${result.after.iccProfile ? " The colour profile is still there; it describes the colours, and says nothing about you." : ""}`}
                    </Ok>
                  </div>
                </Panel>
              )}

            </div>
          </div>

          <Copy />
        </div>
      )}
    </ToolPage>
  );
}

/* ----------------------------------------------------------------- copy ---- */

function Copy() {
  return (
    <div className="grid gap-6 md:grid-cols-2">
      <Panel title="Hide a face, a plate or an address">
        <Note>
          Drag a rectangle, an oval or a brush stroke over whatever has to go — a face, a number
          plate, a signature, an account number — and choose how to hide it: a solid block, a
          mosaic or a blur. Add as many regions as you need, undo any of them, then download.
          Nothing is uploaded: your own browser edits the pixels and saves the result, so no
          server ever holds the sensitive photo you are redacting.
        </Note>
      </Panel>
      <Panel title="Blur is not the same as black">
        <Note>
          A solid fill replaces the pixels with one flat colour and nothing can be recovered. Blur
          and pixelation only reduce what is there: against a small set of candidates — digits, a
          plate, short text — software can try them all and match it back. Use solid fill for
          anything written down. The hidden pixels are overwritten before the file is encoded, so
          there is no layer to peel off, and the metadata, GPS included, is dropped.
        </Note>
      </Panel>
    </div>
  );
}
