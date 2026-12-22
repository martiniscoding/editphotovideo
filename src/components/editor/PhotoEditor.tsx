"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  geomSize,
  histogramOf,
  previewScale,
  type Histogram as Hist,
} from "../../editor/render";
import { applyPreset, type Preset } from "../../editor/presets";
import {
  clearSession,
  forgetImage,
  loadSession,
  requestPersistence,
  saveImageBlob,
  saveSession,
} from "../../editor/storage";
import {
  clamp,
  makeText,
  newDoc,
  uid,
  type Adjustments,
  type Crop,
  type Doc,
  type EditorObject,
  type Point,
  type ShapeItem,
  type Stroke,
  type TextItem,
  type Tool,
} from "../../editor/types";
import EditorCanvas, {
  type BrushSettings,
  type CanvasHandle,
  type ShapeDefaults,
} from "./EditorCanvas";
import ExportDialog from "./ExportDialog";
import ShortcutsDialog from "./ShortcutsDialog";
import Toasts, { useToasts } from "./Toasts";
import {
  AdjustPanel,
  CropPanel,
  ImagesPanel,
  ObjectsPanel,
  OutputPanel,
  RetouchPanel,
  ShapePanel,
  TextPanel,
  TransformPanel,
} from "./panels";
import { BarButton, Group, Icon, ToolButton } from "./ui";
import Wordmark from "../Wordmark";

/** One open photograph, with the bytes it came from so it can be re-saved. */
export type Item = {
  id: string;
  name: string;
  doc: Doc;
  source: ImageBitmap;
  blob: Blob;
};

/** Undo is per photograph: undoing on one must never rewind another. */
type History = { past: Doc[]; future: Doc[] };
const EMPTY_HISTORY: History = { past: [], future: [] };

function fullCrop(doc: Doc): Crop {
  const g = geomSize(doc);
  return { x: 0, y: 0, w: g.w, h: g.h };
}

/**
 * Objects are the single source of truth for everything placed on the photo.
 * `doc.texts` is a derived view that the text controls read, so the two can
 * never drift apart: every write goes through here.
 */
function withObjects(d: Doc, objects: EditorObject[]): Doc {
  return {
    ...d,
    objects,
    texts: objects.filter((o): o is TextItem => o.kind === "text"),
  };
}

