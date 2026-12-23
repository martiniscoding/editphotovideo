"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  MARK_LABELS,
  describeMark,
  drawMark,
  hitMark,
  markBox,
  moveMark,
  normalise,
  scaleMark,
  stepNumbers,
  type Mark,
  type MarkKind,
} from "../../editor/marks";
import { newId, strokePolygon, type Pt } from "../../editor/overlay";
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
  ToolPage,
  Warn,
  bytes,
  decode,
  download,
  stem,
} from "./ToolShell";

/**
 * "Annotate a screenshot" — arrows, boxes and numbered steps on a picture of a
 * screen.
 *
 * The numbered marker is the reason this page exists. Every free annotator
 * does arrows; almost none do "1, 2, 3", which is what you need the moment you
 * are explaining a sequence to somebody, and it is also the thing that is
 * fiddly to do by hand. Here the numbers are derived from the order of the
 * markers rather than stored on them, so deleting the second one renumbers the
 * rest instead of leaving a hole.
 *
 * Hiding things is deliberately *not* here: /photo/blur-face/ already destroys
 * the pixels and strips the metadata, and a second half-done redactor would be
 * worse than no redactor.
 *
 * As on the text page, every coordinate is in source pixels and the preview is
 * the export with the context scaled down first.
 */

const PREVIEW_EDGE = 1100;

const TOOLS: ReadonlyArray<{ id: MarkKind | "select"; label: string; title: string }> = [
  { id: "select", label: "Select", title: "Pick up and move something you already drew (V)" },
  { id: "arrow", label: "Arrow", title: "Point at a thing (A)" },
  { id: "line", label: "Line", title: "Underline or connect (L)" },
  { id: "rect", label: "Rectangle", title: "Box a region (R)" },
  { id: "ellipse", label: "Ellipse", title: "Circle a region (E)" },
  { id: "pen", label: "Pen", title: "Draw freehand (P)" },
  { id: "step", label: "Number", title: "Drop the next numbered step (S)" },
];

const SWATCHES = ["#e11d48", "#c75429", "#f59e0b", "#1f8a5b", "#2563eb", "#5a46d6", "#16101c", "#ffffff"];

const OUT_FORMATS: ReadonlyArray<{ id: EncodeFormat; label: string; ext: string; lossy: boolean }> = [
  { id: "image/png", label: "PNG", ext: "png", lossy: false },
  { id: "image/jpeg", label: "JPG", ext: "jpg", lossy: true },
  { id: "image/webp", label: "WebP", ext: "webp", lossy: true },
];

type Source = { file: File; bitmap: ImageBitmap; width: number; height: number };

type Move = { id: string; origin: Mark; grabX: number; grabY: number };

