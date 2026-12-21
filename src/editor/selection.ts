/**
 * Selection masks.
 *
 * Every adjustment in this editor is global: exposure moves the whole photo,
 * blur blurs the whole photo. The ordinary requests — brighten just the face,
 * blur everything except the subject, cut the background out — all need the
 * same missing primitive: a way to say "only this part". That is a mask.
 *
 * A Mask here is one 8-bit coverage byte per image pixel: 0 outside, 255
 * inside, and the values in between are real. Partial coverage is what keeps
 * a selection edge from looking like a staircase, so every shape is rasterised
 * from its distance to the boundary rather than from a hard inside/outside
 * test, and feathering produces genuine fractional edges that `composite`
 * then honours.
 *
 * This module draws nothing and owns no UI. It builds masks (shapes, magic
 * wand, colour range), reshapes them (combine, invert, feather, grow, shrink,
 * refine), and applies them (`composite`, `applyAsAlpha`). `outline` exists
 * only so a UI layer can draw marching ants without knowing any of the above.
 *
 * Everything is written for 12-megapixel images, which means 12 million mask
 * bytes: typed arrays only, no per-pixel allocation, no array-of-objects, and
 * every blur-like operation separable (two 1-D passes) rather than O(r²).
 */

import type { Point } from "./types";

/** An 8-bit coverage mask the size of the image. 0 = outside, 255 = fully inside. */
export type Mask = { width: number; height: number; data: Uint8ClampedArray };

export type Bounds = { x: number; y: number; w: number; h: number };

/* ---------------------------------------------------------------------------
   Basics
--------------------------------------------------------------------------- */

function assertSize(w: number, h: number) {
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 0 || h < 0) {
    throw new Error(`selection: bad mask size ${w}x${h}`);
  }
}

/** Both arguments must describe the same pixel grid or the loops below read past the end. */
function assertSameSize(
  a: { width: number; height: number },
  b: { width: number; height: number },
  what: string,
) {
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error(
      `selection: ${what} size mismatch — ${a.width}x${a.height} vs ${b.width}x${b.height}`,
    );
  }
}

export function createMask(width: number, height: number, fill = 0): Mask {
  assertSize(width, height);
  const w = width | 0;
  const h = height | 0;
  const data = new Uint8ClampedArray(w * h);
  if (fill !== 0) data.fill(clamp255(fill));
  return { width: w, height: h, data };
}

export function cloneMask(m: Mask): Mask {
  return { width: m.width, height: m.height, data: new Uint8ClampedArray(m.data) };
}

