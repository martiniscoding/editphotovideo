"use client";

import { useEffect, useRef, useState } from "react";
import { PRESETS, SLIDER_GROUPS, type Preset } from "../../editor/presets";
import { objectLabel } from "../../editor/objects";
import type { Histogram as Hist } from "../../editor/render";
import type {
  Adjustments,
  BrushMode,
  Crop,
  Doc,
  EditorObject,
  ShapeItem,
  ShapeKind,
  StrokeShape,
  TextItem,
} from "../../editor/types";
import Histogram from "./Histogram";
import type { BrushSettings, ShapeDefaults } from "./EditorCanvas";
import {
  BarButton,
  Chip,
  ColorField,
  Group,
  Hint,
  Icon,
  LogSlider,
  NumberField,
  Row,
  Slider,
  Toggle,
} from "./ui";

export const ASPECTS: Array<{ label: string; r: number | null }> = [
  { label: "Free", r: null },
  { label: "Original", r: 0 },
  { label: "1:1", r: 1 },
  { label: "4:5", r: 4 / 5 },
  { label: "5:4", r: 5 / 4 },
  { label: "3:2", r: 3 / 2 },
  { label: "2:3", r: 2 / 3 },
  { label: "16:9", r: 16 / 9 },
  { label: "9:16", r: 9 / 16 },
];

export const FONTS = [
  { label: "Display", family: "var(--font-bricolage), system-ui, sans-serif" },
  { label: "Sans", family: "Arial, Helvetica, sans-serif" },
  { label: "Serif", family: "Georgia, 'Times New Roman', serif" },
  { label: "Mono", family: "ui-monospace, 'Courier New', monospace" },
  { label: "Heavy", family: "Impact, Haettenschweiler, sans-serif" },
];

/* ---------------------------------------------------------------------------
   Crop
--------------------------------------------------------------------------- */

export function CropPanel({
  crop,
  geom,
  aspect,
  onAspect,
  onCrop,
  onApply,
  onReset,
}: {
  crop: Crop;
  geom: { w: number; h: number };
  aspect: number | null;
  onAspect: (r: number | null) => void;
  onCrop: (c: Crop) => void;
  onApply: () => void;
  onReset: () => void;
}) {
  return (
    <Group title="Crop">
      <Hint>
        Drag any corner or edge — width and height move independently. Pick a
        ratio only if you want one locked.
      </Hint>
      <div className="grid grid-cols-3 gap-1.5">
        {ASPECTS.map((a) => {
          const r = a.r === 0 ? geom.w / geom.h : a.r;
          const active =
            a.r === null ? aspect === null : aspect !== null && Math.abs(aspect - (r ?? -1)) < 1e-6;
          return (
            <Chip
              key={a.label}
              active={active}
              onClick={() => {
                onAspect(r);
                if (r) {
                  const cx = crop.x + crop.w / 2;
                  const cy = crop.y + crop.h / 2;
                  let w = crop.w;
                  let h = w / r;
                  if (h > geom.h) {
                    h = geom.h;
                    w = h * r;
                  }
                  if (w > geom.w) {
                    w = geom.w;
                    h = w / r;
                  }
                  onCrop({
                    x: Math.min(Math.max(cx - w / 2, 0), geom.w - w),
                    y: Math.min(Math.max(cy - h / 2, 0), geom.h - h),
                    w,
                    h,
                  });
                }
              }}
            >
              {a.label}
            </Chip>
          );
        })}
      </div>
      <p className="mt-3 font-mono text-[0.75rem] text-shell-text">
        {Math.round(crop.w)} × {Math.round(crop.h)} px
        <span className="ml-2 text-shell-text/60">
          {(crop.w / Math.max(1, crop.h)).toFixed(2)} : 1
        </span>
      </p>
      <div className="mt-3.5 flex flex-wrap gap-2">
        <BarButton primary onClick={onApply}>
          Apply crop
        </BarButton>
        <BarButton onClick={onReset}>Reset</BarButton>
      </div>
    </Group>
  );
}

