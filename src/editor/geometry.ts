/**
 * Rectangles, right angles and exact pixel moves.
 *
 * The three geometry tools — resize, crop, rotate — are each one job, but they
 * share the same small pile of arithmetic underneath: a rectangle that has to
 * stay inside the photo, an aspect ratio that has to survive a drag, and a way
 * of moving pixels about that does not quietly degrade them. That is all this
 * file is.
 *
 * Two things here are worth stating plainly, because they are the difference
 * between a tool that is honest about quality and one that is not:
 *
 *  - **Scaling goes through `resample` in upscale.ts, never `drawImage`.** A
 *    single `ctx.drawImage(src, 0, 0, smallW, smallH)` from a large source is
 *    the classic aliasing bug: the browser samples a handful of source pixels
 *    per output pixel whatever the ratio, so a detailed photo reduced to a
 *    quarter of its size comes out crawling. `resample` widens the filter
 *    kernel by 1/ratio when minifying, so every source pixel that falls inside
 *    an output pixel is actually weighted into it. One pass, correct, no
 *    ladder of halvings needed.
 *
 *  - **Right angles and mirrors are permutations, not redraws.** Rotating by
 *    90° or flipping moves each pixel to another integer position; no filter
 *    touches it and no value changes. Doing that by hand on the bytes means
 *    the pixel data that comes out is bit-identical to the pixel data that
 *    went in, rearranged. Whatever loss remains is the final encode's, and
 *    saving as PNG removes even that.
 */

import { resample, type Pixels, type ResampleOptions } from "./upscale";

/* ----------------------------------------------------------- rectangles -- */

export type Rect = { x: number; y: number; w: number; h: number };

/** The eight drag handles, named by compass point. */
export type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

export const HANDLES: readonly Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function roundRect(r: Rect): Rect {
  const x = Math.round(r.x);
  const y = Math.round(r.y);
  return { x, y, w: Math.round(r.x + r.w) - x, h: Math.round(r.y + r.h) - y };
}

/** Keep the size, slide the rectangle back inside the photo. */
export function clampToBounds(r: Rect, bw: number, bh: number): Rect {
  const w = Math.min(r.w, bw);
  const h = Math.min(r.h, bh);
  return { x: clamp(r.x, 0, bw - w), y: clamp(r.y, 0, bh - h), w, h };
}

export function moveRect(r: Rect, dx: number, dy: number, bw: number, bh: number): Rect {
  return clampToBounds({ ...r, x: r.x + dx, y: r.y + dy }, bw, bh);
}

/**
 * The anchor a handle drags away from, as a fraction of the rectangle.
 * Dragging the north-west corner leaves the south-east corner where it is;
 * dragging the east edge with a locked ratio grows symmetrically about the
 * vertical centre, which is what every editor does and what people expect.
 */
function anchorOf(handle: Handle): { ax: number; ay: number } {
  const ax = handle.includes("w") ? 1 : handle.includes("e") ? 0 : 0.5;
  const ay = handle.startsWith("n") ? 1 : handle.startsWith("s") ? 0 : 0.5;
  return { ax, ay };
}

/** How wide/tall the rectangle may get before it leaves the photo. */
function roomFor(anchor: number, a: number, extent: number): number {
  if (a === 1) return anchor;
  if (a === 0) return extent - anchor;
  return 2 * Math.min(anchor, extent - anchor);
}

/**
 * Apply a handle drag of (dx, dy) to `start`.
 *
 * `ratio` is width / height, or null for a free crop. With a ratio set the
 * rectangle is re-derived from whichever axis the handle actually controls,
 * then scaled down as a whole if it would spill out of the photo — so a locked
 * ratio stays exact at every moment of the drag rather than snapping back at
 * the end.
 */
