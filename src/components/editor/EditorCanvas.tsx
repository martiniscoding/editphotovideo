"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  geomMatrix,
  geomSize,
  previewScale,
  renderDoc,
  type Source,
} from "../../editor/render";
import { layoutBoard, slotAt, slotOf, type Board } from "../../editor/board";
import { objectLabel, textBoundsNorm } from "../../editor/objects";
import {
  NEUTRAL,
  clamp,
  makeShape,
  uid,
  type BrushMode,
  type Crop,
  type Doc,
  type EditorObject,
  type Point,
  type ShapeItem,
  type ShapeKind,
  type Stroke,
  type StrokeShape,
  type Tool,
} from "../../editor/types";

export type CanvasHandle = {
  zoomBy: (f: number) => void;
  zoomTo: (z: number) => void;
  /** Frames every open photo. */
  fit: () => void;
  /** Frames only the photo being edited. */
  fitActive: () => void;
  actualSize: () => void;
  getComposite: () => HTMLCanvasElement | null;
};

type CropHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "move" | null;

export type BrushSettings = {
  mode: BrushMode;
  shape: StrokeShape;
  color: string;
  size: number;
  softness: number;
  opacity: number;
  autoPick: boolean;
};

export type ShapeDefaults = {
  shape: ShapeKind;
  stroke: string | null;
  fill: string | null;
  width: number;
  dashed: boolean;
  radius: number;
};

/** One open photograph: its recipe, its pixels, and what to call it. */
export type BoardItem = {
  id: string;
  name: string;
  doc: Doc;
  source: Source;
};

type Props = {
  /** Every open photo, in board order. Must not be empty. */
  items: BoardItem[];
  activeId: string;
  onActivate: (id: string) => void;
  tool: Tool;
  comparing: boolean;
  brush: BrushSettings;
  shapeDefaults: ShapeDefaults;
  cropDraft: Crop | null;
  aspect: number | null;
  selectedId: string | null;
  onZoomChange: (z: number) => void;
  onCropDraft: (c: Crop) => void;
  onSampleColor: (hex: string) => void;
  onStrokeBegin: (s: Stroke) => void;
  onStrokeExtend: (pts: Point[]) => void;
  onStrokeSet: (pts: Point[], color?: string) => void;
  onStrokeEnd: () => void;
  onObjectAdd: (o: EditorObject) => void;
  onTextAdd: (x: number, y: number) => void;
  onObjectPatch: (id: string, patch: Partial<ShapeItem> & Partial<{ x: number; y: number }>, label: string) => void;
  onObjectSelect: (id: string | null) => void;
  onPreview: (canvas: HTMLCanvasElement) => void;
};

const HIT = 15;
const OBJ_HIT = 11;

/**
 * Overlay colours, kept in step with the dichroic palette in globals.css.
 * These are painted into the canvas bitmap, so they cannot be CSS variables:
 * the names are here so the chrome and the canvas never drift apart.
 */
const UI = {
  /** Live and selected: the violet the rest of the product uses for state. */
  live: "#b5a9f9",
  /** The surround behind the picture. Near-neutral on purpose. */
  mat: "#101016",
  scrim: "rgba(12,12,18,0.68)",
  pill: "rgba(16,16,24,0.9)",
  rule: "rgba(255,255,255,0.32)",
  on: "#ffffff",
} as const;

function toHex(r: number, g: number, b: number) {
  return "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
}

function distToSegment(p: Point, a: Point, b: Point) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = dx * dx + dy * dy;
  if (len === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / len, 0, 1);
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

