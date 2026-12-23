"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FONTS,
  drawText,
  measureText,
  newId,
  splitLines,
  strokePolygon,
  textCorners,
  hitText,
  type Align,
  type FontId,
  type TextItem,
  type TextMetrics2,
} from "../../editor/overlay";
import { encode, formatBytes, type EncodeFormat } from "../../editor/encode";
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

/**
 * "Add text to a photo" — type words on a picture and download it.
 *
 * The job is small and the temptation is to build a design tool. What people
 * who search this phrase actually get wrong is legibility: white text on a
 * photograph is white-on-white somewhere. So the controls that are *not*
 * optional here are the outline, the shadow and the background plate, and all
 * three are on the same panel as the colour rather than hidden behind an
 * "effects" tab.
 *
 * Everything is kept in the photo's own pixel coordinates and painted through
 * `drawText`, which the preview and the export call identically — the preview
 * just scales the context first. A 6000 px photo previews at 1100 px and saves
 * at 6000.
 */

const PREVIEW_EDGE = 1100;

const OUT_FORMATS: ReadonlyArray<{ id: EncodeFormat; label: string; ext: string; lossy: boolean }> = [
  { id: "image/jpeg", label: "JPG", ext: "jpg", lossy: true },
  { id: "image/png", label: "PNG", ext: "png", lossy: false },
  { id: "image/webp", label: "WebP", ext: "webp", lossy: true },
];

const WEIGHTS: ReadonlyArray<{ id: string; label: string; value: number }> = [
  { id: "400", label: "Regular", value: 400 },
  { id: "600", label: "Semibold", value: 600 },
  { id: "700", label: "Bold", value: 700 },
  { id: "900", label: "Black", value: 900 },
];

const ALIGNS: ReadonlyArray<{ id: Align; label: string }> = [
  { id: "left", label: "Left" },
  { id: "center", label: "Centre" },
  { id: "right", label: "Right" },
];

type Source = { file: File; bitmap: ImageBitmap; width: number; height: number };

type Drag = { id: string; grabX: number; grabY: number; startX: number; startY: number };

function baseItem(width: number, height: number, text: string): TextItem {
  const size = Math.max(16, Math.round(Math.min(width, height) / 10));
  return {
    id: newId(),
    x: Math.round(width / 2),
    y: Math.round(height / 2),
    text,
    font: "sans",
    size,
    weight: 700,
    italic: false,
    color: "#ffffff",
    align: "center",
    tracking: 0,
    lineHeight: 1.2,
    uppercase: false,
    rotation: 0,
    opacity: 1,
    strokeWidth: Math.max(1, Math.round(size * 0.05)),
    strokeColor: "#16101c",
    shadow: true,
    shadowBlur: Math.max(2, Math.round(size * 0.18)),
    shadowColor: "rgba(0,0,0,0.55)",
    plate: false,
    plateColor: "#16101c",
    plateOpacity: 0.55,
    platePad: Math.round(size * 0.35),
  };
}