/* ---------------------------------------------------------------------------
   Retouch
--------------------------------------------------------------------------- */

const MODES: Array<{ id: BrushMode; label: string; blurb: string }> = [
  {
    id: "paint",
    label: "Hide",
    blurb: "Paints with a colour taken from the photo, so it blends into the background.",
  },
  {
    id: "pixelate",
    label: "Pixelate",
    blurb: "Mosaics whatever you drag over — a face, a number plate, a name.",
  },
  { id: "blur", label: "Blur", blurb: "Softens the detail away while the colours stay put." },
  { id: "erase", label: "Erase", blurb: "Removes earlier retouching and brings the photo back." },
];

export function RetouchPanel({
  brush,
  setBrush,
  swatches,
  maxSize,
  strokeCount,
  onUndo,
  onClear,
}: {
  brush: BrushSettings;
  setBrush: (fn: (b: BrushSettings) => BrushSettings) => void;
  swatches: string[];
  maxSize: number;
  strokeCount: number;
  onUndo: () => void;
  onClear: () => void;
}) {
  const mode = MODES.find((m) => m.id === brush.mode) ?? MODES[0];
  return (
    <>
      <Group title="Retouch">
        <div className="grid grid-cols-4 gap-1.5">
          {MODES.map((m) => (
            <Chip key={m.id} active={brush.mode === m.id} onClick={() => setBrush((b) => ({ ...b, mode: m.id }))}>
              {m.label}
            </Chip>
          ))}
        </div>
        <p className="mt-2.5 text-[0.8125rem] leading-[1.5] text-shell-text/85">{mode.blurb}</p>

        <div className="mt-3.5 grid grid-cols-3 gap-1.5">
          <Chip active={brush.shape === "free"} onClick={() => setBrush((b) => ({ ...b, shape: "free" }))}>
            Freehand
          </Chip>
          <Chip
            active={brush.shape === "line"}
            title="Drag a straight line, then shift-click to carry on from where it ended"
            onClick={() => setBrush((b) => ({ ...b, shape: "line" }))}
          >
            Line
          </Chip>
          <Chip active={brush.shape === "rect"} onClick={() => setBrush((b) => ({ ...b, shape: "rect" }))}>
            Box
          </Chip>
        </div>
        {brush.shape === "line" && (
          <p className="mt-2.5 text-[0.8125rem] leading-[1.5] text-shell-text/85">
            Drag for one straight line, then shift-click to continue from where
            it ended — the tidy way to cover a line of text.
          </p>
        )}
        {brush.shape === "rect" && (
          <p className="mt-2.5 text-[0.8125rem] leading-[1.5] text-shell-text/85">
            Drag a box. In Hide mode it fills with the colour sampled from just
            outside its own edge.
          </p>
        )}
      </Group>

      {brush.mode === "paint" && (
        <Group title="Colour">
          <Row>
            <ColorField label="Brush" value={brush.color} onChange={(v) => v && setBrush((b) => ({ ...b, color: v }))} />
          </Row>
          <div className="mt-1">
            <Toggle
              label="Take the colour from where I start"
              checked={brush.autoPick}
              onChange={(v) => setBrush((b) => ({ ...b, autoPick: v }))}
            />
          </div>
          <p className="text-[0.8125rem] leading-[1.5] text-shell-text/85">
            Alt-click the photo at any time to take a colour by hand.
          </p>
          {swatches.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {swatches.map((c) => (
                <button
                  key={c}
                  type="button"
                  title={c}
                  onClick={() => setBrush((b) => ({ ...b, color: c }))}
                  style={{ background: c }}
                  className={`h-8 w-8 rounded-[6px] border transition-transform hover:scale-110 ${
                    c === brush.color ? "border-green-on-shell ring-2 ring-green-on-shell/40" : "border-shell-line"
                  }`}
                >
                  <span className="sr-only">Use {c}</span>
                </button>
              ))}
            </div>
          )}
        </Group>
      )}

      <Group title="Brush">
        <LogSlider
          label="Size"
          value={brush.size}
          min={2}
          max={maxSize}
          onChange={(v) => setBrush((b) => ({ ...b, size: v }))}
        />
        <Slider
          label={brush.mode === "pixelate" ? "Edge softness" : "Softness"}
          value={Math.round(brush.softness * 100)}
          min={0}
          max={100}
          suffix="%"
          onChange={(v) => setBrush((b) => ({ ...b, softness: v / 100 }))}
        />
        <Slider
          label="Strength"
          value={Math.round(brush.opacity * 100)}
          min={5}
          max={100}
          suffix="%"
          onChange={(v) => setBrush((b) => ({ ...b, opacity: v / 100 }))}
        />
        <div className="mt-2.5 flex flex-wrap gap-2">
          <BarButton onClick={onUndo} disabled={!strokeCount}>
            <Icon.Undo />
            Undo stroke
          </BarButton>
          <BarButton onClick={onClear} disabled={!strokeCount} danger>
            <Icon.Trash />
            Clear all
          </BarButton>
        </div>
        <p className="mt-2 font-mono text-[0.75rem] text-shell-text/60">
          {strokeCount} {strokeCount === 1 ? "stroke" : "strokes"}
        </p>
      </Group>
    </>
  );
}