function clamp255(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

/** Tight box around everything non-zero; null when the mask is empty. */
export function maskBounds(m: Mask): Bounds | null {
  const { width: w, height: h, data } = m;
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    // Scan the row first; most rows of a typical selection are entirely empty.
    let rowMin = -1;
    let rowMax = -1;
    for (let x = 0; x < w; x++) {
      if (data[row + x] !== 0) {
        if (rowMin < 0) rowMin = x;
        rowMax = x;
      }
    }
    if (rowMin < 0) continue;
    if (y < minY) minY = y;
    maxY = y;
    if (rowMin < minX) minX = rowMin;
    if (rowMax > maxX) maxX = rowMax;
  }
  if (maxX < 0) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

/** Sum of coverage divided by 255 — i.e. the selection's area in whole pixels. */
export function maskArea(m: Mask): number {
  const d = m.data;
  const n = d.length;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += d[i];
  return sum / 255;
}

export function isEmpty(m: Mask): boolean {
  const d = m.data;
  const n = d.length;
  for (let i = 0; i < n; i++) if (d[i] !== 0) return false;
  return true;
}

/* ---------------------------------------------------------------------------
   Combining

   Coverage is treated as a fuzzy membership value, so the set operations are
   the usual fuzzy ones: add = max, intersect = min, subtract = a - b. Max/min
   rather than saturating addition, because adding two overlapping feathered
   edges together would make the overlap *harder* than either input, which is
   never what someone shift-dragging a second ellipse expects.
--------------------------------------------------------------------------- */

export type CombineMode = "replace" | "add" | "subtract" | "intersect";

export function combine(base: Mask, next: Mask, mode: CombineMode): Mask {
  assertSameSize(base, next, "combine");
  if (mode === "replace") return cloneMask(next);

  const out = createMask(base.width, base.height);
  const a = base.data;
  const b = next.data;
  const o = out.data;
  const n = a.length;

  if (mode === "add") {
    for (let i = 0; i < n; i++) o[i] = a[i] > b[i] ? a[i] : b[i];
  } else if (mode === "intersect") {
    for (let i = 0; i < n; i++) o[i] = a[i] < b[i] ? a[i] : b[i];
  } else {
    for (let i = 0; i < n; i++) {
      const v = a[i] - b[i];
      o[i] = v > 0 ? v : 0;
    }
  }
  return out;
}

export function invert(m: Mask): Mask {
  const out = createMask(m.width, m.height);
  const s = m.data;
  const o = out.data;
  const n = s.length;
  for (let i = 0; i < n; i++) o[i] = 255 - s[i];
  return out;
}

/* ---------------------------------------------------------------------------
   Shapes

   All three rasterise from a signed distance to the boundary: coverage is
   0.5 - d clamped to 0..1, which is a one-pixel-wide linear ramp centred on
   the true edge. It is cheap, it is stable under animation, and it means a
   rectangle's area comes out right to a fraction of a pixel.
--------------------------------------------------------------------------- */

function coverageFromDistance(d: number): number {
  // d is in pixels, negative inside. Half a pixel either side of the edge.
  const c = 0.5 - d;
  return c <= 0 ? 0 : c >= 1 ? 255 : c * 255;
}

/** Shapes only ever touch their own bounding box; clip it so a small shape on a big canvas is cheap. */
function clipBox(w: number, h: number, r: Bounds, pad: number) {
  const x0 = Math.max(0, Math.floor(r.x - pad));
  const y0 = Math.max(0, Math.floor(r.y - pad));
  const x1 = Math.min(w - 1, Math.ceil(r.x + r.w + pad));
  const y1 = Math.min(h - 1, Math.ceil(r.y + r.h + pad));
  return { x0, y0, x1, y1 };
}

export function rectMask(w: number, h: number, r: Bounds, radius = 0): Mask {
  const out = createMask(w, h);
  if (r.w <= 0 || r.h <= 0) return out;

  const halfW = r.w / 2;
  const halfH = r.h / 2;
  const cx = r.x + halfW;
  const cy = r.y + halfH;
  const rad = Math.max(0, Math.min(radius, Math.min(halfW, halfH)));
  const ex = halfW - rad;
  const ey = halfH - rad;

  const { x0, y0, x1, y1 } = clipBox(w, h, r, 2);
  const d = out.data;
  for (let y = y0; y <= y1; y++) {
    const row = y * w;
    const py = Math.abs(y + 0.5 - cy) - ey;
    const pyPos = py > 0 ? py : 0;
    for (let x = x0; x <= x1; x++) {
      const px = Math.abs(x + 0.5 - cx) - ex;
      const pxPos = px > 0 ? px : 0;
      // Rounded-box SDF: distance to the inset box, minus the corner radius.
      const outer = Math.sqrt(pxPos * pxPos + pyPos * pyPos);
      const inner = Math.min(Math.max(px, py), 0);
      d[row + x] = coverageFromDistance(outer + inner - rad);
    }
  }
  return out;
}

export function ellipseMask(w: number, h: number, r: Bounds): Mask {
  const out = createMask(w, h);
  if (r.w <= 0 || r.h <= 0) return out;

  const a = r.w / 2;
  const b = r.h / 2;
  const cx = r.x + a;
  const cy = r.y + b;
  const a2 = a * a;
  const b2 = b * b;
  const minR = Math.min(a, b);

  const { x0, y0, x1, y1 } = clipBox(w, h, r, 2);
  const d = out.data;
  for (let y = y0; y <= y1; y++) {
    const row = y * w;
    const py = y + 0.5 - cy;
    const yb = py / b;
    const yb2 = py / b2;
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5 - cx;
      const xa = px / a;
      const xa2 = px / a2;
      // Approximate ellipse SDF (exact on the axes, within a few % elsewhere);
      // the exact one needs a quartic root per pixel and buys nothing visible.
      const k1 = Math.sqrt(xa * xa + yb * yb);
      const k2 = Math.sqrt(xa2 * xa2 + yb2 * yb2);
      const dist = k2 === 0 ? -minR : (k1 * (k1 - 1)) / k2;
      d[row + x] = coverageFromDistance(dist);
    }
  }
  return out;
}

/**
 * Closed polygon, even-odd fill, antialiased.
 *
 * Coverage comes from exact horizontal span overlap on SUBSAMPLES scanlines
 * per pixel row: exact in x, 4x supersampled in y. That is far cheaper than
 * 4x4 supersampling and visually indistinguishable on anything but a
 * near-horizontal edge.
 */
