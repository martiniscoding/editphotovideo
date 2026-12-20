/**
 * The non-destructive document model.
 *
 * Nothing here holds pixels. A Doc is a recipe: geometry, a crop rectangle,
 * adjustment numbers, retouch strokes and placed objects. `render.ts` turns a
 * Doc plus the original image into pixels, at any scale, so the on-screen
 * preview and the full-resolution export come out of the same code path.
 */

export type Adjustments = {
  /* tone, applied as a real pixel pass */
  exposure: number; // -100..100
  contrast: number; // -100..100
  highlights: number; // -100..100
  shadows: number; // -100..100
  whites: number; // -100..100
  blacks: number; // -100..100
  clarity: number; // -100..100  local contrast
  sharpen: number; // 0..100     unsharp mask

  /* colour */
  saturation: number; // -100..100
  vibrance: number; // -100..100  saturation that spares already-saturated pixels
  warmth: number; // -100..100  blue <-> orange
  tint: number; // -100..100  green <-> magenta
  hue: number; // -180..180

  /* effects */
  blur: number; // 0..100
  vignette: number; // 0..100
  fade: number; // 0..100
  grain: number; // 0..100
  grayscale: number; // 0..100
  sepia: number; // 0..100
};

export type Point = { x: number; y: number };

/** What a retouch stroke does to the pixels underneath it. */
export type BrushMode = "paint" | "pixelate" | "blur" | "erase";

/** How a stroke's points are interpreted. */
export type StrokeShape = "free" | "line" | "rect";

/**
 * Retouch strokes live in source-image coordinates, so they stay stuck to the
 * photo when it is rotated, straightened or cropped afterwards.
 */
export type Stroke = {
  id: string;
  mode: BrushMode;
  shape: StrokeShape;
  color: string;
  size: number;
  softness: number; // 0..1
  opacity: number; // 0..1
  /** `free`: a polyline. `rect`: two opposite corners. */
  points: Point[];
};

/** Objects live in normalised coordinates of the transformed (pre-crop) image. */
export type TextItem = {
  kind: "text";
  id: string;
  name: string;
  hidden: boolean;
  text: string;
  x: number; // 0..1
  y: number; // 0..1
  size: number; // px at scale 1
  color: string;
  weight: number;
  family: string;
  align: "left" | "center" | "right";
  rotation: number; // degrees
  opacity: number;
  lineHeight: number;
  letterSpacing: number; // px at scale 1
  background: string | null;
  padding: number; // px at scale 1, only meaningful with a background
  shadow: boolean;
  outline: string | null;
  outlineWidth: number; // px at scale 1
};

export type ShapeKind = "line" | "arrow" | "rect" | "ellipse";

export type ShapeItem = {
  kind: "shape";
  id: string;
  name: string;
  hidden: boolean;
  shape: ShapeKind;
  x1: number; // 0..1
  y1: number;
  x2: number;
  y2: number;
  stroke: string | null;
  fill: string | null;
  width: number; // px at scale 1
  opacity: number;
  radius: number; // px at scale 1, rounded corners on a rect
  dashed: boolean;
};

export type EditorObject = TextItem | ShapeItem;

export type Geometry = {
  rotate90: 0 | 1 | 2 | 3;
  flipH: boolean;
  flipV: boolean;
  straighten: number; // degrees, -45..45
};

export type Crop = { x: number; y: number; w: number; h: number };

/** Output resampling, applied last so it never changes how editing feels. */
export type Resize = { w: number; h: number } | null;

export type Doc = {
  name: string;
  width: number;
  height: number;
  geometry: Geometry;
  crop: Crop | null;
  resize: Resize;
  adjust: Adjustments;
  strokes: Stroke[];
  objects: EditorObject[];
  /** Compatibility view used by text editing controls. */
  texts: TextItem[];
};

export type Tool = "pan" | "crop" | "brush" | "shape" | "text";

export const NEUTRAL: Adjustments = {
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  clarity: 0,
  sharpen: 0,
  saturation: 0,
  vibrance: 0,
  warmth: 0,
  tint: 0,
  hue: 0,
  blur: 0,
  vignette: 0,
  fade: 0,
  grain: 0,
  grayscale: 0,
  sepia: 0,
};