/* ---------------------------------------------------------------------------
   Shapes
--------------------------------------------------------------------------- */

const SHAPE_KINDS: Array<{ id: ShapeKind; label: string }> = [
  { id: "rect", label: "Rectangle" },
  { id: "ellipse", label: "Ellipse" },
  { id: "line", label: "Line" },
  { id: "arrow", label: "Arrow" },
];

export function ShapePanel({
  defaults,
  setDefaults,
  selected,
  patch,
  maxWidth,
}: {
  defaults: ShapeDefaults;
  setDefaults: (fn: (d: ShapeDefaults) => ShapeDefaults) => void;
  selected: ShapeItem | null;
  patch: (id: string, p: Partial<ShapeItem>, label: string) => void;
  maxWidth: number;
}) {
  // Editing with something selected changes the selection; with nothing
  // selected the same controls set what the next shape will look like.
  const v: ShapeDefaults = selected
    ? {
        shape: selected.shape,
        stroke: selected.stroke,
        fill: selected.fill,
        width: selected.width,
        dashed: selected.dashed,
        radius: selected.radius,
      }
    : defaults;

  const set = (p: Partial<ShapeDefaults>, label: string) => {
    if (selected) patch(selected.id, p as Partial<ShapeItem>, `${label}-${selected.id}`);
    else setDefaults((d) => ({ ...d, ...p }));
  };

  return (
    <Group title={selected ? "Selected shape" : "Shapes"}>
      {!selected && <Hint>Pick a shape, then drag on the photo. Hold Shift to keep it square.</Hint>}
      <div className="grid grid-cols-2 gap-1.5">
        {SHAPE_KINDS.map((k) => (
          <Chip key={k.id} active={v.shape === k.id} onClick={() => set({ shape: k.id }, "shape-kind")}>
            {k.label}
          </Chip>
        ))}
      </div>
      <div className="mt-3 space-y-2">
        <ColorField label="Outline" value={v.stroke} allowNone onChange={(c) => set({ stroke: c }, "shape-stroke")} />
        {v.shape !== "line" && v.shape !== "arrow" && (
          <ColorField label="Fill" value={v.fill} allowNone onChange={(c) => set({ fill: c }, "shape-fill")} />
        )}
      </div>
      <LogSlider label="Thickness" value={v.width} min={1} max={maxWidth} onChange={(w) => set({ width: w }, "shape-width")} />
      {v.shape === "rect" && (
        <Slider
          label="Corner radius"
          value={v.radius}
          min={0}
          max={Math.max(10, maxWidth * 2)}
          suffix=" px"
          onChange={(r) => set({ radius: r }, "shape-radius")}
        />
      )}
      {selected && (
        <Slider
          label="Opacity"
          value={Math.round(selected.opacity * 100)}
          min={5}
          max={100}
          suffix="%"
          onChange={(o) => patch(selected.id, { opacity: o / 100 }, `shape-op-${selected.id}`)}
        />
      )}
      <Toggle label="Dashed" checked={v.dashed} onChange={(d) => set({ dashed: d }, "shape-dash")} />
    </Group>
  );
}