export function polygonMask(w: number, h: number, points: Point[]): Mask {
  const out = createMask(w, h);
  const n = points.length;
  if (n < 3) return out;

  const SUB = 4;
  const inv = 1 / SUB;

  // Flatten the vertices once — an array of objects is death in the inner loop.
  const vx = new Float64Array(n);
  const vy = new Float64Array(n);
  let minY = Infinity;
  let maxY = -Infinity;
  let minX = Infinity;
  let maxX = -Infinity;
  for (let i = 0; i < n; i++) {
    const p = points[i];
    vx[i] = p.x;
    vy[i] = p.y;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
  }

  const y0 = Math.max(0, Math.floor(minY));
  const y1 = Math.min(h - 1, Math.ceil(maxY));
  const x0 = Math.max(0, Math.floor(minX));
  const x1 = Math.min(w - 1, Math.ceil(maxX));
  if (y1 < y0 || x1 < x0) return out;

  const acc = new Float32Array(w);
  const xs = new Float64Array(n);
  const d = out.data;

  for (let y = y0; y <= y1; y++) {
    acc.fill(0, x0, x1 + 1);
    let any = false;

    for (let s = 0; s < SUB; s++) {
      const sy = y + (s + 0.5) * inv;
      let count = 0;
      let j = n - 1;
      for (let i = 0; i < n; i++) {
        const yi = vy[i];
        const yj = vy[j];
        // Half-open comparison, so a vertex exactly on the scanline counts once.
        if (yi <= sy !== yj <= sy) {
          xs[count++] = vx[i] + ((sy - yi) * (vx[j] - vx[i])) / (yj - yi);
        }
        j = i;
      }
      if (count < 2) continue;

      // Insertion sort: `count` is a handful even on complex polygons.
      for (let i = 1; i < count; i++) {
        const v = xs[i];
        let k = i - 1;
        while (k >= 0 && xs[k] > v) {
          xs[k + 1] = xs[k];
          k--;
        }
        xs[k + 1] = v;
      }

      for (let i = 0; i + 1 < count; i += 2) {
        if (addSpan(acc, xs[i], xs[i + 1], inv, w)) any = true;
      }
    }

    if (!any) continue;
    const row = y * w;
    for (let x = x0; x <= x1; x++) {
      const v = acc[x];
      if (v > 0) d[row + x] = v >= 1 ? 255 : v * 255;
    }
  }
  return out;
}

/** Add `weight` coverage to the half-open span [xa, xb), splitting the two partial end pixels. */
function addSpan(acc: Float32Array, xa: number, xb: number, weight: number, w: number): boolean {
  let a = xa < 0 ? 0 : xa;
  const b = xb > w ? w : xb;
  if (b <= a) return false;
  const i0 = Math.floor(a);
  const i1 = Math.floor(b);
  if (i0 === i1) {
    acc[i0] += (b - a) * weight;
    return true;
  }
  acc[i0] += (i0 + 1 - a) * weight;
  for (let i = i0 + 1; i < i1; i++) acc[i] += weight;
  if (i1 < w) acc[i1] += (b - i1) * weight;
  a = b;
  return true;
}

/* ---------------------------------------------------------------------------
   Colour selection

   Distance uses the "redmean" approximation of CIE76 rather than raw RGB
   Euclidean. Plain RGB distance treats a green step as being worth as much as
   a blue one, which it visibly is not: skin and sky — both low-chroma ramps —
   either select far too much or break into blotches. Redmean costs one extra
   multiply and behaves.
--------------------------------------------------------------------------- */