const EditorCanvas = forwardRef<CanvasHandle, Props>(function EditorCanvas(
  {
    items,
    activeId,
    onActivate,
    tool,
    comparing,
    brush,
    shapeDefaults,
    cropDraft,
    aspect,
    selectedId,
    onZoomChange,
    onCropDraft,
    onSampleColor,
    onStrokeBegin,
    onStrokeExtend,
    onStrokeSet,
    onStrokeEnd,
    onObjectAdd,
    onTextAdd,
    onObjectPatch,
    onObjectSelect,
    onPreview,
  },
  ref,
) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  /** The active photo's finished composite, for colour picking and export. */
  const compositeRef = useRef<HTMLCanvasElement | null>(null);
  /** One cached composite per open photo; the cache owns their lifetimes. */
  const compositesRef = useRef(
    new Map<string, { doc: Doc; key: string; canvas: HTMLCanvasElement }>(),
  );

  useEffect(() => {
    const cache = compositesRef.current;
    return () => {
      for (const entry of cache.values()) {
        entry.canvas.width = 0;
        entry.canvas.height = 0;
      }
      cache.clear();
    };
  }, []);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [hoverHandle, setHoverHandle] = useState<CropHandle>(null);
  const [hint, setHint] = useState<string | null>(null);

  const zoomRef = useRef(zoom);
  const panRef = useRef(pan);
  zoomRef.current = zoom;
  panRef.current = pan;

  const active = items.find((i) => i.id === activeId) ?? items[0];
  const doc = active.doc;

  const scale = previewScale(doc);
  const cropping = tool === "crop";
  const geom = geomSize(doc);
  const matrix = useMemo(() => geomMatrix(doc, 1), [doc]);

  /**
   * What each photo occupies on the board. The one being cropped shows its
   * whole frame so the crop box can be dragged outside the current crop, so
   * its slot grows for as long as the crop tool is open.
   */
  const viewOf = useCallback(
    (item: BoardItem) => {
      const g = geomSize(item.doc);
      if (cropping && item.id === active.id) return { x: 0, y: 0, w: g.w, h: g.h };
      return item.doc.crop ?? { x: 0, y: 0, w: g.w, h: g.h };
    },
    [cropping, active.id],
  );

  // The area of the active photo shown on screen, in its geometry units.
  const view = useMemo(() => viewOf(active), [viewOf, active]);

  const viewRef = useRef(view);
  viewRef.current = view;

  const board: Board = useMemo(
    () => layoutBoard(items.map((i) => ({ id: i.id, ...viewOf(i) }))),
    [items, viewOf],
  );
  const boardRef = useRef(board);
  boardRef.current = board;

  const activeSlot = useMemo(
    () => slotOf(board, active.id) ?? { id: active.id, x: 0, y: 0, w: view.w, h: view.h },
    [board, active.id, view.w, view.h],
  );
  const activeSlotRef = useRef(activeSlot);
  activeSlotRef.current = activeSlot;

  const brushRef = useRef(brush);
  brushRef.current = brush;

  /* ---------- measurement ---------- */
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  /** Frames any world-space box, pan included. */
  const fitBox = useCallback((box: { x: number; y: number; w: number; h: number }) => {
    const el = wrapRef.current;
    if (!el || box.w <= 0 || box.h <= 0) return;
    const pad = el.clientWidth < 640 ? 24 : 56;
    const z = Math.min((el.clientWidth - pad) / box.w, (el.clientHeight - pad) / box.h);
    const next = clamp(z, 0.02, 16);
    setZoom(next);
    setPan({
      x: (el.clientWidth - box.w * next) / 2 - box.x * next,
      y: (el.clientHeight - box.h * next) / 2 - box.y * next,
    });
  }, []);

  /** Fit shows the whole board — every open photo at once. */
  const fit = useCallback(() => {
    const b = boardRef.current;
    fitBox({ x: 0, y: 0, w: b.w, h: b.h });
  }, [fitBox]);

  /** Fit just the photo being worked on. */
  const fitActive = useCallback(() => fitBox(activeSlotRef.current), [fitBox]);

  // Re-fit when the board changes shape, not on every edit.
  const fitKey = `${board.w}x${board.h}|${items.length}|${size.w}x${size.h}|${cropping}`;
  const lastFit = useRef("");
  useEffect(() => {
    if (size.w === 0 || size.h === 0) return;
    if (lastFit.current === fitKey) return;
    lastFit.current = fitKey;
    fit();
  }, [fitKey, fit, size.w, size.h]);

  useEffect(() => onZoomChange(zoom), [zoom, onZoomChange]);

  const zoomAround = useCallback((next: number, cx: number, cy: number) => {
    const z = clamp(next, 0.02, 16);
    const k = z / zoomRef.current;
    setPan({ x: cx - (cx - panRef.current.x) * k, y: cy - (cy - panRef.current.y) * k });
    setZoom(z);
  }, []);

  useImperativeHandle(ref, () => ({
    zoomBy: (f) => {
      const el = wrapRef.current;
      zoomAround(zoomRef.current * f, (el?.clientWidth ?? 0) / 2, (el?.clientHeight ?? 0) / 2);
    },
    zoomTo: (z) => {
      const el = wrapRef.current;
      zoomAround(z, (el?.clientWidth ?? 0) / 2, (el?.clientHeight ?? 0) / 2);
    },
    fit,
    fitActive,
    actualSize: () => {
      const el = wrapRef.current;
      zoomAround(1, (el?.clientWidth ?? 0) / 2, (el?.clientHeight ?? 0) / 2);
    },
    getComposite: () => compositeRef.current,
  }));

  /* ---------- rendering ---------- */
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const el = wrapRef.current;
    if (!canvas || !el) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = el.clientWidth;
    const cssH = el.clientHeight;
    if (cssW === 0 || cssH === 0) return;
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    /* Every open photo, each from its own cached composite. Only a photo whose
       recipe actually changed is re-rendered, so a dozen open images cost one
       render per frame rather than a dozen. */
    const cache = compositesRef.current;
    const live = new Set<string>();
    let activeComposite: HTMLCanvasElement | null = null;

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    for (const item of items) {
      const slot = slotOf(board, item.id);
      if (!slot) continue;
      live.add(item.id);

      const isActive = item.id === active.id;
      const itemScale = previewScale(item.doc);
      const shown =
        isActive && comparing
          ? { ...item.doc, adjust: { ...NEUTRAL }, strokes: [], objects: [] }
          : item.doc;
      const ignoreCrop = isActive && cropping;
      const key = `${comparing && isActive ? "orig" : "edit"}|${ignoreCrop ? "full" : "crop"}|${itemScale.toFixed(5)}`;

      const hit = cache.get(item.id);
      let composite: HTMLCanvasElement;
      if (hit && hit.doc === shown && hit.key === key) {
        composite = hit.canvas;
      } else {
        composite = renderDoc(shown, item.source, itemScale, {
          ignoreCrop,
          ignoreResize: true,
        });
        if (hit) {
          hit.canvas.width = 0;
          hit.canvas.height = 0;
        }
        cache.set(item.id, { doc: shown, key, canvas: composite });
      }
      if (isActive) activeComposite = composite;

      const sx = pan.x + slot.x * zoom;
      const sy = pan.y + slot.y * zoom;
      const sw = slot.w * zoom;
      const sh = slot.h * zoom;

      // Cheap cull: a board panned off screen should cost nothing.
      if (sx > cssW || sy > cssH || sx + sw < 0 || sy + sh < 0) continue;

      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.6)";
      ctx.shadowBlur = isActive ? 34 : 18;
      ctx.shadowOffsetY = isActive ? 10 : 5;
      ctx.fillStyle = UI.mat;
      ctx.fillRect(sx, sy, sw, sh);
      ctx.restore();

      ctx.drawImage(composite, sx, sy, sw, sh);

      // Which photo the tools will act on has to be unmistakable.
      ctx.save();
      if (isActive && items.length > 1) {
        ctx.strokeStyle = UI.live;
        ctx.lineWidth = 2;
        ctx.strokeRect(sx - 1, sy - 1, sw + 2, sh + 2);
      } else if (!isActive) {
        ctx.strokeStyle = "rgba(255,255,255,0.14)";
        ctx.lineWidth = 1;
        ctx.strokeRect(sx - 0.5, sy - 0.5, sw + 1, sh + 1);
      }
      ctx.restore();

      // Names only earn their space once there is more than one photo.
      if (items.length > 1 && sh > 40) {
        ctx.save();
        ctx.font = "600 12px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.textBaseline = "alphabetic";
        ctx.textAlign = "left";
        const label = item.name.length > 24 ? item.name.slice(0, 23) + "…" : item.name;
        ctx.fillStyle = isActive ? UI.live : "rgba(255,255,255,0.45)";
        ctx.fillText(label, sx, sy - 7);
        ctx.restore();
      }
    }

    // Drop composites for photos that are no longer open.
    for (const [id, entry] of cache) {
      if (live.has(id)) continue;
      entry.canvas.width = 0;
      entry.canvas.height = 0;
      cache.delete(id);
    }

    compositeRef.current = activeComposite;
    if (activeComposite && !comparing) onPreview(activeComposite);

    const v = view;
    const dx = pan.x + activeSlot.x * zoom;
    const dy = pan.y + activeSlot.y * zoom;
    const dw = v.w * zoom;
    const dh = v.h * zoom;

    /* crop overlay */
    if (cropping && cropDraft) {
      const cx = dx + cropDraft.x * zoom;
      const cy = dy + cropDraft.y * zoom;
      const cw = cropDraft.w * zoom;
      const ch = cropDraft.h * zoom;

      ctx.save();
      ctx.fillStyle = UI.scrim;
      ctx.beginPath();
      ctx.rect(dx, dy, dw, dh);
      ctx.rect(cx, cy, cw, ch);
      ctx.fill("evenodd");
      ctx.restore();

      ctx.save();
      ctx.strokeStyle = UI.rule;
      ctx.lineWidth = 1;
      for (let i = 1; i < 3; i++) {
        ctx.beginPath();
        ctx.moveTo(cx + (cw / 3) * i, cy);
        ctx.lineTo(cx + (cw / 3) * i, cy + ch);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(cx, cy + (ch / 3) * i);
        ctx.lineTo(cx + cw, cy + (ch / 3) * i);
        ctx.stroke();
      }
      ctx.strokeStyle = UI.on;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(cx, cy, cw, ch);

      // Corner brackets read as grab targets more clearly than dots do, and
      // they are the thing you aim at, so they carry the live colour.
      ctx.strokeStyle = UI.live;
      ctx.lineWidth = 3.5;
      ctx.lineCap = "butt";
      const arm = Math.min(22, cw / 3, ch / 3);
      const bracket = (bx: number, by: number, sx: number, sy: number) => {
        ctx.beginPath();
        ctx.moveTo(bx + sx * arm, by);
        ctx.lineTo(bx, by);
        ctx.lineTo(bx, by + sy * arm);
        ctx.stroke();
      };
      bracket(cx, cy, 1, 1);
      bracket(cx + cw, cy, -1, 1);
      bracket(cx, cy + ch, 1, -1);
      bracket(cx + cw, cy + ch, -1, -1);

      ctx.lineWidth = 3.5;
      const edge = (ex: number, ey: number, horiz: boolean) => {
        const half = Math.min(14, (horiz ? cw : ch) / 4);
        ctx.beginPath();
        if (horiz) {
          ctx.moveTo(ex - half, ey);
          ctx.lineTo(ex + half, ey);
        } else {
          ctx.moveTo(ex, ey - half);
          ctx.lineTo(ex, ey + half);
        }
        ctx.stroke();
      };
      edge(cx + cw / 2, cy, true);
      edge(cx + cw / 2, cy + ch, true);
      edge(cx, cy + ch / 2, false);
      edge(cx + cw, cy + ch / 2, false);

      // Live pixel size, pinned just under the box.
      const label = `${Math.round(cropDraft.w)} × ${Math.round(cropDraft.h)}`;
      ctx.font = "600 12px ui-monospace, SFMono-Regular, Menlo, monospace";
      const tw = ctx.measureText(label).width;
      const ly = cy + ch + 10;
      ctx.fillStyle = UI.pill;
      ctx.beginPath();
      ctx.roundRect(cx + cw / 2 - tw / 2 - 8, ly, tw + 16, 22, 5);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.textBaseline = "middle";
      ctx.textAlign = "center";
      ctx.fillText(label, cx + cw / 2, ly + 11);
      ctx.restore();
    }

    /* selection overlay */
    const selected = doc.objects.find((o) => o.id === selectedId);
    if (selected && !cropping && (tool === "text" || tool === "shape" || tool === "pan")) {
      ctx.save();
      ctx.strokeStyle = UI.live;
      ctx.lineWidth = 1.5;
      const toCss = (nx: number, ny: number) => ({
        x: dx + (nx * geom.w - v.x) * zoom,
        y: dy + (ny * geom.h - v.y) * zoom,
      });
      if (selected.kind === "shape") {
        const a = toCss(selected.x1, selected.y1);
        const b = toCss(selected.x2, selected.y2);
        ctx.setLineDash([5, 4]);
        ctx.strokeRect(
          Math.min(a.x, b.x) - 3,
          Math.min(a.y, b.y) - 3,
          Math.abs(b.x - a.x) + 6,
          Math.abs(b.y - a.y) + 6,
        );
        ctx.setLineDash([]);
        for (const p of [a, b]) {
          ctx.beginPath();
          ctx.arc(p.x, p.y, 6, 0, Math.PI * 2);
          ctx.fillStyle = UI.live;
          ctx.fill();
          ctx.strokeStyle = UI.mat;
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
      } else {
        const bounds = textBoundsNorm(selected, geom.w, geom.h);
        const p = toCss(bounds.x, bounds.y);
        ctx.setLineDash([5, 4]);
        ctx.strokeRect(p.x - 3, p.y - 3, bounds.w * geom.w * zoom + 6, bounds.h * geom.h * zoom + 6);
      }
      ctx.restore();
    }
  }, [
    items,
    active,
    board,
    activeSlot,
    doc,
    cropping,
    cropDraft,
    pan,
    zoom,
    view,
    comparing,
    tool,
    selectedId,
    geom.w,
    geom.h,
    onPreview,
  ]);

  const rafRef = useRef(0);
  useEffect(() => {
    cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(rafRef.current);
  }, [draw]);

  /* ---------- coordinate helpers ---------- */
  const localCss = (e: { clientX: number; clientY: number }) => {
    const el = wrapRef.current;
    if (!el) return { x: 0, y: 0 };
    const r = el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  /** Board world coordinates for a point on screen. */
  const worldFromCss = useCallback(
    (c: Point) => ({
      x: (c.x - panRef.current.x) / zoomRef.current,
      y: (c.y - panRef.current.y) / zoomRef.current,
    }),
    [],
  );

  /**
   * Geometry coordinates *of the active photo*. Everything the tools do is
   * expressed in these, which is why the board needed no other change: the
   * active photo's corner is the origin, exactly as it was when one photo was
   * all there could be.
   */
  const geomFromCss = useCallback((c: Point) => {
    const slot = activeSlotRef.current;
    const w = worldFromCss(c);
    return {
      x: w.x - slot.x + viewRef.current.x,
      y: w.y - slot.y + viewRef.current.y,
    };
  }, [worldFromCss]);

  const sourceFromCss = useCallback(
    (c: Point) => {
      const g = geomFromCss(c);
      const p = matrix.inverse().transformPoint(new DOMPoint(g.x, g.y));
      return { x: p.x, y: p.y };
    },
    [matrix, geomFromCss],
  );

  const sampleGeom = useCallback(
    (g: Point): string | null => {
      const composite = compositeRef.current;
      if (!composite) return null;
      const px = Math.round((g.x - viewRef.current.x) * scale);
      const py = Math.round((g.y - viewRef.current.y) * scale);
      if (px < 0 || py < 0 || px >= composite.width || py >= composite.height) return null;
      const ctx = composite.getContext("2d", { willReadFrequently: true });
      if (!ctx) return null;
      try {
        const d = ctx.getImageData(px, py, 1, 1).data;
        return toHex(d[0], d[1], d[2]);
      } catch {
        return null;
      }
    },
    [scale],
  );

  const sampleAt = useCallback(
    (c: Point) => sampleGeom(geomFromCss(c)),
    [sampleGeom, geomFromCss],
  );

  /**
   * The colour for a "hide this box" rectangle: the median of samples taken
   * just outside its edge, so the patch matches the background it sits in and
   * is not thrown off by one stray pixel of the thing being covered.
   */
  const sampleBoxEdge = useCallback(
    (a: Point, b: Point): string | null => {
      const x0 = Math.min(a.x, b.x);
      const y0 = Math.min(a.y, b.y);
      const x1 = Math.max(a.x, b.x);
      const y1 = Math.max(a.y, b.y);
      const off = Math.max(2, Math.min(x1 - x0, y1 - y0) * 0.08);
      const pts: Point[] = [];
      for (let i = 0; i <= 6; i++) {
        const t = i / 6;
        pts.push({ x: x0 + (x1 - x0) * t, y: y0 - off });
        pts.push({ x: x0 + (x1 - x0) * t, y: y1 + off });
        pts.push({ x: x0 - off, y: y0 + (y1 - y0) * t });
        pts.push({ x: x1 + off, y: y0 + (y1 - y0) * t });
      }
      const rs: number[] = [];
      const gs: number[] = [];
      const bs: number[] = [];
      for (const p of pts) {
        const hex = sampleGeom(p);
        if (!hex) continue;
        rs.push(parseInt(hex.slice(1, 3), 16));
        gs.push(parseInt(hex.slice(3, 5), 16));
        bs.push(parseInt(hex.slice(5, 7), 16));
      }
      if (!rs.length) return null;
      const mid = (xs: number[]) => {
        xs.sort((p, q) => p - q);
        return xs[Math.floor(xs.length / 2)];
      };
      return toHex(mid(rs), mid(gs), mid(bs));
    },
    [sampleGeom],
  );

  const hitCropHandle = useCallback(
    (c: Point): CropHandle => {
      if (!cropDraft) return null;
      const dx = panRef.current.x;
      const dy = panRef.current.y;
      const z = zoomRef.current;
      const cx = dx + cropDraft.x * z;
      const cy = dy + cropDraft.y * z;
      const cw = cropDraft.w * z;
      const ch = cropDraft.h * z;
      const pts: Array<[CropHandle, number, number]> = [
        ["nw", cx, cy],
        ["n", cx + cw / 2, cy],
        ["ne", cx + cw, cy],
        ["e", cx + cw, cy + ch / 2],
        ["se", cx + cw, cy + ch],
        ["s", cx + cw / 2, cy + ch],
        ["sw", cx, cy + ch],
        ["w", cx, cy + ch / 2],
      ];
      for (const [name, hx, hy] of pts) {
        if (Math.hypot(c.x - hx, c.y - hy) <= HIT) return name;
      }
      if (c.x >= cx && c.x <= cx + cw && c.y >= cy && c.y <= cy + ch) return "move";
      return null;
    },
    [cropDraft],
  );

  /** Object under the cursor, topmost first. */
  const hitObject = useCallback(
    (c: Point): EditorObject | null => {
      const g = geomFromCss(c);
      const nx = g.x / geom.w;
      const ny = g.y / geom.h;
      const slackX = OBJ_HIT / zoomRef.current / geom.w;
      const slackY = OBJ_HIT / zoomRef.current / geom.h;
      for (let i = doc.objects.length - 1; i >= 0; i--) {
        const o = doc.objects[i];
        if (o.hidden) continue;
        if (o.kind === "text") {
          const b = textBoundsNorm(o, geom.w, geom.h);
          if (nx >= b.x - slackX && nx <= b.x + b.w + slackX && ny >= b.y - slackY && ny <= b.y + b.h + slackY) {
            return o;
          }
        } else if (o.shape === "line" || o.shape === "arrow") {
          const d = distToSegment(
            { x: nx * geom.w, y: ny * geom.h },
            { x: o.x1 * geom.w, y: o.y1 * geom.h },
            { x: o.x2 * geom.w, y: o.y2 * geom.h },
          );
          if (d <= Math.max(o.width, OBJ_HIT / zoomRef.current)) return o;
        } else {
          const x0 = Math.min(o.x1, o.x2) - slackX;
          const x1 = Math.max(o.x1, o.x2) + slackX;
          const y0 = Math.min(o.y1, o.y2) - slackY;
          const y1 = Math.max(o.y1, o.y2) + slackY;
          if (nx >= x0 && nx <= x1 && ny >= y0 && ny <= y1) return o;
        }
      }
      return null;
    },
    [doc.objects, geom.w, geom.h, geomFromCss],
  );

  /** Which endpoint of the selected shape, if any, is under the cursor. */
  const hitShapeHandle = useCallback(
    (c: Point): 1 | 2 | null => {
      const o = doc.objects.find((x) => x.id === selectedId);
      if (!o || o.kind !== "shape") return null;
      const z = zoomRef.current;
      const toCss = (nx: number, ny: number) => ({
        x: panRef.current.x + (nx * geom.w - viewRef.current.x) * z,
        y: panRef.current.y + (ny * geom.h - viewRef.current.y) * z,
      });
      const a = toCss(o.x1, o.y1);
      const b = toCss(o.x2, o.y2);
      if (Math.hypot(c.x - a.x, c.y - a.y) <= HIT) return 1;
      if (Math.hypot(c.x - b.x, c.y - b.y) <= HIT) return 2;
      return null;
    },
    [doc.objects, selectedId, geom.w, geom.h],
  );

  /* ---------- interaction ---------- */
  type Drag =
    | { kind: "pan"; start: Point; startPan: Point }
    | { kind: "crop"; handle: CropHandle; start: Point; startCrop: Crop }
    | { kind: "brush"; start: Point; strokeShape: StrokeShape; startSource: Point }
    | { kind: "object-move"; id: string; start: Point; origin: EditorObject }
    | { kind: "object-handle"; id: string; which: 1 | 2 }
    | { kind: "object-new"; id: string; anchor: Point };

  const drag = useRef<Drag | null>(null);
  const pending = useRef<Point[]>([]);
  const flushRaf = useRef(0);
  const lastStrokeEnd = useRef<Point | null>(null);
  const pointers = useRef(new Map<number, Point>());
  const pinch = useRef<{ dist: number; zoom: number; mid: Point } | null>(null);

  const flushPoints = useCallback(() => {
    if (pending.current.length) {
      onStrokeExtend(pending.current);
      pending.current = [];
    }
    flushRaf.current = 0;
  }, [onStrokeExtend]);

  const makeStroke = useCallback(
    (points: Point[], color: string): Stroke => ({
      id: uid(),
      mode: brushRef.current.mode,
      shape: brushRef.current.shape,
      color,
      size: brushRef.current.size,
      softness: brushRef.current.softness,
      opacity: brushRef.current.opacity,
      points,
    }),
    [],
  );

  const onPointerDown = (e: React.PointerEvent) => {
    const el = wrapRef.current;
    if (!el) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      // Two fingers: pinch to zoom, and cancel whatever one finger started.
      const [a, b] = [...pointers.current.values()];
      const r = el.getBoundingClientRect();
      pinch.current = {
        dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        zoom: zoomRef.current,
        mid: { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top },
      };
      drag.current = null;
      return;
    }
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // Some input devices report a pointer id that cannot be captured.
    }
    const c = localCss(e);

    /* Clicking another photo moves the tools onto it, and does nothing else:
       the click that selects is never also the click that edits, or picking a
       photo up with the brush would paint on it. */
    if (e.button === 0) {
      const w = worldFromCss(c);
      const under = slotAt(boardRef.current, w.x, w.y);
      if (under && under.id !== active.id) {
        onActivate(under.id);
        return;
      }
      // An empty patch of board with the move tool pans; with any other tool
      // it is a miss, not a stray stroke on the photo you are working on.
      if (!under && tool !== "pan" && e.button === 0) {
        drag.current = { kind: "pan", start: c, startPan: { ...pan } };
        return;
      }
    }

    if (e.button === 1 || tool === "pan") {
      // The move tool still selects objects, so a caption can be nudged
      // without switching tools first.
      if (tool === "pan" && e.button === 0) {
        const hit = hitObject(c);
        if (hit) {
          onObjectSelect(hit.id);
          drag.current = { kind: "object-move", id: hit.id, start: c, origin: hit };
          return;
        }
        onObjectSelect(null);
      }
      drag.current = { kind: "pan", start: c, startPan: { ...pan } };
      return;
    }

    if (tool === "crop" && cropDraft) {
      const h = hitCropHandle(c);
      if (h) {
        drag.current = { kind: "crop", handle: h, start: c, startCrop: { ...cropDraft } };
        return;
      }
      drag.current = { kind: "pan", start: c, startPan: { ...pan } };
      return;
    }

    if (tool === "brush") {
      // Alt-click picks a colour by hand, in every brush mode.
      if (e.altKey) {
        const hex = sampleAt(c);
        if (hex) onSampleColor(hex);
        return;
      }
      const src = sourceFromCss(c);
      const shape = brush.shape;

      // Shift-click joins a straight line from where the last stroke ended:
      // the quickest way to cover a line of text cleanly.
      if (e.shiftKey && shape !== "rect" && lastStrokeEnd.current) {
        let color = brush.color;
        if (brush.autoPick && brush.mode === "paint") {
          const hex = sampleAt(c);
          if (hex) {
            color = hex;
            onSampleColor(hex);
          }
        }
        onStrokeBegin(makeStroke([lastStrokeEnd.current, src], color));
        onStrokeEnd();
        lastStrokeEnd.current = src;
        return;
      }

      let color = brush.color;
      if (brush.autoPick && brush.mode === "paint") {
        const hex = sampleAt(c);
        if (hex) {
          color = hex;
          onSampleColor(hex);
        }
      }
      drag.current = { kind: "brush", start: c, strokeShape: shape, startSource: src };
      onStrokeBegin(makeStroke(shape === "rect" ? [src, src] : [src], color));
      return;
    }

    if (tool === "shape") {
      const handle = hitShapeHandle(c);
      if (handle) {
        drag.current = { kind: "object-handle", id: selectedId as string, which: handle };
        return;
      }
      const hit = hitObject(c);
      if (hit) {
        onObjectSelect(hit.id);
        drag.current = { kind: "object-move", id: hit.id, start: c, origin: hit };
        return;
      }
      const g = geomFromCss(c);
      const nx = clamp(g.x / geom.w, 0, 1);
      const ny = clamp(g.y / geom.h, 0, 1);
      const shape = makeShape({
        shape: shapeDefaults.shape,
        x1: nx,
        y1: ny,
        x2: nx,
        y2: ny,
        stroke: shapeDefaults.stroke,
        fill: shapeDefaults.fill,
        width: shapeDefaults.width,
        dashed: shapeDefaults.dashed,
        radius: shapeDefaults.radius,
      });
      onObjectAdd(shape);
      onObjectSelect(shape.id);
      drag.current = { kind: "object-new", id: shape.id, anchor: { x: nx, y: ny } };
      return;
    }

    if (tool === "text") {
      const hit = hitObject(c);
      if (hit && hit.kind === "text") {
        onObjectSelect(hit.id);
        drag.current = { kind: "object-move", id: hit.id, start: c, origin: hit };
        return;
      }
      const g = geomFromCss(c);
      onObjectSelect(null);
      // PhotoEditor owns the default styling for new text.
      onTextAdd(clamp(g.x / geom.w, 0, 1), clamp(g.y / geom.h, 0, 1));
      return;
    }

    drag.current = { kind: "pan", start: c, startPan: { ...pan } };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const el = wrapRef.current;
    if (pointers.current.has(e.pointerId)) {
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    if (pinch.current && pointers.current.size >= 2 && el) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      zoomAround(
        pinch.current.zoom * (dist / pinch.current.dist),
        pinch.current.mid.x,
        pinch.current.mid.y,
      );
      return;
    }

    const c = localCss(e);

    if (cursorRef.current && tool === "brush") {
      const d = brush.size * zoomRef.current * Math.hypot(matrix.a, matrix.b);
      cursorRef.current.style.transform = `translate(${c.x}px, ${c.y}px) translate(-50%,-50%)`;
      cursorRef.current.style.width = `${Math.max(6, d)}px`;
      cursorRef.current.style.height = `${Math.max(6, d)}px`;
      cursorRef.current.style.opacity = "1";
    }

    const d = drag.current;
    if (!d) {
      if (tool === "crop") setHoverHandle(hitCropHandle(c));
      return;
    }

    if (d.kind === "pan") {
      setPan({ x: d.startPan.x + (c.x - d.start.x), y: d.startPan.y + (c.y - d.start.y) });
      return;
    }

    if (d.kind === "brush") {
      if (d.strokeShape === "rect") {
        onStrokeSet([d.startSource, sourceFromCss(c)]);
      } else if (d.strokeShape === "free") {
        pending.current.push(sourceFromCss(c));
        if (!flushRaf.current) flushRaf.current = requestAnimationFrame(flushPoints);
      } else {
        // Straight-line mode: the second point follows the cursor.
        let p = sourceFromCss(c);
        if (e.shiftKey) p = snapToAxis(d.startSource, p);
        onStrokeSet([d.startSource, p]);
      }
      return;
    }

    if (d.kind === "object-new") {
      const g = geomFromCss(c);
      let nx = clamp(g.x / geom.w, 0, 1);
      let ny = clamp(g.y / geom.h, 0, 1);
      if (e.shiftKey) {
        // Shift makes a square, a circle, or a 45-degree line.
        const dxp = (nx - d.anchor.x) * geom.w;
        const dyp = (ny - d.anchor.y) * geom.h;
        const s = Math.max(Math.abs(dxp), Math.abs(dyp));
        nx = clamp(d.anchor.x + (Math.sign(dxp) * s) / geom.w, 0, 1);
        ny = clamp(d.anchor.y + (Math.sign(dyp) * s) / geom.h, 0, 1);
      }
      onObjectPatch(d.id, { x2: nx, y2: ny }, `shape-draw-${d.id}`);
      return;
    }

    if (d.kind === "object-handle") {
      const g = geomFromCss(c);
      const nx = clamp(g.x / geom.w, 0, 1);
      const ny = clamp(g.y / geom.h, 0, 1);
      onObjectPatch(
        d.id,
        d.which === 1 ? { x1: nx, y1: ny } : { x2: nx, y2: ny },
        `shape-handle-${d.id}`,
      );
      return;
    }

    if (d.kind === "object-move") {
      const dxn = (c.x - d.start.x) / zoomRef.current / geom.w;
      const dyn = (c.y - d.start.y) / zoomRef.current / geom.h;
      if (d.origin.kind === "text") {
        onObjectPatch(
          d.id,
          { x: clamp(d.origin.x + dxn, 0, 1), y: clamp(d.origin.y + dyn, 0, 1) },
          `move-${d.id}`,
        );
      } else {
        onObjectPatch(
          d.id,
          {
            x1: clamp(d.origin.x1 + dxn, 0, 1),
            y1: clamp(d.origin.y1 + dyn, 0, 1),
            x2: clamp(d.origin.x2 + dxn, 0, 1),
            y2: clamp(d.origin.y2 + dyn, 0, 1),
          },
          `move-${d.id}`,
        );
      }
      return;
    }

    if (d.kind === "crop") {
      const z = zoomRef.current;
      const ddx = (c.x - d.start.x) / z;
      const ddy = (c.y - d.start.y) / z;
      const s = d.startCrop;
      let { x, y, w, h } = s;
      const MIN = 24;
      switch (d.handle) {
        case "move":
          x = clamp(s.x + ddx, 0, geom.w - s.w);
          y = clamp(s.y + ddy, 0, geom.h - s.h);
          break;
        case "nw":
          x = clamp(s.x + ddx, 0, s.x + s.w - MIN);
          y = clamp(s.y + ddy, 0, s.y + s.h - MIN);
          w = s.x + s.w - x;
          h = s.y + s.h - y;
          break;
        case "ne":
          y = clamp(s.y + ddy, 0, s.y + s.h - MIN);
          w = clamp(s.w + ddx, MIN, geom.w - s.x);
          h = s.y + s.h - y;
          break;
        case "sw":
          x = clamp(s.x + ddx, 0, s.x + s.w - MIN);
          w = s.x + s.w - x;
          h = clamp(s.h + ddy, MIN, geom.h - s.y);
          break;
        case "se":
          w = clamp(s.w + ddx, MIN, geom.w - s.x);
          h = clamp(s.h + ddy, MIN, geom.h - s.y);
          break;
        case "n":
          y = clamp(s.y + ddy, 0, s.y + s.h - MIN);
          h = s.y + s.h - y;
          break;
        case "s":
          h = clamp(s.h + ddy, MIN, geom.h - s.y);
          break;
        case "w":
          x = clamp(s.x + ddx, 0, s.x + s.w - MIN);
          w = s.x + s.w - x;
          break;
        case "e":
          w = clamp(s.w + ddx, MIN, geom.w - s.x);
          break;
        default:
          break;
      }

      // Width and height move independently unless a ratio is locked, which
      // is what makes the crop free-form.
      if (aspect && d.handle && d.handle !== "move") {
        const right = s.x + s.w;
        const bottom = s.y + s.h;
        if (d.handle === "n" || d.handle === "s") w = h * aspect;
        else h = w / aspect;
        if (h > geom.h) {
          h = geom.h;
          w = h * aspect;
        }
        if (w > geom.w) {
          w = geom.w;
          h = w / aspect;
        }
        x = d.handle.includes("w") ? clamp(right - w, 0, geom.w - w) : clamp(x, 0, geom.w - w);
        y = d.handle.includes("n") ? clamp(bottom - h, 0, geom.h - h) : clamp(y, 0, geom.h - h);
      }

      onCropDraft({ x, y, w, h });
    }
  };

  const endDrag = (e: React.PointerEvent) => {
    const el = wrapRef.current;
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    try {
      if (el?.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    const d = drag.current;
    if (d?.kind === "brush") {
      cancelAnimationFrame(flushRaf.current);
      flushRaf.current = 0;
      flushPoints();
      if (d.strokeShape === "rect") {
        const end = sourceFromCss(localCss(e));
        const a = matrix.transformPoint(new DOMPoint(d.startSource.x, d.startSource.y));
        const b = matrix.transformPoint(new DOMPoint(end.x, end.y));
        const sampled =
          brushRef.current.mode === "paint" && brushRef.current.autoPick
            ? sampleBoxEdge({ x: a.x, y: a.y }, { x: b.x, y: b.y })
            : null;
        onStrokeSet([d.startSource, end], sampled ?? undefined);
        if (sampled) onSampleColor(sampled);
      } else {
        lastStrokeEnd.current = sourceFromCss(localCss(e));
      }
      onStrokeEnd();
    }
    drag.current = null;
  };

  const onWheel = (e: React.WheelEvent) => {
    if (!(e.ctrlKey || e.metaKey)) {
      setPan((p) => ({ x: p.x - e.deltaX, y: p.y - e.deltaY }));
      return;
    }
    const c = localCss(e);
    zoomAround(zoomRef.current * Math.pow(0.995, e.deltaY), c.x, c.y);
  };

  /* ---------- hints ---------- */
  useEffect(() => {
    const messages: Partial<Record<Tool, string>> = {
      crop: "Drag any corner or edge — width and height move independently",
      brush:
        brush.shape === "rect"
          ? "Drag a box over what you want gone"
          : brush.shape === "line"
            ? "Drag for a straight line, or shift-click to carry on from the last one"
            : "Paint over what you want gone · Alt-click picks a colour",
      shape: "Drag to draw · hold Shift to keep it square",
      text: "Click to place text, then drag it",
    };
    const m = messages[tool];
    if (!m) {
      setHint(null);
      return;
    }
    setHint(m);
    const t = setTimeout(() => setHint(null), 4200);
    return () => clearTimeout(t);
  }, [tool, brush.shape]);

  const cursor =
    tool === "pan"
      ? "grab"
      : tool === "brush"
        ? "none"
        : tool === "text"
          ? "text"
          : tool === "shape"
            ? "crosshair"
            : hoverHandle === "move"
              ? "move"
              : hoverHandle === "n" || hoverHandle === "s"
                ? "ns-resize"
                : hoverHandle === "e" || hoverHandle === "w"
                  ? "ew-resize"
                  : hoverHandle === "nw" || hoverHandle === "se"
                    ? "nwse-resize"
                    : hoverHandle === "ne" || hoverHandle === "sw"
                      ? "nesw-resize"
                      : "crosshair";

  const selectedName = doc.objects.find((o) => o.id === selectedId);

  return (
    <div
      ref={wrapRef}
      className="epv-checker relative h-full w-full touch-none overflow-hidden bg-shell"
      style={{ cursor }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onPointerLeave={() => {
        if (cursorRef.current) cursorRef.current.style.opacity = "0";
      }}
      onWheel={onWheel}
    >
      <canvas ref={canvasRef} className="block h-full w-full" />

      {tool === "brush" && (
        <div
          ref={cursorRef}
          aria-hidden="true"
          style={{
            opacity: 0,
            borderColor: brush.mode === "erase" ? "rgba(255,255,255,0.95)" : brush.color,
            borderStyle: brush.mode === "erase" ? "dashed" : "solid",
          }}
          className="pointer-events-none absolute left-0 top-0 rounded-full border-2 shadow-[0_0_0_1.5px_rgba(0,0,0,0.6)] transition-opacity"
        />
      )}

      {hint && (
        <div className="epv-toast pointer-events-none absolute left-1/2 top-4 z-10 -translate-x-1/2 rounded-full bg-shell/90 px-4 py-2 text-[0.8125rem] font-medium text-shell-text ring-1 ring-shell-line backdrop-blur">
          {hint}
        </div>
      )}

      {selectedName && (tool === "shape" || tool === "text") && (
        <div className="pointer-events-none absolute bottom-3 left-3 z-10 rounded-full bg-shell/90 px-3 py-1.5 font-mono text-[0.75rem] text-cyan ring-1 ring-shell-line">
          {objectLabel(selectedName)}
        </div>
      )}
    </div>
  );
});

function snapToAxis(a: Point, b: Point): Point {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (Math.abs(dx) > Math.abs(dy) * 2) return { x: b.x, y: a.y };
  if (Math.abs(dy) > Math.abs(dx) * 2) return { x: a.x, y: b.y };
  return b;
}

export default EditorCanvas;