export function newDoc(name: string, width: number, height: number): Doc {
  return {
    name,
    width,
    height,
    geometry: { rotate90: 0, flipH: false, flipV: false, straighten: 0 },
    crop: null,
    resize: null,
    adjust: { ...NEUTRAL },
    strokes: [],
    objects: [],
    texts: [],
  };
}

export function uid() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

export function clamp(v: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, v));
}

/* ---------------------------------------------------------------------------
   Migration

   Work autosaved by an older build is still on people's devices. Rather than
   throwing it away, fill in whatever the current model expects.
--------------------------------------------------------------------------- */

type LegacyText = Partial<TextItem> & { id?: string; text?: string };
type LegacyDoc = Partial<Doc> & { texts?: LegacyText[] };

function migrateStroke(s: Partial<Stroke>): Stroke {
  return {
    id: s.id ?? uid(),
    mode: s.mode ?? "paint",
    shape: s.shape ?? "free",
    color: s.color ?? "#ffffff",
    size: typeof s.size === "number" ? s.size : 40,
    softness: typeof s.softness === "number" ? s.softness : 0.25,
    opacity: typeof s.opacity === "number" ? s.opacity : 1,
    points: Array.isArray(s.points) ? s.points : [],
  };
}

export function makeText(patch: Partial<TextItem> = {}): TextItem {
  return {
    kind: "text",
    id: patch.id ?? uid(),
    name: patch.name ?? "Text",
    hidden: patch.hidden ?? false,
    text: patch.text ?? "Your text",
    x: patch.x ?? 0.5,
    y: patch.y ?? 0.5,
    size: patch.size ?? 48,
    color: patch.color ?? "#ffffff",
    weight: patch.weight ?? 700,
    family: patch.family ?? "Arial, Helvetica, sans-serif",
    align: patch.align ?? "center",
    rotation: patch.rotation ?? 0,
    opacity: patch.opacity ?? 1,
    lineHeight: patch.lineHeight ?? 1.2,
    letterSpacing: patch.letterSpacing ?? 0,
    background: patch.background ?? null,
    padding: patch.padding ?? 14,
    shadow: patch.shadow ?? false,
    outline: patch.outline ?? null,
    outlineWidth: patch.outlineWidth ?? 3,
  };
}

export function makeShape(patch: Partial<ShapeItem> = {}): ShapeItem {
  return {
    kind: "shape",
    id: patch.id ?? uid(),
    name: patch.name ?? "Shape",
    hidden: patch.hidden ?? false,
    shape: patch.shape ?? "rect",
    x1: patch.x1 ?? 0.3,
    y1: patch.y1 ?? 0.3,
    x2: patch.x2 ?? 0.7,
    y2: patch.y2 ?? 0.7,
    stroke: patch.stroke === undefined ? "#ff3b30" : patch.stroke,
    fill: patch.fill === undefined ? null : patch.fill,
    width: patch.width ?? 6,
    opacity: patch.opacity ?? 1,
    radius: patch.radius ?? 0,
    dashed: patch.dashed ?? false,
  };
}

export function migrateDoc(raw: unknown): Doc | null {
  if (!raw || typeof raw !== "object") return null;
  const d = raw as LegacyDoc;
  if (typeof d.width !== "number" || typeof d.height !== "number") return null;

  const objects: EditorObject[] = [];
  if (Array.isArray(d.objects)) {
    for (const o of d.objects) {
      if (!o || typeof o !== "object") continue;
      if ((o as EditorObject).kind === "shape") objects.push(makeShape(o as ShapeItem));
      else objects.push(makeText(o as TextItem));
    }
  } else if (Array.isArray(d.texts)) {
    for (const t of d.texts) objects.push(makeText(t as TextItem));
  }

  return {
    name: d.name ?? "photo",
    width: d.width,
    height: d.height,
    geometry: {
      rotate90: (d.geometry?.rotate90 ?? 0) as 0 | 1 | 2 | 3,
      flipH: d.geometry?.flipH ?? false,
      flipV: d.geometry?.flipV ?? false,
      straighten: d.geometry?.straighten ?? 0,
    },
    crop: d.crop ?? null,
    resize: d.resize ?? null,
    adjust: { ...NEUTRAL, ...(d.adjust ?? {}) },
    strokes: Array.isArray(d.strokes) ? d.strokes.map(migrateStroke) : [],
    objects,
    texts: objects.filter((o): o is TextItem => o.kind === "text"),
  };
}