/** 0..255-ish perceptual distance between two sRGB colours. */
function colorDistance(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number) {
  const rm = (r1 + r2) * 0.5;
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  const sum =
    (2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db;
  return Math.sqrt(sum) / 3; // /3 normalises the 0..765 range back onto 0..255
}

/** Map a 0..100 tolerance onto the distance scale, and give the last fifth of it a soft ramp. */
function toleranceBand(tolerance: number) {
  const thr = (Math.max(0, Math.min(100, tolerance)) / 100) * 255;
  const soft = thr * 0.2;
  return { thr, soft, hard: thr - soft };
}

function bandCoverage(dist: number, thr: number, hard: number, soft: number): number {
  if (dist <= hard) return 255;
  if (dist >= thr) return 0;
  return ((thr - dist) / soft) * 255;
}

export type WandOptions = { tolerance?: number; contiguous?: boolean; sampleRadius?: number };

/**
 * Flood-fill by colour similarity from a seed pixel.
 *
 * The fill is a scanline span fill driven by an explicit stack. A recursive
 * four-way fill overflows the JS stack somewhere around a few hundred thousand
 * pixels, which a sky in a 12 MP photo passes immediately.
 */
export function magicWand(image: ImageData, seed: Point, opts: WandOptions = {}): Mask {
  const w = image.width;
  const h = image.height;
  const src = image.data;
  const out = createMask(w, h);

  const sx = Math.round(seed.x);
  const sy = Math.round(seed.y);
  if (sx < 0 || sy < 0 || sx >= w || sy >= h) {
    throw new Error(`selection: magicWand seed (${seed.x}, ${seed.y}) is outside the ${w}x${h} image`);
  }

  const tolerance = opts.tolerance ?? 32;
  const contiguous = opts.contiguous ?? true;
  const sampleRadius = Math.max(0, Math.round(opts.sampleRadius ?? 0));
  const { thr, soft, hard } = toleranceBand(tolerance);

  // Average the seed over a small patch, so one hot pixel or one JPEG artefact
  // does not get to define what the whole selection is made of.
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let count = 0;
  for (let y = sy - sampleRadius; y <= sy + sampleRadius; y++) {
    if (y < 0 || y >= h) continue;
    for (let x = sx - sampleRadius; x <= sx + sampleRadius; x++) {
      if (x < 0 || x >= w) continue;
      const i = (y * w + x) * 4;
      sr += src[i];
      sg += src[i + 1];
      sb += src[i + 2];
      count++;
    }
  }
  sr /= count;
  sg /= count;
  sb /= count;

  const dst = out.data;

  if (!contiguous) {
    // Whole image: no connectivity, just a threshold on every pixel.
    const n = w * h;
    for (let p = 0, i = 0; p < n; p++, i += 4) {
      const d = colorDistance(src[i], src[i + 1], src[i + 2], sr, sg, sb);
      if (d < thr) dst[p] = bandCoverage(d, thr, hard, soft);
    }
    return out;
  }

  // `visited` has to be separate from the mask: a soft-edge pixel can legitimately
  // end up with coverage 0 and must still not be re-tested forever.
  const visited = new Uint8Array(w * h);

  // Span stack, four ints per entry: x1, x2, y, dy.
  let cap = 4096;
  let stack = new Int32Array(cap);
  let sp = 0;
  const push = (x1: number, x2: number, y: number, dy: number) => {
    if (sp + 4 > cap) {
      cap *= 2;
      const bigger = new Int32Array(cap);
      bigger.set(stack);
      stack = bigger;
    }
    stack[sp++] = x1;
    stack[sp++] = x2;
    stack[sp++] = y;
    stack[sp++] = dy;
  };

  const inside = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= w || y >= h) return false;
    const p = y * w + x;
    if (visited[p]) return false;
    const i = p * 4;
    return colorDistance(src[i], src[i + 1], src[i + 2], sr, sg, sb) < thr;
  };

  const set = (x: number, y: number) => {
    const p = y * w + x;
    visited[p] = 1;
    const i = p * 4;
    dst[p] = bandCoverage(
      colorDistance(src[i], src[i + 1], src[i + 2], sr, sg, sb),
      thr,
      hard,
      soft,
    );
  };

  if (inside(sx, sy)) {
    push(sx, sx, sy, 1);
    push(sx, sx, sy - 1, -1);
  } else if (sampleRadius > 0) {
    // The patch average disagrees with the clicked pixel itself: the user hit a
    // hot pixel or a compression artefact. That is exactly the case sampleRadius
    // exists for, so honour the click and grow out of its neighbours instead.
    const p = sy * w + sx;
    visited[p] = 1;
    dst[p] = 255;
    push(sx - 1, sx + 1, sy, 1);
    push(sx - 1, sx + 1, sy - 1, -1);
  } else {
    return out;
  }

  while (sp > 0) {
    const dy = stack[--sp];
    const y = stack[--sp];
    const x2 = stack[--sp];
    let x1 = stack[--sp];
    let x = x1;

    if (inside(x, y)) {
      while (inside(x - 1, y)) {
        set(x - 1, y);
        x--;
      }
      if (x < x1) push(x, x1 - 1, y - dy, -dy);
    }
    while (x1 <= x2) {
      while (inside(x1, y)) {
        set(x1, y);
        x1++;
      }
      if (x1 > x) push(x, x1 - 1, y + dy, dy);
      if (x1 - 1 > x2) push(x2 + 1, x1 - 1, y - dy, -dy);
      x1++;
      while (x1 < x2 && !inside(x1, y)) x1++;
      x = x1;
    }
  }

  return out;
}

/** Select everything matching a colour anywhere in the image. */
export function colorRange(
  image: ImageData,
  target: { r: number; g: number; b: number },
  tolerance: number,
): Mask {
  const w = image.width;
  const h = image.height;
  const src = image.data;
  const out = createMask(w, h);
  const dst = out.data;
  const { thr, soft, hard } = toleranceBand(tolerance);
  const { r, g, b } = target;

  const n = w * h;
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const d = colorDistance(src[i], src[i + 1], src[i + 2], r, g, b);
    if (d < thr) dst[p] = bandCoverage(d, thr, hard, soft);
  }
  return out;
}