export default function AddText() {
  const [source, setSource] = useState<Source | null>(null);
  const [items, setItems] = useState<TextItem[]>([]);
  const [past, setPast] = useState<TextItem[][]>([]);
  const [future, setFuture] = useState<TextItem[][]>([]);
  const [selected, setSelected] = useState<string | null>(null);

  const [format, setFormat] = useState<EncodeFormat>("image/jpeg");
  const [quality, setQuality] = useState(92);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ blob: Blob; w: number; h: number } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drag = useRef<Drag | null>(null);
  const live = useRef<ImageBitmap | null>(null);

  /* ------------------------------------------------------------ measure ---- */

  // A 1×1 scratch context. Text has to be measured in source pixels, which the
  // on-screen canvas is not, and measuring is needed during render to lay out
  // the selection ring.
  const scratch = useMemo(() => {
    if (typeof document === "undefined") return null;
    const c = document.createElement("canvas");
    c.width = 1;
    c.height = 1;
    return c.getContext("2d");
  }, []);

  const metrics = useMemo(() => {
    const map = new Map<string, TextMetrics2>();
    if (scratch) for (const it of items) map.set(it.id, measureText(scratch, it));
    return map;
  }, [items, scratch]);

  /* ------------------------------------------------------------- intake ---- */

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
      setItems([baseItem(bitmap.width, bitmap.height, "Your text here")]);
      setPast([]);
      setFuture([]);
      setSelected(null);
      const t = file.type.toLowerCase();
      setFormat(t === "image/png" || t === "image/webp" ? (t as EncodeFormat) : "image/jpeg");
    } catch (e) {
      setError(e instanceof Error ? e.message : "That photo could not be opened.");
    }
  }, []);

  const startOver = useCallback(() => {
    live.current?.close();
    live.current = null;
    setSource(null);
    setItems([]);
    setPast([]);
    setFuture([]);
    setSelected(null);
    setResult(null);
    setError(null);
  }, []);

  useEffect(
    () => () => {
      live.current?.close();
      live.current = null;
    },
    [],
  );

  /* --------------------------------------------------------------- edits ---- */

  /** Structural change: goes on the undo stack. */
  const commit = useCallback(
    (next: TextItem[]) => {
      setPast((p) => [...p.slice(-29), items]);
      setFuture([]);
      setItems(next);
      setResult(null);
    },
    [items],
  );

  /** Style change on one item. Applied straight: a slider is not an undo step. */
  const patch = useCallback((id: string, change: Partial<TextItem>) => {
    setItems((cur) => cur.map((it) => (it.id === id ? { ...it, ...change } : it)));
    setResult(null);
  }, []);

  const undo = useCallback(() => {
    if (past.length === 0) return;
    setFuture((f) => [...f.slice(-29), items]);
    setItems(past[past.length - 1]);
    setPast(past.slice(0, -1));
    setResult(null);
  }, [past, items]);

  const redo = useCallback(() => {
    if (future.length === 0) return;
    setPast((p) => [...p.slice(-29), items]);
    setItems(future[future.length - 1]);
    setFuture(future.slice(0, -1));
    setResult(null);
  }, [future, items]);

  const current = items.find((i) => i.id === selected) ?? items[items.length - 1] ?? null;

  const addItem = useCallback(
    (at?: { x: number; y: number }) => {
      if (!source) return;
      const seed = items[items.length - 1];
      const made = baseItem(source.width, source.height, "New text");
      // A second caption inherits the first one's look and lands below it —
      // nobody sets the font twice on purpose.
      const item: TextItem = seed
        ? {
            ...seed,
            id: made.id,
            text: "New text",
            x: made.x,
            y: Math.min(source.height - seed.size / 2, seed.y + seed.size * 1.7),
          }
        : made;
      if (at) {
        item.x = Math.round(at.x);
        item.y = Math.round(at.y);
      }
      commit([...items, item]);
      setSelected(item.id);
    },
    [source, items, commit],
  );

  const removeItem = useCallback(
    (id: string) => {
      commit(items.filter((i) => i.id !== id));
      setSelected((s) => (s === id ? null : s));
    },
    [commit, items],
  );

  const memePreset = useCallback(() => {
    if (!source) return;
    const size = Math.max(20, Math.round(source.height / 9));
    const common = {
      font: "impact" as FontId,
      size,
      weight: 700,
      italic: false,
      color: "#ffffff",
      align: "center" as Align,
      tracking: Math.round(size * 0.02),
      lineHeight: 1.05,
      uppercase: true,
      rotation: 0,
      opacity: 1,
      strokeWidth: Math.max(2, Math.round(size * 0.07)),
      strokeColor: "#000000",
      shadow: false,
      shadowBlur: 0,
      shadowColor: "rgba(0,0,0,0.6)",
      plate: false,
      plateColor: "#16101c",
      plateOpacity: 0.55,
      platePad: Math.round(size * 0.3),
    };
    const top: TextItem = {
      ...common,
      id: newId(),
      x: Math.round(source.width / 2),
      y: Math.round(source.height * 0.12),
      text: "Top line",
    };
    const bottom: TextItem = {
      ...common,
      id: newId(),
      x: Math.round(source.width / 2),
      y: Math.round(source.height * 0.88),
      text: "Bottom line",
    };
    commit([...items, top, bottom]);
    setSelected(top.id);
  }, [source, items, commit]);

  /* -------------------------------------------------------------- paint ---- */

  const scale = source ? Math.min(1, PREVIEW_EDGE / Math.max(source.width, source.height)) : 1;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !source) return;
    const w = Math.max(1, Math.round(source.width * scale));
    const h = Math.max(1, Math.round(source.height * scale));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    // From here on the context speaks source pixels, exactly as the export
    // does — the only difference between preview and file is this one call.
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.drawImage(source.bitmap, 0, 0, source.width, source.height);

    for (const it of items) drawText(ctx, it, metrics.get(it.id));

    // The selection ring is preview furniture and is never exported.
    const line = 1.5 / scale;
    for (const it of items) {
      const m = metrics.get(it.id);
      if (!m) continue;
      const chosen = current?.id === it.id;
      strokePolygon(
        ctx,
        textCorners(it, m),
        chosen ? "#5a46d6" : "rgba(90,70,214,0.4)",
        chosen ? line * 1.6 : line,
        !chosen,
      );
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }, [source, items, metrics, current, scale]);

  /* ------------------------------------------------------------ pointer ---- */

  const pointAt = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const canvas = canvasRef.current;
      if (!canvas || !source) return { x: 0, y: 0 };
      const r = canvas.getBoundingClientRect();
      return {
        x: ((e.clientX - r.left) / r.width) * source.width,
        y: ((e.clientY - r.top) / r.height) * source.height,
      };
    },
    [source],
  );

  const topHit = useCallback(
    (x: number, y: number): TextItem | null => {
      for (let i = items.length - 1; i >= 0; i--) {
        const m = metrics.get(items[i].id);
        if (m && hitText(items[i], m, x, y)) return items[i];
      }
      return null;
    },
    [items, metrics],
  );

  const onDown = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (!source || busy) return;
      const p = pointAt(e);
      const hit = topHit(p.x, p.y);
      if (!hit) {
        setSelected(null);
        return;
      }
      e.currentTarget.setPointerCapture(e.pointerId);
      setSelected(hit.id);
      // One undo step per drag, taken before the first pixel of movement.
      setPast((prev) => [...prev.slice(-29), items]);
      setFuture([]);
      drag.current = { id: hit.id, grabX: p.x, grabY: p.y, startX: hit.x, startY: hit.y };
    },
    [source, busy, pointAt, topHit, items],
  );

  const onMove = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const d = drag.current;
      if (!d || !source) return;
      const p = pointAt(e);
      patch(d.id, {
        x: Math.round(d.startX + (p.x - d.grabX)),
        y: Math.round(d.startY + (p.y - d.grabY)),
      });
    },
    [source, pointAt, patch],
  );

  const onUp = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drag.current) return;
    drag.current = null;
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  }, []);

  const onDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement>) => {
      const canvas = canvasRef.current;
      if (!canvas || !source) return;
      const r = canvas.getBoundingClientRect();
      const x = ((e.clientX - r.left) / r.width) * source.width;
      const y = ((e.clientY - r.top) / r.height) * source.height;
      const m = metrics.get(current?.id ?? "");
      if (current && m && hitText(current, m, x, y)) return;
      addItem({ x, y });
    },
    [source, metrics, current, addItem],
  );

  /* ----------------------------------------------------------- keyboard ---- */

  const cycle = useCallback(
    (dir: 1 | -1) => {
      if (items.length === 0) return;
      const at = items.findIndex((i) => i.id === current?.id);
      const next = items[(at + dir + items.length) % items.length];
      setSelected(next.id);
    },
    [items, current],
  );

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLCanvasElement>) => {
      if (!source) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && (e.key === "z" || e.key === "Z")) {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && (e.key === "y" || e.key === "Y")) {
        e.preventDefault();
        redo();
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        addItem();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setSelected(null);
        return;
      }
      if (e.key === "]" || e.key === "[") {
        e.preventDefault();
        cycle(e.key === "]" ? 1 : -1);
        return;
      }
      if (!current) return;
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        removeItem(current.id);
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
      if (current.id !== selected) setSelected(current.id);
      // One pixel with Alt, ten per cent of a per cent otherwise — a step that
      // feels the same on a phone photo and on a 6000 px scan.
      const unit = Math.max(1, Math.round(Math.max(source.width, source.height) / 200));
      const step = e.altKey ? 1 : e.shiftKey ? unit * 10 : unit;
      setPast((prev) => [...prev.slice(-29), items]);
      setFuture([]);
      patch(current.id, { x: current.x + d[0] * step, y: current.y + d[1] * step });
    },
    [source, current, selected, items, patch, removeItem, addItem, cycle, undo, redo],
  );

  /* ------------------------------------------------------------- export ---- */

  const save = useCallback(async () => {
    if (!source || busy) return;
    setBusy(true);
    setError(null);
    const canvas = document.createElement("canvas");
    try {
      // Full source resolution, always: the preview's scale never gets here.
      canvas.width = source.width;
      canvas.height = source.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("This browser would not give us a canvas to draw on.");
      if (format === "image/jpeg") {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.drawImage(source.bitmap, 0, 0);
      for (const it of items) drawText(ctx, it);
      const info = OUT_FORMATS.find((f) => f.id === format);
      const blob = await encode(canvas, format, info?.lossy ? quality / 100 : undefined);
      setResult({ blob, w: canvas.width, h: canvas.height });
      download(blob, `${stem(source.file.name)}-text.${info?.ext ?? "jpg"}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The photo could not be saved.");
    } finally {
      canvas.width = 0;
      canvas.height = 0;
      setBusy(false);
    }
  }, [source, busy, items, format, quality]);

  /* ----------------------------------------------------------------- UI ---- */

  const lossy = OUT_FORMATS.find((f) => f.id === format)?.lossy ?? false;
  const lineCount = current ? splitLines(current.text).length : 0;

  return (
    <ToolPage
      title="Add text to a photo"
      lede="Type a caption, a quote or a meme line straight onto your picture, drag it where you want it, and download. Outline, shadow and a background plate keep it readable over any photo — and nothing is uploaded."
    >
      {!source ? (
        <div className="grid gap-5">
          <DropZone onFiles={(f) => void load(f)} />
          {error && <Warn>{error}</Warn>}
          <Note>
            JPG, PNG, WebP, GIF, BMP and iPhone HEIC. The photo is opened in this tab and
            never sent anywhere.
          </Note>
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] lg:items-start">
          <div className="grid min-w-0 gap-4">
            <div className="rounded-[18px] bg-slab p-3 ring-1 ring-edge sm:p-4">
              <canvas
                ref={canvasRef}
                tabIndex={0}
                role="application"
                aria-label={`Photo with ${items.length} text ${
                  items.length === 1 ? "item" : "items"
                }. Arrow keys move the selected text, square brackets choose another, Enter adds one, Delete removes it.`}
                onPointerDown={onDown}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onPointerCancel={onUp}
                onDoubleClick={onDoubleClick}
                onKeyDown={onKeyDown}
                className="mx-auto block h-auto w-full max-w-full touch-none rounded-[12px] bg-slab-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet"
              />
              <p className="mt-3 text-center text-[0.875rem] text-muted">
                {source.width} × {source.height} px · preview at{" "}
                {Math.round(source.width * scale)} px wide · saved at full size
              </p>
            </div>

            <Note>
              Keyboard: tab to the photo, then <b>Enter</b> adds a text item, <b>[</b> and{" "}
              <b>]</b> step through them, the <b>arrow keys</b> move the selected one (hold
              shift for ten times the step, alt for one pixel), <b>Delete</b> removes it,{" "}
              <b>Escape</b> deselects and <b>Ctrl/⌘ + Z</b> undoes. Double-click the photo to
              drop a new text item there.
            </Note>
          </div>

          <div className="grid min-w-0 gap-5">
            <Panel title="Your photo">
              <p className="truncate text-[0.9375rem] font-semibold text-bright">
                {source.file.name}
              </p>
              <p className="mt-1.5 text-[0.875rem] text-muted">
                {source.width} × {source.height} px · {bytes(source.file.size)}
              </p>
              <div className="mt-4 flex flex-wrap gap-3">
                <Button tone="quiet" onClick={startOver}>
                  Use another photo
                </Button>
                <Button tone="quiet" onClick={() => addItem()}>
                  Add text
                </Button>
                <Button tone="quiet" onClick={memePreset}>
                  Meme captions
                </Button>
              </div>
              <div className="mt-4 flex flex-wrap gap-3">
                <Button tone="quiet" onClick={undo} disabled={past.length === 0}>
                  Undo
                </Button>
                <Button tone="quiet" onClick={redo} disabled={future.length === 0}>
                  Redo
                </Button>
              </div>
            </Panel>

            <Panel title={`Text items — ${items.length}`}>
              {items.length === 0 ? (
                <Note>No text yet. Press “Add text”, or focus the photo and press Enter.</Note>
              ) : (
                <ul className="grid gap-2">
                  {items.map((it, i) => (
                    <li key={it.id} className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setSelected(it.id)}
                        aria-pressed={current?.id === it.id}
                        className={`min-w-0 flex-1 truncate rounded-[10px] px-3 py-2 text-left text-[0.875rem] font-semibold transition-colors ${
                          current?.id === it.id
                            ? "bg-night text-bright ring-2 ring-violet"
                            : "bg-night text-dim ring-1 ring-edge hover:text-bright"
                        }`}
                      >
                        {i + 1}. {it.text.replace(/\n/g, " ⏎ ").slice(0, 34) || "(empty)"}
                      </button>
                      <button
                        type="button"
                        onClick={() => removeItem(it.id)}
                        aria-label={`Remove text item ${i + 1}`}
                        className="shrink-0 rounded-[10px] bg-night px-3 py-2 text-[0.875rem] font-semibold text-dim ring-1 ring-edge hover:text-bright"
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>

            {current && (
              <>
                <Panel title="Words">
                  <Row label="Text — press Enter for a new line">
                    <textarea
                      value={current.text}
                      rows={3}
                      onChange={(e) => patch(current.id, { text: e.target.value })}
                      className="w-full resize-y rounded-[10px] border border-edge bg-night px-3 py-2.5 text-[0.9375rem] leading-[1.5] text-bright outline-none focus:border-violet"
                    />
                  </Row>
                  <Note>
                    {lineCount} {lineCount === 1 ? "line" : "lines"}. Every line is aligned to
                    the block, so centred text stays centred on all of them.
                  </Note>
                  <div className="mt-4">
                    <Row label="Alignment">
                      <Chips
                        options={ALIGNS.map((a) => ({ id: a.id, label: a.label }))}
                        value={current.align}
                        onChange={(v) => patch(current.id, { align: v })}
                      />
                    </Row>
                  </div>
                  <label className="flex items-center gap-2.5 text-[0.9375rem] text-bright">
                    <input
                      type="checkbox"
                      checked={current.uppercase}
                      onChange={(e) => patch(current.id, { uppercase: e.target.checked })}
                      className="h-4 w-4 accent-[var(--color-violet)]"
                    />
                    ALL CAPS
                  </label>
                </Panel>

                <Panel title="Type">
                  <Row label="Font">
                    <Chips
                      options={FONTS.map((f) => ({ id: f.id, label: f.label }))}
                      value={current.font}
                      onChange={(v) => patch(current.id, { font: v })}
                    />
                  </Row>
                  <Row label="Weight">
                    <Chips
                      options={WEIGHTS.map((w) => ({ id: w.id, label: w.label }))}
                      value={String(current.weight)}
                      onChange={(v) => patch(current.id, { weight: Number(v) })}
                    />
                  </Row>
                  <label className="mb-4 flex items-center gap-2.5 text-[0.9375rem] text-bright">
                    <input
                      type="checkbox"
                      checked={current.italic}
                      onChange={(e) => patch(current.id, { italic: e.target.checked })}
                      className="h-4 w-4 accent-[var(--color-violet)]"
                    />
                    Italic
                  </label>
                  <Row label={`Size — ${current.size} px`}>
                    <Slider
                      value={current.size}
                      min={8}
                      max={Math.max(40, Math.round(source.height / 2))}
                      onChange={(v) => patch(current.id, { size: v })}
                    />
                  </Row>
                  <Row label={`Letter spacing — ${current.tracking} px`}>
                    <Slider
                      value={current.tracking}
                      min={-Math.round(current.size / 8)}
                      max={Math.round(current.size / 2)}
                      onChange={(v) => patch(current.id, { tracking: v })}
                    />
                  </Row>
                  <Row label={`Line height — ${current.lineHeight.toFixed(2)}×`}>
                    <Slider
                      value={current.lineHeight}
                      min={0.8}
                      max={2.5}
                      step={0.05}
                      onChange={(v) => patch(current.id, { lineHeight: v })}
                    />
                  </Row>
                  <Row label="Colour">
                    <input
                      type="color"
                      value={current.color}
                      aria-label="Text colour"
                      onChange={(e) => patch(current.id, { color: e.target.value })}
                      className="h-10 w-full cursor-pointer rounded-[10px] border border-edge bg-night p-1"
                    />
                  </Row>
                </Panel>

                <Panel title="Readable over a photo">
                  <Row label={`Outline — ${current.strokeWidth} px`}>
                    <Slider
                      value={current.strokeWidth}
                      min={0}
                      max={Math.max(4, Math.round(current.size / 4))}
                      onChange={(v) => patch(current.id, { strokeWidth: v })}
                    />
                  </Row>
                  <Row label="Outline colour">
                    <input
                      type="color"
                      value={current.strokeColor}
                      aria-label="Outline colour"
                      onChange={(e) => patch(current.id, { strokeColor: e.target.value })}
                      className="h-10 w-full cursor-pointer rounded-[10px] border border-edge bg-night p-1"
                    />
                  </Row>
                  <label className="mb-4 flex items-center gap-2.5 text-[0.9375rem] text-bright">
                    <input
                      type="checkbox"
                      checked={current.shadow}
                      onChange={(e) => patch(current.id, { shadow: e.target.checked })}
                      className="h-4 w-4 accent-[var(--color-violet)]"
                    />
                    Drop shadow
                  </label>
                  {current.shadow && (
                    <Row label={`Shadow softness — ${current.shadowBlur} px`}>
                      <Slider
                        value={current.shadowBlur}
                        min={0}
                        max={Math.max(8, Math.round(current.size / 2))}
                        onChange={(v) => patch(current.id, { shadowBlur: v })}
                      />
                    </Row>
                  )}
                  <label className="mb-4 flex items-center gap-2.5 text-[0.9375rem] text-bright">
                    <input
                      type="checkbox"
                      checked={current.plate}
                      onChange={(e) => patch(current.id, { plate: e.target.checked })}
                      className="h-4 w-4 accent-[var(--color-violet)]"
                    />
                    Background plate behind the text
                  </label>
                  {current.plate && (
                    <>
                      <Row label="Plate colour">
                        <input
                          type="color"
                          value={current.plateColor}
                          aria-label="Plate colour"
                          onChange={(e) => patch(current.id, { plateColor: e.target.value })}
                          className="h-10 w-full cursor-pointer rounded-[10px] border border-edge bg-night p-1"
                        />
                      </Row>
                      <Row
                        label={`Plate opacity — ${Math.round(current.plateOpacity * 100)}% ${
                          current.plateOpacity >= 0.99 ? "(solid)" : "(translucent)"
                        }`}
                      >
                        <Slider
                          value={Math.round(current.plateOpacity * 100)}
                          min={5}
                          max={100}
                          onChange={(v) => patch(current.id, { plateOpacity: v / 100 })}
                        />
                      </Row>
                      <Row label={`Plate padding — ${current.platePad} px`}>
                        <Slider
                          value={current.platePad}
                          min={0}
                          max={Math.max(10, Math.round(current.size))}
                          onChange={(v) => patch(current.id, { platePad: v })}
                        />
                      </Row>
                    </>
                  )}
                </Panel>

                <Panel title="Place it">
                  <div className="mb-4 grid grid-cols-2 gap-3">
                    <label className="block">
                      <span className="mb-2 block text-[0.875rem] font-semibold text-dim">
                        X (px)
                      </span>
                      <TextInput
                        value={String(Math.round(current.x))}
                        inputMode="numeric"
                        onChange={(e) => {
                          const n = Number(e.target.value);
                          if (Number.isFinite(n)) patch(current.id, { x: n });
                        }}
                      />
                    </label>
                    <label className="block">
                      <span className="mb-2 block text-[0.875rem] font-semibold text-dim">
                        Y (px)
                      </span>
                      <TextInput
                        value={String(Math.round(current.y))}
                        inputMode="numeric"
                        onChange={(e) => {
                          const n = Number(e.target.value);
                          if (Number.isFinite(n)) patch(current.id, { y: n });
                        }}
                      />
                    </label>
                  </div>
                  <Row label={`Rotation — ${current.rotation}°`}>
                    <Slider
                      value={current.rotation}
                      min={-180}
                      max={180}
                      onChange={(v) => patch(current.id, { rotation: v })}
                    />
                  </Row>
                  <Row label={`Opacity — ${Math.round(current.opacity * 100)}%`}>
                    <Slider
                      value={Math.round(current.opacity * 100)}
                      min={5}
                      max={100}
                      onChange={(v) => patch(current.id, { opacity: v / 100 })}
                    />
                  </Row>
                  <Note>
                    X and Y are the centre of the text block, measured in the photo’s own
                    pixels — type them for an exact position.
                  </Note>
                </Panel>
              </>
            )}

            <Panel title="Save">
              <Row label="Format">
                <Chips
                  options={OUT_FORMATS.map((f) => ({ id: f.id, label: f.label }))}
                  value={format}
                  onChange={(f) => {
                    setFormat(f);
                    setResult(null);
                  }}
                />
              </Row>
              {lossy && (
                <Row label={`Quality — ${quality}`}>
                  <Slider
                    value={quality}
                    min={40}
                    max={100}
                    onChange={(v) => {
                      setQuality(v);
                      setResult(null);
                    }}
                  />
                </Row>
              )}
              <div className="mt-4 flex flex-wrap items-center gap-3 fixed inset-x-0 bottom-0 z-30 border-t border-edge bg-night/95 px-5 py-3 backdrop-blur-sm sm:static sm:z-auto sm:border-0 sm:bg-transparent sm:px-0 sm:py-0 sm:backdrop-blur-none">
                <Button onClick={() => void save()} disabled={busy || items.length === 0}>
                  {busy ? "Saving…" : "Download photo"}
                </Button>
              </div>
              <div className="mt-4">
                {result ? (
                  <Ok>
                    Saved {result.w} × {result.h} px · {formatBytes(result.blob.size)} — the
                    full size of your original, not the preview. Your original file is
                    untouched.
                  </Ok>
                ) : (
                  <Note>
                    The text is drawn at {source.width} × {source.height} px when you save, so
                    it is as sharp as the photo allows.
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
          About adding text to a photo
        </h2>
        <p className="mt-3 text-[0.9375rem] leading-[1.7] text-dim">
          The hard part of putting words on a picture is not the typing, it is making them
          legible. A caption that looks fine over the sky vanishes the moment it crosses a
          cloud. That is why the outline, the drop shadow and the background plate sit next to
          the colour here rather than behind a menu: pick a thin dark outline for white text,
          a translucent plate for a quote over a busy photo, or both for a title that has to
          work at thumbnail size.
        </p>
        <p className="mt-3 text-[0.9375rem] leading-[1.7] text-dim">
          Paste a quote with line breaks and it stays a quote — each line is laid out
          separately and aligned to the block, so centred text really is centred on every
          line. The fonts are the ones already installed on your computer, so no webfont is
          fetched and no request leaves this tab. Add as many text items as you like, drag
          each one into place or type its exact pixel position, and the finished photo is
          written at its original resolution.
        </p>
      </section>
    </ToolPage>
  );
}