/* ---------------------------------------------------------------------------
   Text
--------------------------------------------------------------------------- */

export function TextPanel({
  selected,
  patch,
  onDelete,
  maxSize,
}: {
  selected: TextItem | null;
  patch: (id: string, p: Partial<TextItem>, label: string) => void;
  onDelete: () => void;
  maxSize: number;
}) {
  if (!selected) {
    return (
      <Group title="Text">
        <Hint>Click anywhere on the photo to place text. Click existing text to edit it.</Hint>
      </Group>
    );
  }
  const id = selected.id;
  return (
    <>
      <Group title="Text">
        <textarea
          value={selected.text}
          rows={2}
          aria-label="Text content"
          onChange={(e) => patch(id, { text: e.target.value }, `text-edit-${id}`)}
          className="w-full resize-y rounded-[8px] border border-shell-line bg-shell-3 px-2.5 py-2 text-[0.875rem] text-shell-ink outline-none focus:border-green-on-shell"
        />
        <div className="mt-2.5 grid grid-cols-3 gap-1.5">
          {FONTS.map((f) => (
            <Chip key={f.label} active={selected.family === f.family} onClick={() => patch(id, { family: f.family }, `text-font-${id}`)}>
              {f.label}
            </Chip>
          ))}
        </div>
        <div className="mt-2.5 grid grid-cols-4 gap-1.5">
          {(["left", "center", "right"] as const).map((a) => (
            <Chip key={a} active={selected.align === a} onClick={() => patch(id, { align: a }, `text-align-${id}`)}>
              {a[0].toUpperCase() + a.slice(1)}
            </Chip>
          ))}
          <Chip
            active={selected.weight >= 700}
            title="Bold"
            onClick={() => patch(id, { weight: selected.weight >= 700 ? 400 : 700 }, `text-weight-${id}`)}
          >
            <span className="font-black">B</span>
          </Chip>
        </div>
      </Group>

      <Group title="Text style">
        <div className="space-y-2">
          <ColorField label="Colour" value={selected.color} onChange={(c) => c && patch(id, { color: c }, `text-color-${id}`)} />
          <ColorField label="Outline" value={selected.outline} allowNone onChange={(c) => patch(id, { outline: c }, `text-outline-${id}`)} />
          <ColorField label="Behind" value={selected.background} allowNone onChange={(c) => patch(id, { background: c }, `text-bg-${id}`)} />
        </div>
        <Toggle label="Drop shadow" checked={selected.shadow} onChange={(s) => patch(id, { shadow: s }, `text-shadow-${id}`)} />
        <LogSlider label="Size" value={selected.size} min={8} max={maxSize} onChange={(s) => patch(id, { size: s }, `text-size-${id}`)} />
        {selected.outline && (
          <Slider label="Outline width" value={selected.outlineWidth} min={1} max={30} suffix=" px" onChange={(w) => patch(id, { outlineWidth: w }, `text-ow-${id}`)} />
        )}
        {selected.background && (
          <Slider label="Padding" value={selected.padding} min={0} max={120} suffix=" px" onChange={(p) => patch(id, { padding: p }, `text-pad-${id}`)} />
        )}
        <Slider label="Letter spacing" value={selected.letterSpacing} min={-10} max={40} suffix=" px" onChange={(l) => patch(id, { letterSpacing: l }, `text-ls-${id}`)} />
        <Slider label="Line height" value={selected.lineHeight} min={0.7} max={2.5} step={0.05} onChange={(l) => patch(id, { lineHeight: l }, `text-lh-${id}`)} />
        <Slider label="Rotation" value={selected.rotation} min={-180} max={180} suffix="°" onChange={(r) => patch(id, { rotation: r }, `text-rot-${id}`)} />
        <Slider label="Opacity" value={Math.round(selected.opacity * 100)} min={5} max={100} suffix="%" onChange={(o) => patch(id, { opacity: o / 100 }, `text-op-${id}`)} />
        <div className="mt-2.5">
          <BarButton danger onClick={onDelete}>
            <Icon.Trash />
            Delete this text
          </BarButton>
        </div>
      </Group>
    </>
  );
}