/* ---------------------------------------------------------------------------
   Reshaping

   Feather, grow and shrink are all separable: one pass across the rows, one
   down the columns. A 2-D kernel at radius 40 is 6561 reads per pixel, which
   on 12 MP is simply not a thing you can do. Separable is 2 reads per pixel
   per pass regardless of radius.
--------------------------------------------------------------------------- */

const BOX_PASSES = 3; // three box blurs ≈ a Gaussian, by the central limit theorem

function boxBlurH(src: Uint8ClampedArray, dst: Uint8ClampedArray, w: number, h: number, r: number) {
  const win = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    // Prime the running sum with the clamped left edge, so the border does not fade out.
    let sum = 0;
    for (let i = -r; i <= r; i++) sum += src[row + (i < 0 ? 0 : i >= w ? w - 1 : i)];
    for (let x = 0; x < w; x++) {
      dst[row + x] = sum / win;
      const add = x + r + 1;
      const sub = x - r;
      sum += src[row + (add >= w ? w - 1 : add)] - src[row + (sub < 0 ? 0 : sub)];
    }
  }
}

/**
 * The vertical pass walks a strip of columns at a time rather than one column
 * top-to-bottom. One column of a 4000-wide image touches a different cache line
 * on every read; a strip reuses each line for all 128 of its columns, which on
 * 12 MP is worth roughly a factor of three.
 */
function boxBlurV(src: Uint8ClampedArray, dst: Uint8ClampedArray, w: number, h: number, r: number) {
  const win = 2 * r + 1;
  const BLOCK = 128;
  const sums = new Int32Array(Math.min(BLOCK, w));
  for (let x0 = 0; x0 < w; x0 += BLOCK) {
    const x1 = Math.min(x0 + BLOCK, w);
    const n = x1 - x0;
    sums.fill(0, 0, n);
    for (let i = -r; i <= r; i++) {
      const row = (i < 0 ? 0 : i >= h ? h - 1 : i) * w + x0;
      for (let k = 0; k < n; k++) sums[k] += src[row + k];
    }
    for (let y = 0; y < h; y++) {
      const drow = y * w + x0;
      for (let k = 0; k < n; k++) dst[drow + k] = sums[k] / win;
      const add = y + r + 1;
      const sub = y - r;
      const addRow = (add >= h ? h - 1 : add) * w + x0;
      const subRow = (sub < 0 ? 0 : sub) * w + x0;
      for (let k = 0; k < n; k++) sums[k] += src[addRow + k] - src[subRow + k];
    }
  }
}

export function feather(m: Mask, radius: number): Mask {
  const r = Math.round(radius);
  if (!(r > 0)) return cloneMask(m); // feather(0) is a no-op, by definition

  const { width: w, height: h } = m;
  const a = new Uint8ClampedArray(m.data);
  const b = new Uint8ClampedArray(w * h);
  // Each box pass has radius r/passes so the total support stays ~r either side.
  const sub = Math.max(1, Math.round(r / BOX_PASSES));
  for (let p = 0; p < BOX_PASSES; p++) {
    boxBlurH(a, b, w, h, sub);
    boxBlurV(b, a, w, h, sub);
  }
  return { width: w, height: h, data: a };
}

/**
 * van Herk / Gil-Werman running extremum: three comparisons per pixel for any
 * window size, instead of rescanning a 2r+1 window at every step.
 *
 * Works on a line of `n` values with stride `stride`, writing back with the
 * same layout. `pad` is what lies outside the image: 0 for dilate (nothing to
 * grow from) and 255 for erode (so a selection is not eaten away at the canvas
 * edge, which is what people expect from "contract").
 */