export function resizeRect(
  start: Rect,
  handle: Handle,
  dx: number,
  dy: number,
  bw: number,
  bh: number,
  ratio: number | null,
  min = 16,
): Rect {
  const { ax, ay } = anchorOf(handle);
  const anchorX = start.x + start.w * ax;
  const anchorY = start.y + start.h * ay;

  const pullsX = handle.includes("w") || handle.includes("e");
  const pullsY = handle.startsWith("n") || handle.startsWith("s");

  // Raw sizes from the drag, before any ratio or bounds are considered.
  let w = pullsX ? (handle.includes("w") ? start.w - dx : start.w + dx) : start.w;
  let h = pullsY ? (handle.startsWith("n") ? start.h - dy : start.h + dy) : start.h;
  if (ax === 0.5) w = start.w;
  if (ay === 0.5) h = start.h;

  const roomW = roomFor(anchorX, ax, bw);
  const roomH = roomFor(anchorY, ay, bh);
  const minW = Math.min(min, roomW);
  const minH = Math.min(min, roomH);

  if (ratio !== null && ratio > 0) {
    if (pullsX && pullsY) {
      // A corner: follow whichever axis the pointer moved further, measured in
      // the rectangle's own units so neither axis dominates on a tall crop.
      if (w / ratio >= h) h = w / ratio;
      else w = h * ratio;
    } else if (pullsX) {
      h = w / ratio;
    } else {
      w = h * ratio;
    }
    // Shrink both axes together rather than clipping one of them.
    const grow = Math.min(1, roomW / Math.max(w, 1e-6), roomH / Math.max(h, 1e-6));
    w *= grow;
    h *= grow;
    const shrink = Math.max(1, minW / Math.max(w, 1e-6), minH / Math.max(h, 1e-6));
    w = Math.min(w * shrink, roomW);
    h = Math.min(h * shrink, roomH);
  } else {
    w = clamp(w, minW, roomW);
    h = clamp(h, minH, roomH);
  }

  return clampToBounds({ x: anchorX - w * ax, y: anchorY - h * ay, w, h }, bw, bh);
}

/** The biggest rectangle of `ratio` that fits, centred. `ratio` null means the whole photo. */
export function centredRect(bw: number, bh: number, ratio: number | null, fill = 1): Rect {
  let w = bw * fill;
  let h = bh * fill;
  if (ratio !== null && ratio > 0) {
    if (w / h > ratio) w = h * ratio;
    else h = w / ratio;
  }
  return { x: (bw - w) / 2, y: (bh - h) / 2, w, h };
}

/**
 * Re-shape an existing rectangle to a new ratio, about its centre.
 *
 * Area is preserved rather than one side, so flipping between 16:9 and 1:1 and
 * back lands where it started. Fitting inside the old rectangle instead would
 * ratchet the selection smaller with every change of mind, which is exactly
 * what it feels like.
 */
export function toRatio(r: Rect, ratio: number, bw: number, bh: number): Rect {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  let w = Math.sqrt(Math.max(1, r.w * r.h) * ratio);
  let h = w / ratio;
  const grow = Math.min(bw / w, bh / h, 1);
  w *= grow;
  h *= grow;
  return clampToBounds({ x: cx - w / 2, y: cy - h / 2, w, h }, bw, bh);
}