export default function Annotate() {
  const [source, setSource] = useState<Source | null>(null);
  const [marks, setMarks] = useState<Mark[]>([]);
  const [past, setPast] = useState<Mark[][]>([]);
  const [future, setFuture] = useState<Mark[][]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<Mark | null>(null);

  const [tool, setTool] = useState<MarkKind | "select">("arrow");
  const [color, setColor] = useState("#e11d48");
  const [width, setWidth] = useState(6);
  const [opacity, setOpacity] = useState(100);
  const [filled, setFilled] = useState(false);
  const [stepSize, setStepSize] = useState(56);

  const [format, setFormat] = useState<EncodeFormat>("image/png");
  const [quality, setQuality] = useState(92);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ blob: Blob; w: number; h: number } | null>(null);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const move = useRef<Move | null>(null);
  const live = useRef<ImageBitmap | null>(null);

  const numbers = useMemo(() => stepNumbers(marks), [marks]);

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
      const long = Math.max(bitmap.width, bitmap.height);
      setSource({ file, bitmap, width: bitmap.width, height: bitmap.height });
      setMarks([]);
      setPast([]);
      setFuture([]);
      setSelected(null);
      // Sized to the screenshot, not to some fixed idea of a pixel: a 4K grab
      // needs a fatter arrow than a phone one to read the same.
      setWidth(Math.max(2, Math.round(long / 280)));
      setStepSize(Math.max(20, Math.round(long / 20)));
      const t = file.type.toLowerCase();
      setFormat(t === "image/jpeg" || t === "image/webp" ? (t as EncodeFormat) : "image/png");
    } catch (e) {
      setError(e instanceof Error ? e.message : "That image could not be opened.");
    }
  }, []);

  const startOver = useCallback(() => {
    live.current?.close();
    live.current = null;
    setSource(null);
    setMarks([]);
    setPast([]);
    setFuture([]);
    setSelected(null);
    setDraft(null);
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

  /* ------------------------------------------------------------ history ---- */

  const commit = useCallback(
    (next: Mark[]) => {
      setPast((p) => [...p.slice(-39), marks]);
      setFuture([]);
      setMarks(next);
      setResult(null);
    },
    [marks],
  );

  const patch = useCallback((id: string, next: Mark) => {
    setMarks((cur) => cur.map((m) => (m.id === id ? next : m)));
    setResult(null);
  }, []);

  const undo = useCallback(() => {
    if (past.length === 0) return;
    setFuture((f) => [...f.slice(-39), marks]);
    setMarks(past[past.length - 1]);
    setPast(past.slice(0, -1));
    setResult(null);
  }, [past, marks]);

  const redo = useCallback(() => {
    if (future.length === 0) return;
    setPast((p) => [...p.slice(-39), marks]);
    setMarks(future[future.length - 1]);
    setFuture(future.slice(0, -1));
    setResult(null);
  }, [future, marks]);

  const current = marks.find((m) => m.id === selected) ?? null;

  const removeMark = useCallback(
    (id: string) => {
      commit(marks.filter((m) => m.id !== id));
      setSelected((s) => (s === id ? null : s));
    },
    [commit, marks],
  );

  /* ------------------------------------------------------------- making ---- */

  const style = useCallback(
    () => ({ id: newId(), color, width, opacity: opacity / 100 }),
    [color, width, opacity],
  );

  const makeAt = useCallback(
    (kind: MarkKind, cx: number, cy: number, span: number): Mark => {
      const s = style();
      if (kind === "arrow" || kind === "line") {
        return { ...s, kind, x1: cx - span / 2, y1: cy + span / 3, x2: cx + span / 2, y2: cy - span / 3 };
      }
      if (kind === "rect" || kind === "ellipse") {
        return { ...s, kind, x: cx - span / 2, y: cy - span / 3, w: span, h: (span * 2) / 3, filled };
      }
      if (kind === "pen") {
        return {
          ...s,
          kind,
          points: [
            { x: cx - span / 2, y: cy },
            { x: cx, y: cy - span / 6 },
            { x: cx + span / 2, y: cy },
          ],
        };
      }
      return { ...s, kind: "step", x: cx, y: cy, size: stepSize };
    },
    [style, filled, stepSize],
  );

  /** The keyboard-only route to a new mark: drop one in the middle. */
  const addCentred = useCallback(() => {
    if (!source || tool === "select") return;
    const span = Math.max(40, Math.round(Math.min(source.width, source.height) / 4));
    const m = makeAt(tool, source.width / 2, source.height / 2, span);
    commit([...marks, m]);
    setSelected(m.id);
  }, [source, tool, makeAt, commit, marks]);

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
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.drawImage(source.bitmap, 0, 0, source.width, source.height);

    for (const m of marks) drawMark(ctx, m, numbers.get(m.id) ?? 1);
    if (draft) drawMark(ctx, draft, numbers.size + 1);

    if (current) {
      const b = markBox(current);
      const line = 1.5 / scale;
      const pad = line * 3;
      const pts: Pt[] = [
        { x: b.x - pad, y: b.y - pad },
        { x: b.x + b.w + pad, y: b.y - pad },
        { x: b.x + b.w + pad, y: b.y + b.h + pad },
        { x: b.x - pad, y: b.y + b.h + pad },
      ];
      strokePolygon(ctx, pts, "#5a46d6", line * 1.6, true);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }, [source, marks, draft, current, numbers, scale]);

  /* ------------------------------------------------------------ pointer ---- */

  const pointAt = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>): Pt => {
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

  const slop = source ? Math.max(4, Math.max(source.width, source.height) / 160) : 4;

  const onDown = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (!source || busy) return;
      const p = pointAt(e);

      if (tool === "select") {
        for (let i = marks.length - 1; i >= 0; i--) {
          if (hitMark(marks[i], p.x, p.y, slop)) {
            e.currentTarget.setPointerCapture(e.pointerId);
            setSelected(marks[i].id);
            setPast((prev) => [...prev.slice(-39), marks]);
            setFuture([]);
            move.current = { id: marks[i].id, origin: marks[i], grabX: p.x, grabY: p.y };
            return;
          }
        }
        setSelected(null);
        return;
      }

      if (tool === "step") {
        const m: Mark = { ...style(), kind: "step", x: p.x, y: p.y, size: stepSize };
        commit([...marks, m]);
        setSelected(m.id);
        return;
      }

      e.currentTarget.setPointerCapture(e.pointerId);
      drawing.current = true;
      const s = style();
      if (tool === "pen") setDraft({ ...s, kind: "pen", points: [p] });
      else if (tool === "arrow" || tool === "line")
        setDraft({ ...s, kind: tool, x1: p.x, y1: p.y, x2: p.x, y2: p.y });
      else setDraft({ ...s, kind: tool, x: p.x, y: p.y, w: 0, h: 0, filled });
    },
    [source, busy, pointAt, tool, marks, slop, style, stepSize, commit, filled],
  );

  const onMove = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const mv = move.current;
      if (mv) {
        const p = pointAt(e);
        patch(mv.id, moveMark(mv.origin, p.x - mv.grabX, p.y - mv.grabY));
        return;
      }
      if (!drawing.current) return;
      const p = pointAt(e);
      setDraft((d) => {
        if (!d) return d;
        if (d.kind === "pen") return { ...d, points: [...d.points, p] };
        if (d.kind === "arrow" || d.kind === "line") return { ...d, x2: p.x, y2: p.y };
        if (d.kind === "step") return d;
        return { ...d, w: p.x - d.x, h: p.y - d.y };
      });
    },
    [pointAt, patch],
  );

  const onUp = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      if (move.current) {
        move.current = null;
        return;
      }
      if (!drawing.current) return;
      drawing.current = false;
      const d = draft;
      setDraft(null);
      if (!d) return;
      // Throw away a stray click so the list does not fill with invisible marks.
      const min = Math.max(3, slop / 2);
      let keep = true;
      if (d.kind === "arrow" || d.kind === "line") keep = Math.hypot(d.x2 - d.x1, d.y2 - d.y1) >= min;
      else if (d.kind === "pen") keep = d.points.length > 1;
      else if (d.kind === "rect" || d.kind === "ellipse") {
        const b = normalise(d.x, d.y, d.w, d.h);
        keep = b.w >= min && b.h >= min;
      }
      if (!keep) return;
      const fixed: Mark =
        d.kind === "rect" || d.kind === "ellipse"
          ? { ...d, ...normalise(d.x, d.y, d.w, d.h) }
          : d;
      commit([...marks, fixed]);
      setSelected(fixed.id);
    },
    [draft, slop, commit, marks],
  );

  /* ----------------------------------------------------------- keyboard ---- */

  const cycle = useCallback(
    (dir: 1 | -1) => {
      if (marks.length === 0) return;
      const at = marks.findIndex((m) => m.id === selected);
      const next = marks[(at + dir + marks.length) % marks.length];
      setSelected(next.id);
    },
    [marks, selected],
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
      if (mod) return;

      const picks: Record<string, MarkKind | "select"> = {
        v: "select",
        a: "arrow",
        l: "line",
        r: "rect",
        e: "ellipse",
        p: "pen",
        s: "step",
      };
      const pick = picks[e.key.toLowerCase()];
      if (pick) {
        e.preventDefault();
        setTool(pick);
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        addCentred();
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
      const sel = current;
      if (!sel) return;
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        removeMark(sel.id);
        return;
      }
      if (e.key === "+" || e.key === "=" || e.key === "-" || e.key === "_") {
        e.preventDefault();
        setPast((prev) => [...prev.slice(-39), marks]);
        setFuture([]);
        patch(sel.id, scaleMark(sel, e.key === "+" || e.key === "=" ? 1.12 : 1 / 1.12));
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
      const unit = Math.max(1, Math.round(Math.max(source.width, source.height) / 200));
      const step = e.altKey ? 1 : e.shiftKey ? unit * 10 : unit;
      setPast((prev) => [...prev.slice(-39), marks]);
      setFuture([]);
      patch(sel.id, moveMark(sel, d[0] * step, d[1] * step));
    },
    [source, current, marks, patch, removeMark, addCentred, cycle, undo, redo],
  );

  /* ------------------------------------------------------------- export ---- */

  const save = useCallback(async () => {
    if (!source || busy) return;
    setBusy(true);
    setError(null);
    const canvas = document.createElement("canvas");
    try {
      // Full source resolution. The preview's scale is never involved.
      canvas.width = source.width;
      canvas.height = source.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("This browser would not give us a canvas to draw on.");
      if (format === "image/jpeg") {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.drawImage(source.bitmap, 0, 0);
      const ns = stepNumbers(marks);
      for (const m of marks) drawMark(ctx, m, ns.get(m.id) ?? 1);
      const info = OUT_FORMATS.find((f) => f.id === format);
      const blob = await encode(canvas, format, info?.lossy ? quality / 100 : undefined);
      setResult({ blob, w: canvas.width, h: canvas.height });
      download(blob, `${stem(source.file.name)}-annotated.${info?.ext ?? "png"}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The image could not be saved.");
    } finally {
      canvas.width = 0;
      canvas.height = 0;
      setBusy(false);
    }
  }, [source, busy, marks, format, quality]);

  /* ----------------------------------------------------------------- UI ---- */

  const lossy = OUT_FORMATS.find((f) => f.id === format)?.lossy ?? false;
  const shapeTool = tool === "rect" || tool === "ellipse";
  const stepCount = numbers.size;

  return (
    <ToolPage
      title="Annotate a screenshot"
      lede="Draw arrows, boxes and numbered steps on a screenshot, then download it. Numbers count themselves up as you go, everything can be moved or undone, and the image never leaves your device."
    >
      {!source ? (
        <div className="grid gap-5">
          <DropZone
            onFiles={(f) => void load(f)}
            label="Drop a screenshot here"
            hint="or paste one with Ctrl/⌘ + V — it never leaves your device"
          />
          {error && <Warn>{error}</Warn>}
          <Note>
            PNG, JPG, WebP, GIF, BMP and HEIC. Just took the screenshot? Press Ctrl/⌘ + V and
            it drops straight in.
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
                aria-label={`Screenshot with ${marks.length} ${
                  marks.length === 1 ? "mark" : "marks"
                }. Letter keys choose a tool, Enter places one, arrow keys move the selected mark, Delete removes it.`}
                onPointerDown={onDown}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onPointerCancel={onUp}
                onKeyDown={onKeyDown}
                className="mx-auto block h-auto w-full max-w-full touch-none rounded-[12px] bg-slab-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet"
                style={{ cursor: tool === "select" ? "default" : "crosshair" }}
              />
              <p className="mt-3 text-center text-[0.875rem] text-muted">
                {source.width} × {source.height} px · preview at{" "}
                {Math.round(source.width * scale)} px wide · saved at full size
              </p>
            </div>

            <Note>
              Keyboard: tab to the image, then <b>A</b> arrow, <b>L</b> line, <b>R</b>{" "}
              rectangle, <b>E</b> ellipse, <b>P</b> pen, <b>S</b> number, <b>V</b> select.{" "}
              <b>Enter</b> drops the chosen mark in the middle, <b>[</b> and <b>]</b> step
              through marks, the <b>arrow keys</b> move the selected one (shift for ten times
              the step, alt for one pixel), <b>+</b> and <b>−</b> resize it, <b>Delete</b>{" "}
              removes it, and <b>Ctrl/⌘ + Z</b> undoes.
            </Note>
          </div>

          <div className="grid min-w-0 gap-5">
            <Panel title="Your image">
              <p className="truncate text-[0.9375rem] font-semibold text-bright">
                {source.file.name}
              </p>
              <p className="mt-1.5 text-[0.875rem] text-muted">
                {source.width} × {source.height} px · {bytes(source.file.size)}
              </p>
              <div className="mt-4 flex flex-wrap gap-3">
                <Button tone="quiet" onClick={startOver}>
                  Use another image
                </Button>
                <Button tone="quiet" onClick={undo} disabled={past.length === 0}>
                  Undo
                </Button>
                <Button tone="quiet" onClick={redo} disabled={future.length === 0}>
                  Redo
                </Button>
              </div>
            </Panel>

            <Panel title="Tool">
              <Chips
                options={TOOLS.map((t) => ({ id: t.id, label: t.label, title: t.title }))}
                value={tool}
                onChange={setTool}
              />
              <div className="mt-4 flex flex-wrap gap-3">
                <Button tone="quiet" onClick={addCentred} disabled={tool === "select"}>
                  Place a {tool === "select" ? "mark" : MARK_LABELS[tool].toLowerCase()} in the
                  middle
                </Button>
              </div>
              <div className="mt-3">
                <Note>
                  {tool === "select"
                    ? "Click a mark to pick it up, then drag it or use the arrow keys."
                    : tool === "step"
                      ? `Click the image to drop number ${stepCount + 1}. The numbers follow the order you place them, and renumber themselves if you delete one.`
                      : "Drag on the image to draw. Switch to Select to move something you already drew."}
                </Note>
              </div>
            </Panel>

            <Panel title={current ? "Selected mark" : "Style for the next mark"}>
              <Row label="Colour">
                <input
                  type="color"
                  value={current ? current.color : color}
                  aria-label="Mark colour"
                  onChange={(e) => {
                    setColor(e.target.value);
                    if (current) patch(current.id, { ...current, color: e.target.value });
                  }}
                  className="h-10 w-full cursor-pointer rounded-[10px] border border-edge bg-night p-1"
                />
              </Row>
              <div className="mb-4 flex flex-wrap gap-2">
                {SWATCHES.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    aria-label={`Use colour ${hex}`}
                    onClick={() => {
                      setColor(hex);
                      if (current) patch(current.id, { ...current, color: hex });
                    }}
                    className={`h-7 w-7 rounded-full border transition-transform hover:scale-110 ${
                      (current ? current.color : color).toLowerCase() === hex
                        ? "border-violet ring-2 ring-violet"
                        : "border-edge"
                    }`}
                    style={{ background: hex }}
                  />
                ))}
              </div>
              {(current ? current.kind !== "step" : tool !== "step") && (
                <Row label={`Stroke width — ${current ? current.width : width} px`}>
                  <Slider
                    value={current ? current.width : width}
                    min={1}
                    max={Math.max(12, Math.round(Math.max(source.width, source.height) / 40))}
                    onChange={(v) => {
                      setWidth(v);
                      if (current) patch(current.id, { ...current, width: v });
                    }}
                  />
                </Row>
              )}
              {(current ? current.kind === "step" : tool === "step") && (
                <Row
                  label={`Number size — ${
                    current && current.kind === "step" ? Math.round(current.size) : stepSize
                  } px`}
                >
                  <Slider
                    value={current && current.kind === "step" ? Math.round(current.size) : stepSize}
                    min={12}
                    max={Math.max(40, Math.round(Math.max(source.width, source.height) / 5))}
                    onChange={(v) => {
                      setStepSize(v);
                      if (current && current.kind === "step") patch(current.id, { ...current, size: v });
                    }}
                  />
                </Row>
              )}
              <Row
                label={`Opacity — ${
                  current ? Math.round(current.opacity * 100) : opacity
                }%`}
              >
                <Slider
                  value={current ? Math.round(current.opacity * 100) : opacity}
                  min={10}
                  max={100}
                  onChange={(v) => {
                    setOpacity(v);
                    if (current) patch(current.id, { ...current, opacity: v / 100 });
                  }}
                />
              </Row>
              {(current
                ? current.kind === "rect" || current.kind === "ellipse"
                : shapeTool) && (
                <label className="flex items-center gap-2.5 text-[0.9375rem] text-bright">
                  <input
                    type="checkbox"
                    checked={
                      current && (current.kind === "rect" || current.kind === "ellipse")
                        ? current.filled
                        : filled
                    }
                    onChange={(e) => {
                      setFilled(e.target.checked);
                      if (current && (current.kind === "rect" || current.kind === "ellipse")) {
                        patch(current.id, { ...current, filled: e.target.checked });
                      }
                    }}
                    className="h-4 w-4 accent-[var(--color-violet)]"
                  />
                  Fill the shape as well as outline it
                </label>
              )}
            </Panel>

            <Panel title={`Marks — ${marks.length}`}>
              {marks.length === 0 ? (
                <Note>
                  Nothing drawn yet. Pick a tool and drag on the image, or focus the image and
                  press Enter.
                </Note>
              ) : (
                <ul className="grid gap-2">
                  {marks.map((m, i) => (
                    <li key={m.id} className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setSelected(m.id);
                          setTool("select");
                        }}
                        aria-pressed={selected === m.id}
                        className={`flex min-w-0 flex-1 items-center gap-2.5 truncate rounded-[10px] px-3 py-2 text-left text-[0.875rem] font-semibold transition-colors ${
                          selected === m.id
                            ? "bg-night text-bright ring-2 ring-violet"
                            : "bg-night text-dim ring-1 ring-edge hover:text-bright"
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className="h-3.5 w-3.5 shrink-0 rounded-full border border-edge"
                          style={{ background: m.color }}
                        />
                        {i + 1}. {describeMark(m, numbers.get(m.id) ?? 0)}
                      </button>
                      <button
                        type="button"
                        onClick={() => removeMark(m.id)}
                        aria-label={`Remove ${describeMark(m, numbers.get(m.id) ?? 0)}`}
                        className="shrink-0 rounded-[10px] bg-night px-3 py-2 text-[0.875rem] font-semibold text-dim ring-1 ring-edge hover:text-bright"
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>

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
                <Button onClick={() => void save()} disabled={busy || marks.length === 0}>
                  {busy ? "Saving…" : "Download image"}
                </Button>
              </div>
              <div className="mt-4">
                {result ? (
                  <Ok>
                    Saved {result.w} × {result.h} px · {formatBytes(result.blob.size)} — the
                    full size of your original, not the preview.
                  </Ok>
                ) : (
                  <Note>
                    PNG keeps a screenshot’s text crisp; JPG is smaller but softens edges and
                    small type.
                  </Note>
                )}
              </div>
              {error && (
                <div className="mt-4">
                  <Warn>{error}</Warn>
                </div>
              )}
            </Panel>

            <Panel title="Hiding something?">
              <Note>
                Marking over a password or a face does not remove it — the pixels are still in
                the file under your rectangle.{" "}
                <Link href="/photo/blur-face/" className="font-semibold text-violet underline">
                  Blur or black it out properly
                </Link>{" "}
                instead: that page destroys the pixels and strips the metadata before it saves.
              </Note>
            </Panel>
          </div>
        </div>
      )}

      <section className="mt-14 max-w-[64ch] border-t border-edge pt-10">
        <h2 className="font-display text-[1.25rem] font-bold tracking-[-0.015em] text-bright">
          About annotating a screenshot
        </h2>
        <p className="mt-3 text-[0.9375rem] leading-[1.7] text-dim">
          Most screenshots get marked up for one of two reasons: to point at a thing, or to
          explain an order of things. Arrows and boxes cover the first. For the second, drop
          numbered markers — click 1 on the menu, 2 on the button, 3 on the dialog — and the
          counter keeps itself straight, including when you delete one in the middle and
          everything after it shuffles up.
        </p>
        <p className="mt-3 text-[0.9375rem] leading-[1.7] text-dim">
          Paste a fresh screenshot straight from the clipboard, mark it, and download it at
          the resolution you captured, so the text in the screenshot stays readable. Every
          mark stays editable until you save: pick it up with the Select tool, nudge it with
          the arrow keys, resize it, or undo. Nothing is uploaded, which matters more than
          usual for screenshots — a picture of your screen often contains a name, an address
          or an open inbox you did not think about.
        </p>
      </section>
    </ToolPage>
  );
}
