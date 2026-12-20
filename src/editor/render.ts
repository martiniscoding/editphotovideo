/**
 * The one render pipeline.
 *
 * (source image, Doc, scale) -> canvas
 *
 * The on-screen preview runs this at a reduced scale so slider drags stay
 * responsive; the export runs the exact same function at scale 1. There is no
 * second code path, which is what makes the saved file match the preview.
 *
 * Order matters, and it is deliberate:
 *
 *   1. the source image, with geometry (rotate, flip, straighten)
 *   2. retouch strokes, in source space, with no adjustments applied
 *   3. the tone pipeline and the overlays, over the whole composite
 *   4. text and shapes
 *
 * Retouch goes *under* the adjustments so that a stroke whose colour was
 * sampled from the photo keeps matching the photo at every exposure setting.
 * Painting on top instead would freeze the stroke at whatever the adjustments
 * happened to be when it was drawn, and the hide brush would stop hiding the
 * moment anybody touched a slider. Text and shapes are graphics rather than
 * photograph, so they sit above the tone pass and are not mapped by it.
 */
import { drawObjects } from "./objects";
import { applyTone } from "./pixel";
import { composeRetouch } from "./retouch";
import type { Adjustments, Doc } from "./types";

export type Source = CanvasImageSource & { width: number; height: number };

/** Size of the image after rotation/flips, before cropping. */
export function geomSize(doc: Doc) {
  const swap = doc.geometry.rotate90 % 2 === 1;
  return swap ? { w: doc.height, h: doc.width } : { w: doc.width, h: doc.height };
}

/** The pixel size of the finished file, after crop and any output resize. */
export function outputSize(doc: Doc) {
  if (doc.resize) return { w: Math.round(doc.resize.w), h: Math.round(doc.resize.h) };
  const g = geomSize(doc);
  const c = doc.crop ?? { x: 0, y: 0, w: g.w, h: g.h };
  return { w: Math.max(1, Math.round(c.w)), h: Math.max(1, Math.round(c.h)) };
}

/** Scale needed so a straightened image still fills its frame with no bare corners. */
function coverScale(w: number, h: number, deg: number) {
  if (!deg || w <= 0 || h <= 0) return 1;
  const a = (deg * Math.PI) / 180;
  const c = Math.abs(Math.cos(a));
  const s = Math.abs(Math.sin(a));
  return Math.max((w * c + h * s) / w, (w * s + h * c) / h);
}

/** Maps source-image pixels to output pixels at the given scale. */
export function geomMatrix(doc: Doc, scale: number): DOMMatrix {
  const { w: gw, h: gh } = geomSize(doc);
  const g = doc.geometry;
  const m = new DOMMatrix();
  m.scaleSelf(scale, scale);
  m.translateSelf(gw / 2, gh / 2);
  m.rotateSelf(g.straighten);
  const cs = coverScale(gw, gh, g.straighten);
  m.scaleSelf(cs, cs);
  m.rotateSelf(g.rotate90 * 90);
  m.scaleSelf(g.flipH ? -1 : 1, g.flipV ? -1 : 1);
  m.translateSelf(-doc.width / 2, -doc.height / 2);
  return m;
}

/** The parts of the adjustment set that `ctx.filter` does well. */
export function filterString(a: Adjustments) {
  const parts: string[] = [];
  if (a.exposure) parts.push(`brightness(${(1 + a.exposure / 110).toFixed(4)})`);
  if (a.contrast) parts.push(`contrast(${(1 + a.contrast / 110).toFixed(4)})`);
  if (a.saturation) parts.push(`saturate(${(1 + a.saturation / 100).toFixed(4)})`);
  if (a.hue) parts.push(`hue-rotate(${a.hue}deg)`);
  if (a.grayscale) parts.push(`grayscale(${(a.grayscale / 100).toFixed(3)})`);
  if (a.sepia) parts.push(`sepia(${(a.sepia / 100).toFixed(3)})`);
  if (a.blur) parts.push(`blur(${((a.blur / 100) * 24).toFixed(2)}px)`);
  return parts.length ? parts.join(" ") : "none";
}

function makeCanvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

function release(c: HTMLCanvasElement) {
  c.width = 0;
  c.height = 0;
}