function morphLine(
  src: Uint8ClampedArray,
  dst: Uint8ClampedArray,
  base: number,
  stride: number,
  n: number,
  r: number,
  isMax: boolean,
  pad: number,
  g: Uint8ClampedArray,
  hh: Uint8ClampedArray,
) {
  const k = 2 * r + 1;
  const N = n + 2 * r;
  const M = Math.ceil(N / k) * k;

  // b[j] = src[j - r], padded either side.
  for (let j = 0; j < M; j++) {
    const s = j - r;
    g[j] = s >= 0 && s < n ? src[base + s * stride] : pad;
  }

  for (let blockStart = 0; blockStart < M; blockStart += k) {
    const end = blockStart + k;
    // prefix extremum inside the block, written over g in place is not safe — use hh for suffix
    let acc = g[blockStart];
    for (let j = blockStart + 1; j < end; j++) {
      const v = g[j];
      acc = isMax ? (v > acc ? v : acc) : v < acc ? v : acc;
      hh[j] = acc; // hh temporarily holds the prefix
    }
    hh[blockStart] = g[blockStart];
  }
  // suffix extremum, back into g
  for (let blockStart = 0; blockStart < M; blockStart += k) {
    const end = blockStart + k;
    let acc = g[end - 1];
    for (let j = end - 2; j >= blockStart; j--) {
      const v = g[j];
      acc = isMax ? (v > acc ? v : acc) : v < acc ? v : acc;
      g[j] = acc;
    }
    // g[end - 1] is already its own suffix extremum.
  }

  for (let i = 0; i < n; i++) {
    const p = hh[i + k - 1];
    const s = g[i];
    dst[base + i * stride] = isMax ? (p > s ? p : s) : p < s ? p : s;
  }
}

function morphology(m: Mask, px: number, isMax: boolean): Mask {
  const r = Math.round(px);
  if (!(r > 0)) return cloneMask(m);

  const { width: w, height: h } = m;
  const pad = isMax ? 0 : 255;
  const tmp = new Uint8ClampedArray(w * h);
  const out = new Uint8ClampedArray(w * h);

  const maxLen = Math.max(w, h);
  const scratch = Math.ceil((maxLen + 2 * r) / (2 * r + 1)) * (2 * r + 1) + 1;
  const g = new Uint8ClampedArray(scratch);
  const hh = new Uint8ClampedArray(scratch);

  for (let y = 0; y < h; y++) morphLine(m.data, tmp, y * w, 1, w, r, isMax, pad, g, hh);
  for (let x = 0; x < w; x++) morphLine(tmp, out, x, w, h, r, isMax, pad, g, hh);

  return { width: w, height: h, data: out };
}

/**
 * Dilate. The structuring element is a square, not a disc — deliberately: a
 * square is separable and a disc is not, and at the radii people actually use
 * for "expand selection" (1-10 px) the difference is a rounded corner nobody
 * sees. Feather afterwards if you want the corner back.
 */
export function grow(m: Mask, px: number): Mask {
  return morphology(m, px, true);
}

/** Erode. Same square element; the canvas border counts as inside, so a full-frame mask stays full. */
export function shrink(m: Mask, px: number): Mask {
  return morphology(m, px, false);
}

/* ---------------------------------------------------------------------------
   Edge refinement

   This is a cleanup pass, not a matting algorithm. A wand selection follows
   colour, so its boundary wobbles a pixel or two around the real object edge.
   refineEdge finds the strongest image gradient within `radius` of the current
   boundary, along the boundary normal, and snaps the mask onto it. Predictable
   and bounded: it can move an edge by at most `radius`, and it leaves a pixel
   alone when there is no gradient worth snapping to.
--------------------------------------------------------------------------- */

const MIN_GRADIENT = 24; // below this there is no edge, only noise

export function refineEdge(m: Mask, image: ImageData, radius = 2): Mask {
  assertSameSize(m, image, "refineEdge");
  const r = Math.max(1, Math.round(radius));
  const { width: w, height: h } = m;
  const src = image.data;
  const mask = m.data;
  const out = new Uint8ClampedArray(mask);

  // Sobel magnitude on luma, as one byte per pixel.
  const grad = new Uint8ClampedArray(w * h);
  const luma = new Uint8ClampedArray(w * h);
  const n = w * h;
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    luma[p] = 0.299 * src[i] + 0.587 * src[i + 1] + 0.114 * src[i + 2];
  }
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const p = row + x;
      const tl = luma[p - w - 1];
      const tc = luma[p - w];
      const tr = luma[p - w + 1];
      const ml = luma[p - 1];
      const mr = luma[p + 1];
      const bl = luma[p + w - 1];
      const bc = luma[p + w];
      const br = luma[p + w + 1];
      const gx = tr + 2 * mr + br - (tl + 2 * ml + bl);
      const gy = bl + 2 * bc + br - (tl + 2 * tc + tr);
      grad[p] = Math.sqrt(gx * gx + gy * gy) * 0.25;
    }
  }

  // Only the band within r of the current boundary is a candidate. This is
  // O(perimeter * r), not O(area * r), which is why refineEdge is cheap.
  const wide = grow(m, r).data;
  const tight = shrink(m, r).data;

  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const p = row + x;
      if (wide[p] === 0 || tight[p] === 255) continue;

      // Outward normal: the mask falls off going out, so negate its gradient.
      const mx = mask[p + 1] - mask[p - 1];
      const my = mask[p + w] - mask[p - w];
      const len = Math.sqrt(mx * mx + my * my);
      if (len < 1) continue;
      const nx = -mx / len;
      const ny = -my / len;

      let bestT = 0;
      let bestG = -1;
      for (let t = -r; t <= r; t++) {
        const qx = Math.round(x + nx * t);
        const qy = Math.round(y + ny * t);
        if (qx < 0 || qy < 0 || qx >= w || qy >= h) continue;
        const gv = grad[qy * w + qx];
        if (gv > bestG) {
          bestG = gv;
          bestT = t;
        }
      }
      if (bestG < MIN_GRADIENT) continue; // nothing to snap to; leave it be

      // The real boundary sits bestT pixels outward of here, so this pixel is
      // inside by that much. One pixel of ramp keeps the result antialiased.
      const cov = bestT + 0.5;
      out[p] = cov <= 0 ? 0 : cov >= 1 ? 255 : cov * 255;
    }
  }

  return { width: w, height: h, data: out };
}