/** Scale (w, h) down to fit inside the box, never up. Returns whole pixels. */
export function fitInside(w: number, h: number, boxW: number, boxH: number): { w: number; h: number } {
  const k = Math.min(boxW / w, boxH / h, 1);
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/** Scale (w, h) to fit the box, enlarging if it is smaller. */
export function fitBox(w: number, h: number, boxW: number, boxH: number): { w: number; h: number } {
  const k = Math.min(boxW / w, boxH / h);
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

function gcd(a: number, b: number): number {
  while (b) {
    const t = a % b;
    a = b;
    b = t;
  }
  return a;
}

/** "1920 × 1080" -> "16:9", when it lands on something tidy. */
export function ratioLabel(w: number, h: number): string {
  const a = Math.round(w);
  const b = Math.round(h);
  if (a <= 0 || b <= 0) return "—";
  const g = gcd(a, b);
  const rw = a / g;
  const rh = b / g;
  if (rw <= 64 && rh <= 64) return `${rw}:${rh}`;
  return `${(a / b).toFixed(2)}:1`;
}

/* ------------------------------------------------------------- pixel ops -- */

/* `ImageData` refuses a view onto a SharedArrayBuffer, so the buffer type has
   to be spelled out rather than inferred from `new Uint8ClampedArray(n)`. */
function blank(w: number, h: number): ImageData {
  return new ImageData(new Uint8ClampedArray(new ArrayBuffer(w * h * 4)), w, h);
}

/**
 * Rotate by a multiple of 90°, clockwise. Pure permutation: every byte that
 * comes out is a byte that went in, so this is lossless on the pixel data.
 */
export function rotateQuarter(src: Pixels, turns: number): ImageData {
  const t = ((Math.round(turns) % 4) + 4) % 4;
  const { width: w, height: h, data } = src;
  if (t === 0) {
    const same = blank(w, h);
    same.data.set(data);
    return same;
  }
  const swap = t === 1 || t === 3;
  const dw = swap ? h : w;
  const dh = swap ? w : h;
  const out = blank(dw, dh);
  const o = out.data;

  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      let sx: number;
      let sy: number;
      if (t === 1) {
        sx = y;
        sy = h - 1 - x;
      } else if (t === 2) {
        sx = w - 1 - x;
        sy = h - 1 - y;
      } else {
        sx = w - 1 - y;
        sy = x;
      }
      const si = (sy * w + sx) * 4;
      const di = (y * dw + x) * 4;
      o[di] = data[si];
      o[di + 1] = data[si + 1];
      o[di + 2] = data[si + 2];
      o[di + 3] = data[si + 3];
    }
  }
  return out;
}

/** Mirror. "x" flips left to right, "y" flips top to bottom. Also lossless. */
export function mirrorPixels(src: Pixels, axis: "x" | "y"): ImageData {
  const { width: w, height: h, data } = src;
  const out = blank(w, h);
  const o = out.data;
  for (let y = 0; y < h; y++) {
    const sy = axis === "y" ? h - 1 - y : y;
    for (let x = 0; x < w; x++) {
      const sx = axis === "x" ? w - 1 - x : x;
      const si = (sy * w + sx) * 4;
      const di = (y * w + x) * 4;
      o[di] = data[si];
      o[di + 1] = data[si + 1];
      o[di + 2] = data[si + 2];
      o[di + 3] = data[si + 3];
    }
  }
  return out;
}

/** Take a rectangle out of an image. Also a straight copy — nothing is filtered. */
export function cropPixels(src: Pixels, rect: Rect): ImageData {
  const r = roundRect(rect);
  const x0 = clamp(r.x, 0, src.width - 1);
  const y0 = clamp(r.y, 0, src.height - 1);
  const w = Math.max(1, Math.min(r.w, src.width - x0));
  const h = Math.max(1, Math.min(r.h, src.height - y0));
  const out = blank(w, h);
  const o = out.data;
  const d = src.data;
  for (let y = 0; y < h; y++) {
    const srow = ((y0 + y) * src.width + x0) * 4;
    o.set(d.subarray(srow, srow + w * 4), y * w * 4);
  }
  return out;
}

/**
 * Resample to exactly (w, h) with a real reconstruction filter.
 * Identical sizes short-circuit to a copy, so "resize to the size it already
 * is" cannot soften anything.
 */
export function scaleTo(src: Pixels, w: number, h: number, opts: ResampleOptions = {}): ImageData {
  const dw = Math.max(1, Math.round(w));
  const dh = Math.max(1, Math.round(h));
  if (dw === src.width && dh === src.height) {
    const same = blank(dw, dh);
    same.data.set(src.data);
    return same;
  }
  return resample(src, dw, dh, { kernel: "lanczos3", ...opts });
}

/* ------------------------------------------------------ free-angle turns -- */

const RAD = Math.PI / 180;