export default function PhotoEditor() {
  const [items, setItemsState] = useState<Item[]>([]);
  const [activeId, setActiveIdState] = useState<string | null>(null);
  const itemsRef = useRef<Item[]>([]);
  const activeIdRef = useRef<string | null>(null);

  const [histories, setHistories] = useState<Record<string, History>>({});
  const lastLabel = useRef({ label: "", at: 0 });

  const [tool, setTool] = useState<Tool>("pan");
  /** The tool /photo asked for, held until the first photo is open. */
  const pendingToolRef = useRef<Tool | null>(null);
  /** A panel or dialog the picker asked for, held until a photo is open. */
  const pendingLinkRef = useRef<string | null>(null);
  const [cropDraft, setCropDraft] = useState<Crop | null>(null);
  const [aspect, setAspect] = useState<number | null>(null);
  const [comparing, setComparing] = useState(false);
  const [zoomPct, setZoomPct] = useState(1);
  const [exporting, setExporting] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [restoring, setRestoring] = useState(true);
  const [histogram, setHistogram] = useState<Hist | null>(null);
  const [activePreset, setActivePreset] = useState<string | null>(null);

  const { toasts, push, dismiss } = useToasts();

  const [brush, setBrush] = useState<BrushSettings>({
    mode: "paint",
    shape: "free",
    color: "#c8b89a",
    size: 40,
    softness: 0.25,
    opacity: 1,
    autoPick: true,
  });
  const [shapeDefaults, setShapeDefaults] = useState<ShapeDefaults>({
    shape: "rect",
    stroke: "#ff3b6b",
    fill: null,
    width: 6,
    dashed: false,
    radius: 0,
  });
  const [swatches, setSwatches] = useState<string[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const canvasRef = useRef<CanvasHandle>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const setItems = useCallback((next: Item[] | ((cur: Item[]) => Item[])) => {
    setItemsState((cur) => {
      const value = typeof next === "function" ? next(cur) : next;
      itemsRef.current = value;
      return value;
    });
  }, []);

  const setActiveId = useCallback((id: string | null) => {
    activeIdRef.current = id;
    setActiveIdState(id);
    // A selection belongs to the photo it was made on.
    lastLabel.current = { label: "", at: 0 };
  }, []);

  const activeItem = items.find((i) => i.id === activeId) ?? null;
  /** The live recipe of the active photo, for callbacks that run outside render. */
  const currentDoc = useCallback(
    () => itemsRef.current.find((i) => i.id === activeIdRef.current)?.doc ?? null,
    [],
  );
  const doc = activeItem?.doc ?? null;
  const history = (activeId && histories[activeId]) || EMPTY_HISTORY;

  /** Replaces the active photo's recipe. */
  const setDoc = useCallback(
    (next: Doc) => {
      const id = activeIdRef.current;
      if (!id) return;
      setItems((cur) => cur.map((i) => (i.id === id ? { ...i, doc: next } : i)));
    },
    [setItems],
  );

  const applyDoc = useCallback(
    (fn: (d: Doc) => Doc, label?: string) => {
      const id = activeIdRef.current;
      const prev = itemsRef.current.find((i) => i.id === id)?.doc;
      if (!id || !prev) return;
      const next = fn(prev);
      if (label) {
        const now = Date.now();
        const coalesce = label === lastLabel.current.label && now - lastLabel.current.at < 700;
        lastLabel.current = { label, at: now };
        if (!coalesce) {
          setHistories((h) => {
            const cur = h[id] ?? EMPTY_HISTORY;
            return { ...h, [id]: { past: [...cur.past.slice(-39), prev], future: [] } };
          });
        } else {
          setHistories((h) => {
            const cur = h[id] ?? EMPTY_HISTORY;
            return cur.future.length ? { ...h, [id]: { ...cur, future: [] } } : h;
          });
        }
      }
      setDoc(next);
    },
    [setDoc],
  );

  const undo = useCallback(() => {
    const id = activeIdRef.current;
    if (!id) return;
    setHistories((h) => {
      const cur = h[id] ?? EMPTY_HISTORY;
      const now = itemsRef.current.find((i) => i.id === id)?.doc;
      if (!cur.past.length || !now) return h;
      const prev = cur.past[cur.past.length - 1];
      setDoc(prev);
      lastLabel.current = { label: "", at: 0 };
      return {
        ...h,
        [id]: { past: cur.past.slice(0, -1), future: [now, ...cur.future].slice(0, 40) },
      };
    });
  }, [setDoc]);

  const redo = useCallback(() => {
    const id = activeIdRef.current;
    if (!id) return;
    setHistories((h) => {
      const cur = h[id] ?? EMPTY_HISTORY;
      const now = itemsRef.current.find((i) => i.id === id)?.doc;
      if (!cur.future.length || !now) return h;
      setDoc(cur.future[0]);
      lastLabel.current = { label: "", at: 0 };
      return { ...h, [id]: { past: [...cur.past, now], future: cur.future.slice(1) } };
    });
  }, [setDoc]);

  /* ---------- crop draft ----------
     The draft belongs to one photo and one visit to the crop tool, so rather
     than resetting it from an effect, it is cleared wherever the tool or the
     photo changes and defaults to that photo's current crop until dragged. */
  const selectTool = useCallback((t: Tool) => {
    setCropDraft(null);
    setTool(t);
  }, []);

  /**
   * /photo links in with ?tool=…, so someone who clicked "Blur & redact"
   * arrives with the brush already in hand instead of on a bare canvas.
   *
   * The request is held rather than acted on at once. Most people arrive here
   * with nothing open: the panels are not in the DOM yet and there is nothing
   * to export, so running it on mount would silently do nothing. It is played
   * back when a photo is actually there — on restore, or on the first open.
   */
  const applyPendingLink = useCallback(() => {
    if (!pendingLinkRef.current) return;
    // Two frames. The panels are rendered by the same update that opened the
    // photo, and itemsRef is written inside that update's reducer, so neither
    // is ready until React has committed and painted.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const want = pendingLinkRef.current;
        if (!want || !itemsRef.current.length) return;
        pendingLinkRef.current = null;

        if (want === "export") {
          setExporting(true);
          return;
        }
        const panel = want === "rotate" ? "transform" : want === "filters" ? "adjust" : want;
        document
          .getElementById(`panel-${panel}`)
          ?.scrollIntoView({ block: "start", behavior: "smooth" });
      }),
    );
  }, []);

  /* ---------- opening photos ---------- */
  /**
   * Opens any number of files in one go. Whatever can be decoded is added and
   * the rest is named in one message, so a single unreadable file in a drop of
   * twenty does not cost you the other nineteen.
   */
  const openFiles = useCallback(
    async (files: File[]) => {
      setError(null);
      const images = files.filter((f) => f.type.startsWith("image/"));
      const rejected = files.length - images.length;
      if (!images.length) {
        const msg = "No images there. Choose a JPEG, PNG, WebP, GIF or AVIF.";
        setError(msg);
        push(msg, "bad");
        return;
      }

      const added: Item[] = [];
      const failed: string[] = [];
      for (const file of images) {
        try {
          const bmp = await createImageBitmap(file);
          const name = file.name.replace(/\.[^.]+$/, "") || "photo";
          const id = uid();
          added.push({ id, name, doc: newDoc(name, bmp.width, bmp.height), source: bmp, blob: file });
        } catch {
          failed.push(file.name);
        }
      }
      if (!added.length) {
        const msg = "Those images could not be opened. They may be damaged or in a format this browser cannot read.";
        setError(msg);
        push(msg, "bad");
        return;
      }

      for (const item of added) void saveImageBlob(item.id, item.blob);

      const first = added[0];
      setItems((cur) => [...cur, ...added]);
      setActiveId(first.id);
      selectTool(pendingToolRef.current ?? "pan");
      pendingToolRef.current = null;
      applyPendingLink();
      setSelectedId(null);
      setActivePreset(null);
      setBrush((b) => ({
        ...b,
        size: clamp(Math.round(Math.max(first.source.width, first.source.height) / 26), 10, 600),
      }));

      const skipped = failed.length + rejected;
      push(
        added.length === 1
          ? `${first.name} · ${first.source.width} × ${first.source.height}`
          : `${added.length} photos open${skipped ? `, ${skipped} skipped` : ""}`,
        skipped ? "bad" : "ok",
      );
      void requestPersistence();
    },
    [push, setItems, setActiveId, selectTool, applyPendingLink],
  );

  /** Moves the tools onto another open photo. */
  const onActivate = useCallback(
    (id: string) => {
      if (id === activeIdRef.current) return;
      setActiveId(id);
      setSelectedId(null);
      setActivePreset(null);
      setCropDraft(null);
      setHistogram(null);
    },
    [setActiveId],
  );

  /* ---------- restore the last session ---------- */
  useEffect(() => {
    let cancelled = false;
    loadSession()
      .then(async (saved) => {
        if (cancelled || !saved) return;
        const restored: Item[] = [];
        for (const image of saved.images) {
          try {
            const bmp = await createImageBitmap(image.blob);
            restored.push({
              id: image.id,
              name: image.name,
              doc: image.doc,
              source: bmp,
              blob: image.blob,
            });
          } catch {
            // Skip a photo this browser can no longer decode; keep the rest.
          }
        }
        if (cancelled || !restored.length) return;
        setItems(restored);
        setActiveId(
          restored.some((i) => i.id === saved.activeId) ? saved.activeId : restored[0].id,
        );
        setSavedAt(saved.savedAt);
      })
      .finally(() => !cancelled && setRestoring(false));
    return () => {
      cancelled = true;
    };
  }, [setItems, setActiveId]);

  /* ---------- opened from the tool picker ---------- */

  useEffect(() => {
    if (restoring) return;
    const want = new URLSearchParams(window.location.search).get("tool");
    if (!want) return;
    const id = requestAnimationFrame(() => {
      if (want === "crop" || want === "brush" || want === "shape" || want === "text") {
        pendingToolRef.current = want;
        selectTool(want);
        return;
      }
      pendingLinkRef.current = want;
      applyPendingLink();
    });
    return () => cancelAnimationFrame(id);
  }, [restoring, selectTool, applyPendingLink]);

  /* ---------- autosave ---------- */
  useEffect(() => {
    if (!items.length || !activeId) return;
    const t = setTimeout(() => {
      void saveSession(
        items.map((i) => ({ id: i.id, name: i.name, doc: i.doc })),
        activeId,
      ).then((at) => at && setSavedAt(at));
    }, 700);
    return () => clearTimeout(t);
  }, [items, activeId]);

  /* ---------- closing one photo ---------- */
  const closeImage = useCallback(
    (id: string) => {
      const cur = itemsRef.current;
      const i = cur.findIndex((x) => x.id === id);
      if (i < 0) return;
      const rest = cur.filter((x) => x.id !== id);
      cur[i].source.close?.();
      setItems(rest);
      setHistories((h) => {
        if (!(id in h)) return h;
        const keep = { ...h };
        delete keep[id];
        return keep;
      });
      void forgetImage(id);
      if (activeIdRef.current === id) {
        setActiveId(rest.length ? rest[Math.min(i, rest.length - 1)].id : null);
        setSelectedId(null);
      }
      if (!rest.length) void clearSession();
    },
    [setItems, setActiveId],
  );

  /* ---------- paste and drop ---------- */
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = Array.from(e.clipboardData?.files ?? []);
      if (files.length) void openFiles(files);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [openFiles]);

  /* ---------- keyboard ---------- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && e.key === "0") {
        e.preventDefault();
        canvasRef.current?.fit();
        return;
      }
      if (!currentDoc()) return;
      switch (e.key.toLowerCase()) {
        case "v": setTool("pan"); break;
        case "c": selectTool("crop"); break;
        case "b": selectTool("brush"); break;
        case "s": selectTool("shape"); break;
        case "t": selectTool("text"); break;
        case "e": setBrush((b) => ({ ...b, mode: b.mode === "erase" ? "paint" : "erase" })); break;
        case "?": setShortcuts(true); break;
        case "escape":
          if (selectedId) setSelectedId(null);
          else selectTool("pan");
          break;
        case "backspace":
        case "delete":
          if (selectedId) {
            const id = selectedId;
            applyDoc((d) => withObjects(d, d.objects.filter((o) => o.id !== id)), `obj-del-${id}`);
            setSelectedId(null);
          }
          break;
        case "[": setBrush((b) => ({ ...b, size: Math.max(2, Math.round(b.size * 0.8)) })); break;
        case "]": setBrush((b) => ({ ...b, size: Math.min(2000, Math.round(b.size * 1.25)) })); break;
        case "+": case "=": canvasRef.current?.zoomBy(1.2); break;
        case "-": canvasRef.current?.zoomBy(1 / 1.2); break;
        default: break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo, selectedId, applyDoc, currentDoc, selectTool]);

  /* ---------- canvas callbacks ---------- */
  const onZoomChange = useCallback((z: number) => setZoomPct(z), []);

  const onSampleColor = useCallback((hex: string) => {
    setBrush((b) => ({ ...b, color: hex }));
    setSwatches((s) => [hex, ...s.filter((c) => c !== hex)].slice(0, 8));
  }, []);

  /**
   * The histogram reads the finished preview, so it reports what is actually
   * on screen rather than what the numbers imply. Sampling on an idle frame
   * keeps it off the slider-drag path.
   */
  const histTimer = useRef(0);
  const onPreview = useCallback((canvas: HTMLCanvasElement) => {
    window.clearTimeout(histTimer.current);
    const w = canvas.width;
    const h = canvas.height;
    if (w < 1 || h < 1) return;
    // The composite is recycled after the next frame, so copy what we need now.
    const snap = document.createElement("canvas");
    snap.width = Math.max(1, Math.round(w * Math.min(1, 320 / Math.max(w, h))));
    snap.height = Math.max(1, Math.round(h * Math.min(1, 320 / Math.max(w, h))));
    const sctx = snap.getContext("2d");
    if (!sctx) return;
    sctx.drawImage(canvas, 0, 0, snap.width, snap.height);
    histTimer.current = window.setTimeout(() => setHistogram(histogramOf(snap)), 90);
  }, []);

  const onStrokeBegin = useCallback(
    (s: Stroke) => {
      applyDoc((d) => ({ ...d, strokes: [...d.strokes, s] }), `stroke-${s.id}`);
    },
    [applyDoc],
  );

  const onStrokeExtend = useCallback(
    (pts: Point[]) => {
      applyDoc((d) => {
        if (!d.strokes.length) return d;
        const strokes = d.strokes.slice();
        const last = strokes[strokes.length - 1];
        strokes[strokes.length - 1] = { ...last, points: [...last.points, ...pts] };
        return { ...d, strokes };
      });
    },
    [applyDoc],
  );

  /** Replaces the live stroke's points outright — how a line or a box is dragged. */
  const onStrokeSet = useCallback(
    (pts: Point[], color?: string) => {
      applyDoc((d) => {
        if (!d.strokes.length) return d;
        const strokes = d.strokes.slice();
        const last = strokes[strokes.length - 1];
        strokes[strokes.length - 1] = {
          ...last,
          points: pts,
          color: color ?? last.color,
        };
        return { ...d, strokes };
      });
    },
    [applyDoc],
  );

  const onStrokeEnd = useCallback(() => {
    lastLabel.current = { label: "", at: 0 };
  }, []);

  const onObjectAdd = useCallback(
    (o: EditorObject) => {
      applyDoc((d) => withObjects(d, [...d.objects, o]), `obj-add-${o.id}`);
    },
    [applyDoc],
  );

  const onTextAdd = useCallback(
    (x: number, y: number) => {
      const d = currentDoc();
      if (!d) return;
      const g = geomSize(d);
      const id = uid();
      const item = makeText({
        id,
        x,
        y,
        size: Math.max(16, Math.round(g.h / 14)),
      });
      applyDoc((prev) => withObjects(prev, [...prev.objects, item]), `text-add-${id}`);
      setSelectedId(id);
      selectTool("text");
    },
    [applyDoc, currentDoc, selectTool],
  );

  const onObjectPatch = useCallback(
    (id: string, patch: Partial<EditorObject> & Partial<{ x: number; y: number }>, label: string) => {
      applyDoc(
        (d) =>
          withObjects(
            d,
            d.objects.map((o) => (o.id === id ? ({ ...o, ...patch } as EditorObject) : o)),
          ),
        label,
      );
    },
    [applyDoc],
  );

  const patchText = useCallback(
    (id: string, patch: Partial<TextItem>, label: string) => onObjectPatch(id, patch, label),
    [onObjectPatch],
  );

  const patchShape = useCallback(
    (id: string, patch: Partial<ShapeItem>, label: string) => onObjectPatch(id, patch, label),
    [onObjectPatch],
  );

  const deleteObject = useCallback(
    (id: string) => {
      applyDoc((d) => withObjects(d, d.objects.filter((o) => o.id !== id)), `obj-del-${id}`);
      setSelectedId((cur) => (cur === id ? null : cur));
    },
    [applyDoc],
  );

  const toggleObject = useCallback(
    (id: string) => {
      applyDoc(
        (d) =>
          withObjects(
            d,
            d.objects.map((o) => (o.id === id ? ({ ...o, hidden: !o.hidden } as EditorObject) : o)),
          ),
        `obj-hide-${id}-${Date.now()}`,
      );
    },
    [applyDoc],
  );

  /** Moves an object up or down the stack; the list shows topmost first. */
  const moveObject = useCallback(
    (id: string, dir: -1 | 1) => {
      applyDoc((d) => {
        const i = d.objects.findIndex((o) => o.id === id);
        const j = i + dir;
        if (i < 0 || j < 0 || j >= d.objects.length) return d;
        const objects = d.objects.slice();
        [objects[i], objects[j]] = [objects[j], objects[i]];
        return withObjects(d, objects);
      }, `obj-move-${id}-${Date.now()}`);
    },
    [applyDoc],
  );

  /* ---------- transforms ---------- */
  const rotate = useCallback(
    (dir: 1 | -1) =>
      applyDoc(
        (d) => ({
          ...d,
          geometry: { ...d.geometry, rotate90: (((d.geometry.rotate90 + dir + 4) % 4) as 0 | 1 | 2 | 3) },
          crop: null,
        }),
        `rotate-${Date.now()}`,
      ),
    [applyDoc],
  );

  const flip = useCallback(
    (axis: "h" | "v") =>
      applyDoc((d) => {
        const g = geomSize(d);
        const crop = d.crop
          ? axis === "h"
            ? { ...d.crop, x: g.w - d.crop.x - d.crop.w }
            : { ...d.crop, y: g.h - d.crop.y - d.crop.h }
          : null;
        return {
          ...d,
          geometry: {
            ...d.geometry,
            flipH: axis === "h" ? !d.geometry.flipH : d.geometry.flipH,
            flipV: axis === "v" ? !d.geometry.flipV : d.geometry.flipV,
          },
          crop,
        };
      }, `flip-${axis}-${Date.now()}`),
    [applyDoc],
  );

  const geom = doc ? geomSize(doc) : { w: 0, h: 0 };
  const outSize = doc ? doc.crop ?? { w: geom.w, h: geom.h } : { w: 0, h: 0 };
  const dirty = useMemo(() => {
    if (!doc) return false;
    return (
      doc.strokes.length > 0 ||
      doc.objects.length > 0 ||
      doc.crop !== null ||
      doc.resize !== null ||
      doc.geometry.rotate90 !== 0 ||
      doc.geometry.flipH ||
      doc.geometry.flipV ||
      doc.geometry.straighten !== 0 ||
      Object.values(doc.adjust).some((v) => v !== 0)
    );
  }, [doc]);

  const hasImage = Boolean(activeItem);
  const cropDraftView =
    tool === "crop" && doc ? (cropDraft ?? doc.crop ?? fullCrop(doc)) : null;
  const selected = doc?.objects.find((o) => o.id === selectedId) ?? null;
  const selectedText = selected && selected.kind === "text" ? selected : null;
  const selectedShape = selected && selected.kind === "shape" ? selected : null;

  return (
    <div
      className="epv-shell flex h-dvh flex-col overflow-hidden bg-shell"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const files = Array.from(e.dataTransfer.files);
        if (files.length) void openFiles(files);
      }}
    >
      {/* top bar */}
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-shell-line bg-shell-2 px-3">
        <Link href="/" aria-label="EPV home" className="mr-1 shrink-0">
          <Wordmark domain={false} />
        </Link>
        <h1 className="sr-only">Free photo editor</h1>
        <span className="hidden max-w-[16ch] truncate text-[0.8125rem] text-shell-text sm:inline">
          {doc ? doc.name : "No image yet"}
        </span>

        <div className="mx-auto flex items-center gap-1">
          <BarButton onClick={undo} disabled={!history.past.length || !hasImage} title="Undo (Cmd+Z)">
            <Icon.Undo />
          </BarButton>
          <BarButton onClick={redo} disabled={!history.future.length || !hasImage} title="Redo (Shift+Cmd+Z)">
            <Icon.Redo />
          </BarButton>
          <button
            type="button"
            title="Hold to see the original"
            onPointerDown={() => setComparing(true)}
            onPointerUp={() => setComparing(false)}
            onPointerLeave={() => setComparing(false)}
            disabled={!dirty || !hasImage}
            className="inline-flex h-9 items-center gap-2 rounded-full px-3.5 text-[0.8125rem] font-medium text-shell-text transition-colors hover:bg-shell-3 hover:text-shell-ink disabled:opacity-35"
          >
            <Icon.Eye />
            <span className="hidden sm:inline">Original</span>
          </button>
        </div>

        <div className="flex items-center gap-1">
          <BarButton onClick={() => setShortcuts(true)} title="Keyboard shortcuts (?)">
            <Icon.Keyboard />
          </BarButton>
          <BarButton onClick={() => canvasRef.current?.zoomBy(1 / 1.25)} title="Zoom out" disabled={!hasImage}>
            −
          </BarButton>
          <button
            type="button"
            onClick={() => canvasRef.current?.fit()}
            title="Fit to screen (Cmd+0)"
            disabled={!hasImage}
            className="h-9 rounded-full px-2 font-mono text-[0.75rem] tabular-nums text-shell-text hover:bg-shell-3 hover:text-shell-ink disabled:opacity-35"
          >
            {hasImage ? `${Math.round(zoomPct * 100)}%` : "—"}
          </button>
          <BarButton onClick={() => canvasRef.current?.zoomBy(1.25)} title="Zoom in" disabled={!hasImage}>
            +
          </BarButton>
          <BarButton onClick={() => setExporting(true)} primary title="Save the photo" disabled={!hasImage}>
            <Icon.Download />
            <span className="hidden sm:inline">Save</span>
          </BarButton>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* tool rail */}
        <nav
          aria-label="Tools"
          className="order-2 flex shrink-0 items-center gap-1 border-t border-shell-line bg-shell-2 px-2 py-1.5 lg:order-1 lg:flex-col lg:border-r lg:border-t-0 lg:px-1.5 lg:py-2"
        >
          <ToolButton active={tool === "pan"} label="Move" shortcut="V" disabled={!hasImage} onClick={() => selectTool("pan")}>
            <Icon.Pan />
          </ToolButton>
          <ToolButton active={tool === "crop"} label="Crop" shortcut="C" disabled={!hasImage} onClick={() => selectTool("crop")}>
            <Icon.Crop />
          </ToolButton>
          <ToolButton active={tool === "brush"} label="Retouch brush" shortcut="B" disabled={!hasImage} onClick={() => selectTool("brush")}>
            <Icon.Brush />
          </ToolButton>
          <ToolButton active={tool === "shape"} label="Shapes" shortcut="S" disabled={!hasImage} onClick={() => selectTool("shape")}>
            <Icon.Shapes />
          </ToolButton>
          <ToolButton active={tool === "text"} label="Text" shortcut="T" disabled={!hasImage} onClick={() => selectTool("text")}>
            <Icon.Text />
          </ToolButton>
        </nav>

        {/* canvas */}
        <div className="order-1 min-h-0 flex-1 lg:order-2">
          {!hasImage || !doc || !activeItem ? (
            <div className="epv-checker flex h-full w-full items-center justify-center overflow-y-auto bg-shell p-6">
              <div
                className={`w-full max-w-[32rem] rounded-[18px] border-2 border-dashed p-8 text-center backdrop-blur transition-colors sm:p-12 ${
                  dragOver
                    ? "border-green-bright bg-green/15"
                    : "border-shell-line bg-shell-2/80"
                }`}
              >
                <h2 className="font-display text-[1.75rem] font-bold leading-tight tracking-[-0.02em] text-shell-ink">
                  Open your photos
                </h2>
                <p className="mx-auto mt-3 max-w-[38ch] text-[0.9375rem] leading-relaxed text-shell-text">
                  Drag photos anywhere on this page, paste with
                  Ctrl&nbsp;+&nbsp;V, or choose files. Open as many as you like and
                  edit them side by side. They open straight from your device and
                  are never uploaded.
                </p>
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  className="mt-7 inline-flex items-center justify-center rounded-full bg-green px-7 py-3 text-[0.9375rem] font-semibold text-green-ink shadow-[0_8px_30px_-8px_var(--color-green-glow)] transition-transform hover:scale-[1.03] active:scale-100"
                >
                  Choose photos
                </button>
                <p className="mt-4 font-mono text-[0.75rem] text-shell-text/70">
                  JPEG · PNG · WebP · GIF · AVIF
                </p>
                {restoring && (
                  <p className="mt-5 text-[0.8125rem] text-shell-text">
                    Checking this device for saved work…
                  </p>
                )}
                {error && (
                  <p role="alert" className="mt-5 text-[0.8125rem] text-red-300">
                    {error}
                  </p>
                )}
              </div>
            </div>
          ) : (
            <EditorCanvas
              ref={canvasRef}
              items={items}
              activeId={activeItem.id}
              onActivate={onActivate}
              tool={tool}
              comparing={comparing}
              brush={brush}
              shapeDefaults={shapeDefaults}
              cropDraft={cropDraftView}
              aspect={aspect}
              selectedId={selectedId}
              onZoomChange={onZoomChange}
              onCropDraft={setCropDraft}
              onSampleColor={onSampleColor}
              onStrokeBegin={onStrokeBegin}
              onStrokeExtend={onStrokeExtend}
              onStrokeSet={onStrokeSet}
              onStrokeEnd={onStrokeEnd}
              onObjectAdd={onObjectAdd}
              onTextAdd={onTextAdd}
              onObjectPatch={onObjectPatch}
              onObjectSelect={setSelectedId}
              onPreview={onPreview}
            />
          )}
        </div>

        {/* panel */}
        <aside className="epv-scroll order-3 h-[45vh] shrink-0 overflow-y-auto border-t border-shell-line bg-shell-2 lg:h-auto lg:w-[332px] lg:border-l lg:border-t-0">
          {!hasImage || !doc ? (
            <>
              <Group title="Start here">
                <ol className="space-y-3 text-[0.8125rem] leading-relaxed text-shell-text">
                  <li>
                    <span className="font-semibold text-shell-ink">Add your photos.</span> Drop them
                    on the page, paste them, or use Choose photos. Open several and they
                    sit side by side on one board.
                  </li>
                  <li>
                    <span className="font-semibold text-shell-ink">Edit them.</span> Click a photo
                    to work on it: crop to any shape, hide anything with the colour-matched
                    brush, add text and shapes, and tune the colour. Each photo keeps its own
                    edits and its own undo.
                  </li>
                  <li>
                    <span className="font-semibold text-shell-ink">Save them.</span> One photo or
                    all of them at once, full resolution, PNG, JPEG or WebP, with no watermark.
                  </li>
                </ol>
              </Group>
              <Group title="Good to know">
                <ul className="space-y-2.5 text-[0.8125rem] leading-relaxed text-shell-text">
                  <li>Your photo never leaves this device — there is no upload and no server.</li>
                  <li>Work is saved here automatically, so a reload does not lose it.</li>
                  <li>No account, no sign-up, no watermark, free forever.</li>
                </ul>
              </Group>
            </>
          ) : (
            <>
              {items.length > 0 && (
                <ImagesPanel
                  items={items.map((i) => ({
                    id: i.id,
                    name: i.name,
                    source: i.source,
                    width: i.doc.width,
                    height: i.doc.height,
                    edited:
                      i.doc.strokes.length > 0 ||
                      i.doc.objects.length > 0 ||
                      i.doc.crop !== null ||
                      Object.values(i.doc.adjust).some((v) => v !== 0),
                  }))}
                  activeId={activeId}
                  onSelect={onActivate}
                  onClose={closeImage}
                  onAdd={() => fileRef.current?.click()}
                  onFitAll={() => canvasRef.current?.fit()}
                />
              )}

              {tool === "crop" && cropDraftView && (
                <CropPanel
                  crop={cropDraftView}
                  geom={geom}
                  aspect={aspect}
                  onAspect={setAspect}
                  onCrop={setCropDraft}
                  onApply={() => {
                    applyDoc((d) => ({ ...d, crop: cropDraftView }), `crop-${Date.now()}`);
                    selectTool("pan");
                    push("Crop applied");
                  }}
                  onReset={() => {
                    setAspect(null);
                    setCropDraft(fullCrop(doc));
                    applyDoc((d) => ({ ...d, crop: null }), `crop-reset-${Date.now()}`);
                  }}
                />
              )}

              {tool === "brush" && (
                <RetouchPanel
                  brush={brush}
                  setBrush={setBrush}
                  swatches={swatches}
                  maxSize={Math.max(40, Math.round(doc.width / 3))}
                  strokeCount={doc.strokes.length}
                  onUndo={undo}
                  onClear={() =>
                    applyDoc((d) => ({ ...d, strokes: [] }), `clear-strokes-${Date.now()}`)
                  }
                />
              )}

              {tool === "shape" && (
                <ShapePanel
                  defaults={shapeDefaults}
                  setDefaults={setShapeDefaults}
                  selected={selectedShape}
                  patch={patchShape}
                  maxWidth={Math.max(12, Math.round(geom.h / 12))}
                />
              )}

              {tool === "text" && (
                <TextPanel
                  selected={selectedText}
                  patch={patchText}
                  onDelete={() => selectedText && deleteObject(selectedText.id)}
                  maxSize={Math.max(40, Math.round(geom.h / 2))}
                />
              )}

              <ObjectsPanel
                objects={doc.objects}
                selectedId={selectedId}
                onSelect={setSelectedId}
                onMove={moveObject}
                onToggle={toggleObject}
                onDelete={deleteObject}
              />

              <div id="panel-adjust">
              <AdjustPanel
                adjust={doc.adjust}
                histogram={histogram}
                activePreset={activePreset}
                onChange={(key: keyof Adjustments, v: number) => {
                  setActivePreset(null);
                  applyDoc(
                    (d) => ({ ...d, adjust: { ...d.adjust, [key]: v } }),
                    `adjust-${key}`,
                  );
                }}
                onPreset={(p: Preset) => {
                  setActivePreset(p.name);
                  applyDoc((d) => ({ ...d, adjust: applyPreset(p) }), `preset-${p.name}`);
                }}
                onReset={() => {
                  setActivePreset(null);
                  applyDoc(
                    (d) => ({ ...d, adjust: applyPreset({ name: "None", adjust: {} }) }),
                    `adjust-reset-${Date.now()}`,
                  );
                }}
              />
              </div>

              <div id="panel-transform">
              <TransformPanel
                doc={doc}
                onRotate={rotate}
                onFlip={flip}
                onStraighten={(deg) =>
                  applyDoc(
                    (d) => ({ ...d, geometry: { ...d.geometry, straighten: deg } }),
                    "straighten",
                  )
                }
              />
              </div>

              <div id="panel-resize">
              <OutputPanel
                natural={outSize}
                resize={doc.resize}
                onResize={(r) => applyDoc((d) => ({ ...d, resize: r }), `resize-${Date.now()}`)}
              />
              </div>

              <Group title="This photo" collapsible defaultOpen={false}>
                <dl className="space-y-1 font-mono text-[0.75rem] text-shell-text">
                  <div className="flex justify-between gap-3">
                    <dt>Original</dt>
                    <dd>{doc.width} × {doc.height}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt>Output</dt>
                    <dd>{Math.round(outSize.w)} × {Math.round(outSize.h)}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt>Preview</dt>
                    <dd>{Math.round(previewScale(doc) * 100)}%</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt>Saved</dt>
                    <dd>{savedAt ? "on this device" : "not yet"}</dd>
                  </div>
                </dl>
                <div className="mt-4 flex flex-wrap gap-2">
                  <BarButton onClick={() => fileRef.current?.click()}>Add more photos</BarButton>
                  <BarButton
                    onClick={() => {
                      applyDoc((d) => newDoc(d.name, d.width, d.height), `reset-${Date.now()}`);
                      setActivePreset(null);
                      setSelectedId(null);
                      push("Every edit reset");
                    }}
                    disabled={!dirty || !hasImage}
                  >
                    Reset all edits
                  </BarButton>
                  <BarButton onClick={() => activeId && closeImage(activeId)}>
                    Close this photo
                  </BarButton>
                </div>
                {error && (
                  <p role="alert" className="mt-3 text-[0.8125rem] text-red-300">{error}</p>
                )}
              </Group>
            </>
          )}
        </aside>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        className="sr-only"
        multiple
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length) void openFiles(files);
          e.target.value = "";
        }}
      />

      {exporting && activeItem && (
        <ExportDialog
          items={items}
          activeId={activeItem.id}
          onClose={() => setExporting(false)}
          onDone={(n: number) => push(n === 1 ? "Photo saved" : `${n} photos saved`)}
        />
      )}
      {shortcuts && <ShortcutsDialog onClose={() => setShortcuts(false)} />}
      <Toasts toasts={toasts} onDismiss={dismiss} />
    </div>
  );
}