/* ---------------------------------------------------------------------------
   Application
--------------------------------------------------------------------------- */

/**
 * Apply a mask as the alpha channel, for cut-outs. Existing alpha is
 * multiplied rather than replaced, so cutting out of an already-transparent
 * PNG does not resurrect its transparent pixels.
 */
export function applyAsAlpha(image: ImageData, m: Mask): void {
  assertSameSize(image, m, "applyAsAlpha");
  const d = image.data;
  const mv = m.data;
  const n = mv.length;
  for (let p = 0, i = 3; p < n; p++, i += 4) {
    d[i] = (d[i] * mv[p]) / 255;
  }
}

/**
 * Blend `edited` over `base` wherever the mask covers — how a masked
 * adjustment lands. `base` is modified in place: the caller already has the
 * full-size edited copy, and allocating a third one is the difference between
 * a responsive slider and a stuttering one.
 */
export function composite(base: ImageData, edited: ImageData, m: Mask): void {
  assertSameSize(base, edited, "composite");
  assertSameSize(base, m, "composite mask");
  const b = base.data;
  const e = edited.data;
  const mv = m.data;
  const n = mv.length;
  for (let p = 0, i = 0; p < n; p++, i += 4) {
    const a = mv[p];
    if (a === 0) continue;
    if (a === 255) {
      b[i] = e[i];
      b[i + 1] = e[i + 1];
      b[i + 2] = e[i + 2];
      b[i + 3] = e[i + 3];
      continue;
    }
    const f = a / 255;
    const g = 1 - f;
    b[i] = b[i] * g + e[i] * f;
    b[i + 1] = b[i + 1] * g + e[i + 1] * f;
    b[i + 2] = b[i + 2] * g + e[i + 2] * f;
    b[i + 3] = b[i + 3] * g + e[i + 3] * f;
  }
}

/* ---------------------------------------------------------------------------
   Outline

   Marching squares over the mask, one closed loop per connected boundary, in
   pixel coordinates. The sample grid is padded by one cell of zeroes all round
   so that a selection touching the canvas edge still produces a closed loop
   rather than an open arc the ants cannot march along.

   Collinear points are dropped on the way out, so a straight edge costs two
   points rather than one per pixel. Corners come back chamfered — a hard
   rectangle yields eight points, not four — because the contour crosses the
   two cell edges either side of the corner pixel. That is inherent to sampling
   at pixel centres, it is half a pixel deep, and squaring it off again would
   mean special-casing shapes. Left as it is.
--------------------------------------------------------------------------- */

/* Each case lists directed segments as (fromEdge, toEdge) with the selected
   side on the left. Edge codes: 0 = top, 1 = right, 2 = bottom, 3 = left. */
const MS_SEGMENTS: ReadonlyArray<ReadonlyArray<number>> = [
  [], // 0
  [3, 0], // 1  TL
  [0, 1], // 2  TR
  [3, 1], // 3  top half
  [1, 2], // 4  BR
  [], // 5  saddle, resolved at runtime
  [0, 2], // 6  right half
  [3, 2], // 7  all but BL
  [2, 3], // 8  BL
  [2, 0], // 9  left half
  [], // 10 saddle, resolved at runtime
  [2, 1], // 11 all but BR
  [1, 3], // 12 bottom half
  [1, 0], // 13 all but TR
  [0, 3], // 14 all but TL
  [], // 15
];