/** The bounding box a w × h rectangle needs once it is turned by `deg`. */
export function rotatedExtent(w: number, h: number, deg: number): { w: number; h: number } {
  const a = Math.abs(deg * RAD);
  const c = Math.abs(Math.cos(a));
  const s = Math.abs(Math.sin(a));
  return { w: Math.ceil(w * c + h * s), h: Math.ceil(w * s + h * c) };
}

/**
 * The largest-area axis-aligned rectangle that fits wholly inside a w x h
 * photo once it has been turned by `deg` — i.e. the crop that removes every
 * empty corner and nothing more. Its proportions are whatever maximises the
 * area, which is generally not the original ratio; keeping more of the photo
 * matters more here than keeping its shape, and anyone who wants a particular
 * shape has the crop tool.
 *
 * The two branches are the two regimes: past a certain angle the limit stops
 * being the long side and becomes the short one, and the expression below
 * degenerates at exactly 45°, so that case is taken separately.
 */
export function largestInnerRect(w: number, h: number, deg: number): { w: number; h: number } {
  const a = Math.abs(deg * RAD) % Math.PI;
  const ang = a > Math.PI / 2 ? Math.PI - a : a;
  if (ang < 1e-9) return { w, h };

  const sin = Math.sin(ang);
  const cos = Math.cos(ang);
  const long = Math.max(w, h);
  const short = Math.min(w, h);

  if (short <= 2 * sin * cos * long || Math.abs(sin - cos) < 1e-9) {
    const half = 0.5 * short;
    const [rw, rh] = w >= h ? [half / sin, half / cos] : [half / cos, half / sin];
    return { w: Math.max(1, Math.floor(rw)), h: Math.max(1, Math.floor(rh)) };
  }

  const cos2 = cos * cos - sin * sin;
  return {
    w: Math.max(1, Math.floor((w * cos - h * sin) / cos2)),
    h: Math.max(1, Math.floor((h * cos - w * sin) / cos2)),
  };
}

/* ---------------------------------------------------------------- canvas -- */

/**
 * Put pixels on a canvas ready for `encode`.
 *
 * `background` matters more than it looks: JPEG has no alpha, and a canvas
 * holding transparent pixels encodes them as black. Compositing onto white
 * first is the difference between a cut-out PNG becoming a photo on white and
 * becoming a photo on a black slab.
 */
export function canvasFromPixels(img: ImageData, background?: string): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = img.width;
  c.height = img.height;
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("This browser would not give us a canvas to draw on.");
  if (!background) {
    ctx.putImageData(img, 0, 0);
    return c;
  }
  // putImageData ignores compositing, so the flattening needs a second canvas.
  const tmp = document.createElement("canvas");
  tmp.width = img.width;
  tmp.height = img.height;
  const tctx = tmp.getContext("2d");
  if (!tctx) throw new Error("This browser would not give us a canvas to draw on.");
  tctx.putImageData(img, 0, 0);
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(tmp, 0, 0);
  tmp.width = 0;
  tmp.height = 0;
  return c;
}

/** Free-angle rotation, drawn through the canvas transform. */
export function rotateFree(
  src: CanvasImageSource,
  srcW: number,
  srcH: number,
  deg: number,
  background?: string,
): HTMLCanvasElement {
  const ext = rotatedExtent(srcW, srcH, deg);
  const c = document.createElement("canvas");
  c.width = ext.w;
  c.height = ext.h;
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("This browser would not give us a canvas to draw on.");
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, ext.w, ext.h);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.translate(ext.w / 2, ext.h / 2);
  ctx.rotate(deg * RAD);
  ctx.drawImage(src, -srcW / 2, -srcH / 2);
  return c;
}

/** Read a canvas back as pixels. */
export function pixelsOf(c: HTMLCanvasElement): ImageData {
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("This browser would not give us a canvas to draw on.");
  return ctx.getImageData(0, 0, c.width, c.height);
}

/** Hand the backing store back immediately rather than waiting for the collector. */
export function release(c: HTMLCanvasElement): void {
  c.width = 0;
  c.height = 0;
}