function drawOverlays(ctx: CanvasRenderingContext2D, a: Adjustments, W: number, H: number) {
  if (a.warmth) {
    ctx.save();
    ctx.globalCompositeOperation = "soft-light";
    ctx.globalAlpha = (Math.abs(a.warmth) / 100) * 0.75;
    ctx.fillStyle = a.warmth > 0 ? "rgb(255 148 48)" : "rgb(56 140 255)";
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }
  if (a.tint) {
    ctx.save();
    ctx.globalCompositeOperation = "soft-light";
    ctx.globalAlpha = (Math.abs(a.tint) / 100) * 0.6;
    ctx.fillStyle = a.tint > 0 ? "rgb(255 70 210)" : "rgb(70 255 120)";
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }
  if (a.fade) {
    // Lifts the blacks without washing out the highlights.
    ctx.save();
    ctx.globalCompositeOperation = "lighten";
    ctx.globalAlpha = (a.fade / 100) * 0.55;
    ctx.fillStyle = "rgb(222 228 224)";
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }
  if (a.vignette) {
    ctx.save();
    const r = Math.hypot(W, H) / 2;
    const g = ctx.createRadialGradient(W / 2, H / 2, r * 0.42, W / 2, H / 2, r);
    g.addColorStop(0, "rgba(0,0,0,0)");
    g.addColorStop(1, `rgba(0,0,0,${((a.vignette / 100) * 0.85).toFixed(3)})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }
}

/* ---------------------------------------------------------------------------
   Base cache

   Drawing an 8000 x 6000 source down into the preview is by far the most
   expensive step, and it does not change while a brush stroke is in flight.
   The caller owns a cache object; the preview passes one, the export does not.
--------------------------------------------------------------------------- */

export type BaseCache = { key: string; canvas: HTMLCanvasElement | null };

export function makeBaseCache(): BaseCache {
  return { key: "", canvas: null };
}

export function clearBaseCache(cache: BaseCache) {
  if (cache.canvas) release(cache.canvas);
  cache.canvas = null;
  cache.key = "";
}

function baseKey(doc: Doc, scale: number) {
  const g = doc.geometry;
  return `${doc.width}x${doc.height}|${g.rotate90}|${g.flipH ? 1 : 0}${g.flipV ? 1 : 0}|${g.straighten}|${scale.toFixed(5)}`;
}

/** The source image with its geometry applied, and nothing else. */
function renderBase(doc: Doc, source: Source, scale: number, cache?: BaseCache) {
  const { w: gw, h: gh } = geomSize(doc);
  const W = Math.max(1, Math.round(gw * scale));
  const H = Math.max(1, Math.round(gh * scale));
  const key = baseKey(doc, scale);

  if (cache && cache.canvas && cache.key === key) {
    const copy = makeCanvas(W, H);
    copy.getContext("2d")?.drawImage(cache.canvas, 0, 0);
    return copy;
  }

  const canvas = makeCanvas(W, H);
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.save();
    ctx.setTransform(geomMatrix(doc, scale));
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(source, 0, 0, doc.width, doc.height);
    ctx.restore();
  }

  if (cache) {
    if (cache.canvas) release(cache.canvas);
    const keep = makeCanvas(W, H);
    keep.getContext("2d")?.drawImage(canvas, 0, 0);
    cache.canvas = keep;
    cache.key = key;
  }
  return canvas;
}

export type RenderOptions = {
  /** Crop view mode: show the whole frame so the crop box can be dragged. */
  ignoreCrop?: boolean;
  /** Skip the output resize; the preview never needs it. */
  ignoreResize?: boolean;
  /** Flatten onto a colour, for formats with no alpha channel. */
  background?: string | null;
  /** Reuse the geometry pass between frames. The export leaves this out. */
  cache?: BaseCache;
};

/**
 * The photo plus its retouch, with no adjustments applied.
 *
 * This is what the colour picker reads. Sampling the on-screen composite
 * instead would bake the current exposure into the stroke colour, and the
 * stroke would then drift away from the photo as soon as that exposure
 * changed — both are tone-mapped together, so the raw colour is the one that
 * keeps matching.
 */
export function renderSourceComposite(
  doc: Doc,
  source: Source,
  scale: number,
  opts: Pick<RenderOptions, "ignoreCrop" | "cache"> = {},
): HTMLCanvasElement {
  const canvas = renderBase(doc, source, scale, opts.cache);
  const m = geomMatrix(doc, scale);
  composeRetouch(canvas, doc.strokes, m, Math.hypot(m.a, m.b));
  if (opts.ignoreCrop || !doc.crop) return canvas;
  return cropCanvas(canvas, doc, scale);
}

function cropCanvas(canvas: HTMLCanvasElement, doc: Doc, scale: number) {
  const crop = doc.crop;
  if (!crop) return canvas;
  const cx = Math.round(crop.x * scale);
  const cy = Math.round(crop.y * scale);
  const cw = Math.max(1, Math.round(crop.w * scale));
  const ch = Math.max(1, Math.round(crop.h * scale));
  const out = makeCanvas(cw, ch);
  out.getContext("2d")?.drawImage(canvas, -cx, -cy);
  release(canvas);
  return out;
}

/**
 * Renders the whole document. `scale` 1 is full resolution; the on-screen
 * preview uses a smaller scale so slider drags stay responsive.
 */
export function renderDoc(
  doc: Doc,
  source: Source,
  scale: number,
  opts: RenderOptions = {},
): HTMLCanvasElement {
  const m = geomMatrix(doc, scale);
  const eff = Math.hypot(m.a, m.b);

  // 1 + 2: the photograph and everything painted onto it, unadjusted.
  let canvas = renderBase(doc, source, scale, opts.cache);
  composeRetouch(canvas, doc.strokes, m, eff);

  const W = canvas.width;
  const H = canvas.height;

  // 3: the tone pipeline, over photo and retouch alike.
  const filter = filterString(doc.adjust);
  if (filter !== "none") {
    const filtered = makeCanvas(W, H);
    const fctx = filtered.getContext("2d");
    if (fctx) {
      fctx.filter = filter;
      fctx.drawImage(canvas, 0, 0);
      fctx.filter = "none";
      release(canvas);
      canvas = filtered;
    }
  }

  applyTone(canvas, doc.adjust);

  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  drawOverlays(ctx, doc.adjust, W, H);

  // 4: placed graphics, which are not part of the photograph.
  if (doc.objects.length) drawObjects(ctx, doc.objects, W, H, scale);

  if (!opts.ignoreCrop && doc.crop) canvas = cropCanvas(canvas, doc, scale);

  if (!opts.ignoreResize && doc.resize) {
    const target = makeCanvas(doc.resize.w, doc.resize.h);
    const tctx = target.getContext("2d");
    if (tctx) {
      tctx.imageSmoothingEnabled = true;
      tctx.imageSmoothingQuality = "high";
      tctx.drawImage(canvas, 0, 0, target.width, target.height);
      release(canvas);
      canvas = target;
    }
  }

  if (opts.background) {
    const flat = makeCanvas(canvas.width, canvas.height);
    const fctx = flat.getContext("2d");
    if (fctx) {
      fctx.fillStyle = opts.background;
      fctx.fillRect(0, 0, flat.width, flat.height);
      fctx.drawImage(canvas, 0, 0);
      release(canvas);
      canvas = flat;
    }
  }

  return canvas;
}

/** Preview resolution: enough to look sharp, small enough to stay interactive. */
export function previewScale(doc: Doc, budget = 2600) {
  const { w, h } = geomSize(doc);
  return Math.min(1, budget / Math.max(1, Math.max(w, h)));
}

export async function canvasToBlob(
  canvas: HTMLCanvasElement,
  type: string,
  quality: number,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("Could not encode the image"))),
      type,
      quality,
    );
  });
}

/**
 * A 256-bucket RGB + luminance histogram of a finished canvas. Sampled from a
 * small copy, so it costs almost nothing however big the photo is.
 */
export type Histogram = {
  r: Uint32Array;
  g: Uint32Array;
  b: Uint32Array;
  l: Uint32Array;
  max: number;
};

export function histogramOf(canvas: HTMLCanvasElement, budget = 320): Histogram | null {
  if (canvas.width < 1 || canvas.height < 1) return null;
  const scale = Math.min(1, budget / Math.max(canvas.width, canvas.height));
  const w = Math.max(1, Math.round(canvas.width * scale));
  const h = Math.max(1, Math.round(canvas.height * scale));
  const small = makeCanvas(w, h);
  const sctx = small.getContext("2d", { willReadFrequently: true });
  if (!sctx) return null;
  sctx.drawImage(canvas, 0, 0, w, h);
  let data: Uint8ClampedArray;
  try {
    data = sctx.getImageData(0, 0, w, h).data;
  } catch {
    return null;
  }
  const r = new Uint32Array(256);
  const g = new Uint32Array(256);
  const b = new Uint32Array(256);
  const l = new Uint32Array(256);
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 8) continue;
    r[data[i]]++;
    g[data[i + 1]]++;
    b[data[i + 2]]++;
    l[(data[i] * 0.2126 + data[i + 1] * 0.7152 + data[i + 2] * 0.0722) | 0]++;
  }
  let max = 1;
  for (let i = 0; i < 256; i++) {
    if (r[i] > max) max = r[i];
    if (g[i] > max) max = g[i];
    if (b[i] > max) max = b[i];
  }
  release(small);
  return { r, g, b, l, max };
}