export function outline(m: Mask, threshold = 128): Point[][] {
  const w = m.width;
  const h = m.height;
  if (w === 0 || h === 0) return [];

  const data = m.data;
  const gw = w + 2;
  const gh = h + 2;

  // Sample value at grid coordinate (sx, sy); outside the image reads as 0.
  const sample = (sx: number, sy: number): number => {
    const x = sx - 1;
    const y = sy - 1;
    if (x < 0 || y < 0 || x >= w || y >= h) return 0;
    return data[y * w + x];
  };

  // Edge ids: horizontal edge (sx,sy) = (sy*gw+sx)*2, vertical = +1.
  const next = new Int32Array(gw * gh * 2).fill(-1);

  const link = (from: number, to: number) => {
    next[from] = to;
  };

  for (let sy = 0; sy < gh - 1; sy++) {
    for (let sx = 0; sx < gw - 1; sx++) {
      const va = sample(sx, sy);
      const vb = sample(sx + 1, sy);
      const vc = sample(sx + 1, sy + 1);
      const vd = sample(sx, sy + 1);
      const idx =
        (va >= threshold ? 1 : 0) |
        (vb >= threshold ? 2 : 0) |
        (vc >= threshold ? 4 : 0) |
        (vd >= threshold ? 8 : 0);
      if (idx === 0 || idx === 15) continue;

      const top = (sy * gw + sx) * 2;
      const right = (sy * gw + sx + 1) * 2 + 1;
      const bottom = ((sy + 1) * gw + sx) * 2;
      const left = (sy * gw + sx) * 2 + 1;
      const edgeId = (code: number) =>
        code === 0 ? top : code === 1 ? right : code === 2 ? bottom : left;

      if (idx === 5 || idx === 10) {
        // Saddle: the centre decides which pair of corners is connected.
        const centreIn = (va + vb + vc + vd) / 4 >= threshold;
        if (idx === 5) {
          if (centreIn) {
            link(edgeId(1), edgeId(0));
            link(edgeId(3), edgeId(2));
          } else {
            link(edgeId(3), edgeId(0));
            link(edgeId(1), edgeId(2));
          }
        } else if (centreIn) {
          link(edgeId(0), edgeId(3));
          link(edgeId(2), edgeId(1));
        } else {
          link(edgeId(0), edgeId(1));
          link(edgeId(2), edgeId(3));
        }
        continue;
      }

      const seg = MS_SEGMENTS[idx];
      link(edgeId(seg[0]), edgeId(seg[1]));
    }
  }

  // Where on its edge does the contour cross? Linear interpolation on the two
  // samples, which is what makes a feathered mask's outline smooth.
  const pointAt = (id: number, outPoint: { x: number; y: number }) => {
    const cell = id >> 1;
    const vertical = (id & 1) === 1;
    const sx = cell % gw;
    const sy = (cell / gw) | 0;
    const v0 = sample(sx, sy);
    const v1 = vertical ? sample(sx, sy + 1) : sample(sx + 1, sy);
    let t = v1 === v0 ? 0.5 : (threshold - v0) / (v1 - v0);
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    // Two offsets at once: -1 for the ring of padding cells, and +0.5 because
    // samples sit at pixel centres while canvas coordinates count pixel
    // corners. Without the half, every outline is drawn half a pixel up-left.
    if (vertical) {
      outPoint.x = sx - 0.5;
      outPoint.y = sy - 0.5 + t;
    } else {
      outPoint.x = sx - 0.5 + t;
      outPoint.y = sy - 0.5;
    }
  };

  const loops: Point[][] = [];
  const scratch = { x: 0, y: 0 };
  const total = next.length;

  for (let start = 0; start < total; start++) {
    if (next[start] < 0) continue;
    const loop: Point[] = [];
    let id = start;
    while (id >= 0 && next[id] >= 0) {
      pointAt(id, scratch);
      loop.push({ x: scratch.x, y: scratch.y });
      const nxt = next[id];
      next[id] = -1; // consume, so each edge is walked once
      id = nxt;
    }
    const simplified = dropCollinear(loop);
    if (simplified.length >= 3) loops.push(simplified);
  }

  return loops;
}

/** Remove points that lie on the straight line between their neighbours (closed loop). */
function dropCollinear(loop: Point[]): Point[] {
  const n = loop.length;
  if (n < 3) return loop;
  const out: Point[] = [];
  for (let i = 0; i < n; i++) {
    const prev = loop[(i - 1 + n) % n];
    const cur = loop[i];
    const nxt = loop[(i + 1) % n];
    const ax = cur.x - prev.x;
    const ay = cur.y - prev.y;
    const bx = nxt.x - cur.x;
    const by = nxt.y - cur.y;
    if (Math.abs(ax * by - ay * bx) > 1e-6) out.push(cur);
  }
  return out.length >= 3 ? out : loop;
}