/* ---------------------------------------------------------------------------
   Object list
--------------------------------------------------------------------------- */

export function ObjectsPanel({
  objects,
  selectedId,
  onSelect,
  onMove,
  onToggle,
  onDelete,
}: {
  objects: EditorObject[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onMove: (id: string, dir: -1 | 1) => void;
  onToggle: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  if (!objects.length) return null;
  // Topmost first, so the list reads the way the picture stacks.
  const ordered = [...objects].reverse();
  return (
    <Group
      title="Objects"
      collapsible
      right={<span className="font-mono text-[0.6875rem] text-shell-text/60">{objects.length}</span>}
    >
      <ul className="space-y-1">
        {ordered.map((o) => {
          const active = o.id === selectedId;
          return (
            <li key={o.id}>
              <div
                className={`flex items-center gap-0.5 rounded-[8px] border px-1.5 py-1 transition-colors ${
                  active
                    ? "border-green-on-shell bg-green-on-shell/10"
                    : "border-transparent hover:border-shell-line hover:bg-shell-ink/5"
                }`}
              >
                <button type="button" onClick={() => onSelect(o.id)} className="flex min-w-0 flex-1 items-center gap-2 py-1 text-left">
                  <span className={`shrink-0 ${o.hidden ? "text-shell-text/40" : "text-green-on-shell"}`}>
                    {o.kind === "text" ? <Icon.Text /> : <Icon.Shapes />}
                  </span>
                  <span
                    className={`truncate text-[0.8125rem] ${
                      o.hidden ? "text-shell-text/40 line-through" : active ? "text-shell-ink" : "text-shell-text"
                    }`}
                  >
                    {objectLabel(o)}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onToggle(o.id)}
                  title={o.hidden ? "Show" : "Hide"}
                  aria-label={o.hidden ? `Show ${objectLabel(o)}` : `Hide ${objectLabel(o)}`}
                  className="grid h-8 w-8 shrink-0 place-items-center rounded-[6px] text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
                >
                  {o.hidden ? <Icon.EyeOff /> : <Icon.Eye />}
                </button>
                <button
                  type="button"
                  onClick={() => onMove(o.id, 1)}
                  title="Bring forward"
                  aria-label={`Bring ${objectLabel(o)} forward`}
                  className="grid h-8 w-8 shrink-0 place-items-center rounded-[6px] text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
                >
                  <Icon.Up />
                </button>
                <button
                  type="button"
                  onClick={() => onMove(o.id, -1)}
                  title="Send backward"
                  aria-label={`Send ${objectLabel(o)} backward`}
                  className="grid h-8 w-8 shrink-0 place-items-center rounded-[6px] text-shell-text hover:bg-shell-ink/10 hover:text-shell-ink"
                >
                  <Icon.Down />
                </button>
                <button
                  type="button"
                  onClick={() => onDelete(o.id)}
                  title="Delete"
                  aria-label={`Delete ${objectLabel(o)}`}
                  className="grid h-8 w-8 shrink-0 place-items-center rounded-[6px] text-shell-text hover:bg-red-500/20 hover:text-red-200"
                >
                  <Icon.Trash />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </Group>
  );
}

/* ---------------------------------------------------------------------------
   Adjust
--------------------------------------------------------------------------- */

export function AdjustPanel({
  adjust,
  histogram,
  onChange,
  onPreset,
  onReset,
  activePreset,
}: {
  adjust: Adjustments;
  histogram: Hist | null;
  onChange: (key: keyof Adjustments, v: number) => void;
  onPreset: (p: Preset) => void;
  onReset: () => void;
  activePreset: string | null;
}) {
  const touched = Object.values(adjust).some((v) => v !== 0);
  return (
    <>
      <Group title="Histogram" collapsible>
        <Histogram data={histogram} />
      </Group>

      <Group title="Looks" collapsible>
        <div className="grid grid-cols-3 gap-1.5">
          {PRESETS.map((p) => (
            <Chip key={p.name} active={activePreset === p.name} onClick={() => onPreset(p)}>
              {p.name}
            </Chip>
          ))}
        </div>
      </Group>

      {SLIDER_GROUPS.map((g, i) => (
        <Group
          key={g.title}
          title={g.title}
          collapsible
          defaultOpen={i < 2}
          right={
            i === 0 && touched ? (
              <button
                type="button"
                onClick={onReset}
                className="flex min-h-[32px] items-center gap-1 rounded-[6px] px-1.5 text-[0.75rem] text-shell-text hover:bg-shell-ink/10 hover:text-green-on-shell"
              >
                <Icon.Reset />
                Reset all
              </button>
            ) : undefined
          }
        >
          {g.items.map((s) => (
            <Slider key={s.key} label={s.label} value={adjust[s.key]} min={s.min} max={s.max} onChange={(v) => onChange(s.key, v)} />
          ))}
        </Group>
      ))}
    </>
  );
}

/* ---------------------------------------------------------------------------
   Transform and output
--------------------------------------------------------------------------- */

export function TransformPanel({
  doc,
  onRotate,
  onFlip,
  onStraighten,
}: {
  doc: Doc;
  onRotate: (dir: 1 | -1) => void;
  onFlip: (axis: "h" | "v") => void;
  onStraighten: (deg: number) => void;
}) {
  return (
    <Group title="Transform" collapsible>
      <div className="grid grid-cols-2 gap-1.5">
        <Chip onClick={() => onRotate(-1)}>Rotate left</Chip>
        <Chip onClick={() => onRotate(1)}>Rotate right</Chip>
        <Chip active={doc.geometry.flipH} onClick={() => onFlip("h")}>
          Flip across
        </Chip>
        <Chip active={doc.geometry.flipV} onClick={() => onFlip("v")}>
          Flip down
        </Chip>
      </div>
      <Slider label="Straighten" value={doc.geometry.straighten} min={-45} max={45} step={0.5} suffix="°" onChange={onStraighten} />
    </Group>
  );
}

export function OutputPanel({
  natural,
  resize,
  onResize,
}: {
  natural: { w: number; h: number };
  resize: { w: number; h: number } | null;
  onResize: (r: { w: number; h: number } | null) => void;
}) {
  const [locked, setLocked] = useState(true);
  const current = resize ?? natural;
  const ratio = natural.w / Math.max(1, natural.h);

  // When the crop changes under it, a stale resize is worse than none.
  useEffect(() => {
    if (!resize) return;
    if (Math.abs(resize.w / Math.max(1, resize.h) - ratio) > 0.02) onResize(null);
    // Deliberately keyed to the natural size only, not to every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [natural.w, natural.h]);

  const setW = (w: number) => onResize({ w, h: locked ? Math.max(1, Math.round(w / ratio)) : current.h });
  const setH = (h: number) => onResize({ w: locked ? Math.max(1, Math.round(h * ratio)) : current.w, h });

  return (
    <Group title="Output size" collapsible defaultOpen={false}>
      <div className="flex items-center gap-2">
        <NumberField label="W" value={current.w} min={1} max={20000} onChange={setW} />
        <button
          type="button"
          onClick={() => setLocked((v) => !v)}
          aria-pressed={locked}
          aria-label={locked ? "Aspect ratio locked" : "Aspect ratio unlocked"}
          title={locked ? "Aspect ratio locked" : "Aspect ratio unlocked"}
          className={`grid h-10 w-10 shrink-0 place-items-center rounded-[8px] border transition-colors ${
            locked
              ? "border-green-on-shell bg-green-on-shell/15 text-green-on-shell"
              : "border-shell-line text-shell-text hover:text-shell-ink"
          }`}
        >
          {locked ? <Icon.Lock /> : <Icon.Unlock />}
        </button>
        <NumberField label="H" value={current.h} min={1} max={20000} onChange={setH} />
      </div>
      <div className="mt-2.5 grid grid-cols-4 gap-1.5">
        {[25, 50, 75].map((p) => (
          <Chip
            key={p}
            onClick={() =>
              onResize({
                w: Math.max(1, Math.round((natural.w * p) / 100)),
                h: Math.max(1, Math.round((natural.h * p) / 100)),
              })
            }
          >
            {p}%
          </Chip>
        ))}
        <Chip active={resize === null} onClick={() => onResize(null)}>
          Full
        </Chip>
      </div>
      {resize && (
        <p className="mt-2.5 font-mono text-[0.75rem] text-shell-text/70">
          Resampled from {natural.w} × {natural.h}
        </p>
      )}
    </Group>
  );
}

/* ---------------------------------------------------------------------------
   Open photos
--------------------------------------------------------------------------- */

export type BoardThumb = {
  id: string;
  name: string;
  source: CanvasImageSource & { width: number; height: number };
  width: number;
  height: number;
  edited: boolean;
};

/**
 * A thumbnail of the original file, not of the edit. It is a way of finding a
 * photograph among several, and the original is what you recognise it by; the
 * board behind it already shows what the edit currently looks like.
 */
function Thumb({ source, alt }: { source: BoardThumb["source"]; alt: string }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const box = 44;
    canvas.width = box * dpr;
    canvas.height = box * dpr;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, box, box);
    // Cover: fill the square, crop the overhang.
    const k = Math.max(box / source.width, box / source.height);
    const w = source.width * k;
    const h = source.height * k;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(source, (box - w) / 2, (box - h) / 2, w, h);
  }, [source]);

  return <canvas ref={ref} aria-label={alt} className="h-11 w-11 rounded-[5px] object-cover" />;
}

export function ImagesPanel({
  items,
  activeId,
  onSelect,
  onClose,
  onAdd,
  onFitAll,
}: {
  items: BoardThumb[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onAdd: () => void;
  onFitAll: () => void;
}) {
  return (
    <Group
      title={items.length === 1 ? "1 photo open" : `${items.length} photos open`}
      right={
        items.length > 1 ? (
          <button
            type="button"
            onClick={onFitAll}
            className="rounded-full px-2.5 py-1 text-[0.75rem] font-medium text-shell-text transition-colors hover:bg-shell-3 hover:text-shell-ink"
          >
            Fit all
          </button>
        ) : undefined
      }
    >
      <Hint>
        {items.length === 1
          ? "Import more and they sit side by side on one board, each with its own edits."
          : "Click a photo here or on the board to edit it. Edits stay with their own photo."}
      </Hint>
      <ul className="mt-3 space-y-1">
        {items.map((it) => {
          const active = it.id === activeId;
          return (
            <li key={it.id}>
              <div
                className={`group flex items-center gap-3 rounded-[8px] border p-1.5 pr-2 transition-colors ${
                  active
                    ? "border-cyan bg-cyan/10"
                    : "border-transparent hover:border-shell-line hover:bg-shell-3"
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelect(it.id)}
                  aria-current={active ? "true" : undefined}
                  className="flex min-w-0 flex-1 items-center gap-3 text-left"
                >
                  <Thumb source={it.source} alt="" />
                  <span className="min-w-0 flex-1">
                    <span
                      className={`block truncate text-[0.8125rem] font-medium ${
                        active ? "text-cyan" : "text-shell-ink"
                      }`}
                    >
                      {it.name}
                    </span>
                    <span className="block font-mono text-[0.6875rem] text-shell-text">
                      {it.width} × {it.height}
                      {it.edited ? " · edited" : ""}
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onClose(it.id)}
                  title={`Close ${it.name}`}
                  className="shrink-0 rounded-full p-1.5 text-shell-text opacity-0 transition-opacity hover:bg-shell-line hover:text-shell-ink focus-visible:opacity-100 group-hover:opacity-100"
                >
                  <Icon.Close />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      <div className="mt-3">
        <BarButton onClick={onAdd} primary>
          <Icon.Plus />
          Import photos
        </BarButton>
      </div>
    </Group>
  );
}
