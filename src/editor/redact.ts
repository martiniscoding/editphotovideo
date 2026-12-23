/**
 * Destructive redaction: taking information out of a photo for good.
 *
 * The whole point of this module is in the word *destructive*. A redaction
 * that draws a black box on top of the picture is not a redaction — it is a
 * sticker, and the pixels underneath are still in the file. Everything here
 * overwrites the source pixels in place, inside an `ImageData` that is then
 * re-encoded. There is no layer, no alpha compositing, no "original" kept
 * anywhere to be recovered.
 *
 * Three ways to hide, and they are NOT equivalent:
 *
 *  - `fill`     — every pixel in the region becomes one flat colour. Nothing
 *                 survives. This is the only one that is unconditionally safe.
 *  - `pixelate` — each block becomes the average of the block. That is heavy
 *                 information loss, but the surviving grid of averages is a
 *                 low-resolution version of what was there. Against a small
 *                 alphabet — digits, number plates, short words — an attacker
 *                 can render candidates, pixelate them the same way and
 *                 compare. That attack is public and old.
 *  - `blur`     — a box blur, repeated, so it is near-Gaussian. Same caveat,
 *                 and more so at small radii: blurring is a convolution, and
 *                 convolutions can be attacked by search.
 *
 * So the module also measures what it left behind (`residual`) rather than
 * guessing from the picture's content. A caller can show a person the real
 * number — how many distinct tones are still inside the area it just hid —
 * instead of a reassuring tick.
 *
 * Masks are hard-edged on purpose. A feathered edge blends redacted pixels
 * with untouched ones, which puts a little of the original back along the
 * boundary; the alpha mask is thresholded so a pixel is either overwritten or
 * untouched, never a mixture.
 */

export type RedactMode = "pixelate" | "blur" | "fill";
export type RegionKind = "rect" | "ellipse" | "brush";

export type Point = { x: number; y: number };

export type Region = {
  id: string;
  kind: RegionKind;
  /** Bounding box, in image pixels. Unused by `brush`, which uses `points`. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** `brush` only: the stroke, in image pixels. */
  points: Point[];
  /** `brush` only: stroke width in image pixels. */
  stroke: number;
  mode: RedactMode;
  /** `pixelate`: block size in px. `blur`: radius in px. `fill`: ignored. */
  strength: number;
  /** `fill` only: the flat colour, as #rrggbb. */
  fill: string;
};

export type Box = { x: number; y: number; w: number; h: number };

export const MIN_BLOCK = 2;
export const MIN_RADIUS = 1;

/* ------------------------------------------------------------- geometry ---- */

/** The axis-aligned box a region covers, in image pixels. Always positive. */
export function regionBox(r: Region): Box {
  if (r.kind === "brush") {
    if (r.points.length === 0) return { x: 0, y: 0, w: 0, h: 0 };
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of r.points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    const pad = r.stroke / 2 + 1;
    return { x: minX - pad, y: minY - pad, w: maxX - minX + pad * 2, h: maxY - minY + pad * 2 };
  }
  const x = Math.min(r.x, r.x + r.w);
  const y = Math.min(r.y, r.y + r.h);
  return { x, y, w: Math.abs(r.w), h: Math.abs(r.h) };
}

/** The same region measured in a different pixel space — a scaled preview. */
export function scaleRegion(r: Region, s: number): Region {
  return {
    ...r,
    x: r.x * s,
    y: r.y * s,
    w: r.w * s,
    h: r.h * s,
    points: r.points.map((p) => ({ x: p.x * s, y: p.y * s })),
    stroke: Math.max(1, r.stroke * s),
    strength:
      r.mode === "pixelate"
        ? Math.max(MIN_BLOCK, Math.round(r.strength * s))
        : Math.max(MIN_RADIUS, Math.round(r.strength * s)),
  };
}

function clampBox(b: Box, w: number, h: number): Box {
  const x0 = Math.max(0, Math.floor(b.x));
  const y0 = Math.max(0, Math.floor(b.y));
  const x1 = Math.min(w, Math.ceil(b.x + b.w));
  const y1 = Math.min(h, Math.ceil(b.y + b.h));
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}

/* ----------------------------------------------------------------- mask ---- */

/**
 * A 1-byte-per-pixel coverage mask for the region, sized to `box`.
 *
 * Drawn with the 2D canvas so an ellipse and a round-capped brush stroke cost
 * no geometry code of our own, then thresholded at half alpha so the result is
 * strictly binary: see the note about feathered edges at the top of the file.
 */
export function regionMask(r: Region, box: Box): Uint8Array {
  const mask = new Uint8Array(box.w * box.h);
  if (box.w <= 0 || box.h <= 0) return mask;

  const c = document.createElement("canvas");
  c.width = box.w;
  c.height = box.h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("This browser would not give us a canvas to draw on.");

  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = "#ffffff";

  if (r.kind === "brush") {
    ctx.lineWidth = Math.max(1, r.stroke);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    if (r.points.length === 1) {
      const p = r.points[0];
      ctx.beginPath();
      ctx.arc(p.x - box.x, p.y - box.y, Math.max(0.5, r.stroke / 2), 0, Math.PI * 2);
      ctx.fill();
    } else if (r.points.length > 1) {
      ctx.beginPath();
      ctx.moveTo(r.points[0].x - box.x, r.points[0].y - box.y);
      for (let i = 1; i < r.points.length; i++) {
        ctx.lineTo(r.points[i].x - box.x, r.points[i].y - box.y);
      }
      ctx.stroke();
    }
  } else {
    const b = regionBox(r);
    if (r.kind === "ellipse") {
      ctx.beginPath();
      ctx.ellipse(
        b.x + b.w / 2 - box.x,
        b.y + b.h / 2 - box.y,
        Math.max(0.5, b.w / 2),
        Math.max(0.5, b.h / 2),
        0,
        0,
        Math.PI * 2,
      );
      ctx.fill();
    } else {
      ctx.fillRect(b.x - box.x, b.y - box.y, b.w, b.h);
    }
  }

  const px = ctx.getImageData(0, 0, box.w, box.h).data;
  for (let i = 0, n = mask.length; i < n; i++) mask[i] = px[i * 4 + 3] >= 128 ? 1 : 0;
  c.width = 0;
  c.height = 0;
  return mask;
}

/* ----------------------------------------------------------------- blur ---- */

/** One separable box-blur pass over an RGBA tile, in place. */
function boxPass(buf: Uint8ClampedArray, w: number, h: number, radius: number) {
  const span = radius * 2 + 1;
  const tmp = new Uint8ClampedArray(buf.length);

  // Horizontal.
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    let r = 0;
    let g = 0;
    let b = 0;
    for (let k = -radius; k <= radius; k++) {
      const x = Math.min(w - 1, Math.max(0, k));
      r += buf[row + x * 4];
      g += buf[row + x * 4 + 1];
      b += buf[row + x * 4 + 2];
    }
    for (let x = 0; x < w; x++) {
      const o = row + x * 4;
      tmp[o] = r / span;
      tmp[o + 1] = g / span;
      tmp[o + 2] = b / span;
      tmp[o + 3] = 255;
      const outX = Math.min(w - 1, Math.max(0, x - radius));
      const inX = Math.min(w - 1, Math.max(0, x + radius + 1));
      r += buf[row + inX * 4] - buf[row + outX * 4];
      g += buf[row + inX * 4 + 1] - buf[row + outX * 4 + 1];
      b += buf[row + inX * 4 + 2] - buf[row + outX * 4 + 2];
    }
  }

  // Vertical.
  for (let x = 0; x < w; x++) {
    let r = 0;
    let g = 0;
    let b = 0;
    for (let k = -radius; k <= radius; k++) {
      const y = Math.min(h - 1, Math.max(0, k));
      const o = (y * w + x) * 4;
      r += tmp[o];
      g += tmp[o + 1];
      b += tmp[o + 2];
    }
    for (let y = 0; y < h; y++) {
      const o = (y * w + x) * 4;
      buf[o] = r / span;
      buf[o + 1] = g / span;
      buf[o + 2] = b / span;
      buf[o + 3] = 255;
      const outY = Math.min(h - 1, Math.max(0, y - radius));
      const inY = Math.min(h - 1, Math.max(0, y + radius + 1));
      const oi = (inY * w + x) * 4;
      const oo = (outY * w + x) * 4;
      r += tmp[oi] - tmp[oo];
      g += tmp[oi + 1] - tmp[oo + 1];
      b += tmp[oi + 2] - tmp[oo + 2];
    }
  }
}

/* ---------------------------------------------------------------- apply ---- */

/**
 * Overwrite one region's pixels, in place, in `data`.
 *
 * Nothing is kept: for every pixel the mask covers, the four bytes in `data`
 * are replaced, alpha included (redacted pixels are forced opaque — a
 * semi-transparent cover would show what is beneath it).
 */
export function applyRegion(data: ImageData, r: Region): void {
  const box = clampBox(regionBox(r), data.width, data.height);
  if (box.w <= 0 || box.h <= 0) return;
  const mask = regionMask(r, box);
  const px = data.data;
  const W = data.width;

  if (r.mode === "fill") {
    const hex = /^#?([0-9a-f]{6})$/i.exec(r.fill.trim());
    const v = hex ? parseInt(hex[1], 16) : 0;
    const fr = (v >> 16) & 255;
    const fg = (v >> 8) & 255;
    const fb = v & 255;
    for (let y = 0; y < box.h; y++) {
      for (let x = 0; x < box.w; x++) {
        if (!mask[y * box.w + x]) continue;
        const o = ((box.y + y) * W + box.x + x) * 4;
        px[o] = fr;
        px[o + 1] = fg;
        px[o + 2] = fb;
        px[o + 3] = 255;
      }
    }
    return;
  }

  if (r.mode === "pixelate") {
    const bs = Math.max(MIN_BLOCK, Math.round(r.strength));
    for (let by = 0; by < box.h; by += bs) {
      const yEnd = Math.min(box.h, by + bs);
      for (let bx = 0; bx < box.w; bx += bs) {
        const xEnd = Math.min(box.w, bx + bs);
        let sr = 0;
        let sg = 0;
        let sb = 0;
        let n = 0;
        for (let y = by; y < yEnd; y++) {
          for (let x = bx; x < xEnd; x++) {
            const o = ((box.y + y) * W + box.x + x) * 4;
            sr += px[o];
            sg += px[o + 1];
            sb += px[o + 2];
            n++;
          }
        }
        if (n === 0) continue;
        // One value for the whole block. Rounded once, so every pixel the
        // block writes is byte-identical — the block really is flat.
        const ar = Math.round(sr / n);
        const ag = Math.round(sg / n);
        const ab = Math.round(sb / n);
        for (let y = by; y < yEnd; y++) {
          for (let x = bx; x < xEnd; x++) {
            if (!mask[y * box.w + x]) continue;
            const o = ((box.y + y) * W + box.x + x) * 4;
            px[o] = ar;
            px[o + 1] = ag;
            px[o + 2] = ab;
            px[o + 3] = 255;
          }
        }
      }
    }
    return;
  }

  // blur: work on a padded copy so the edge of the region is not dragged
  // towards black, then write back only where the mask covers.
  const radius = Math.max(MIN_RADIUS, Math.round(r.strength));
  const pad = radius * 3 + 2;
  const t = clampBox(
    { x: box.x - pad, y: box.y - pad, w: box.w + pad * 2, h: box.h + pad * 2 },
    data.width,
    data.height,
  );
  const tile = new Uint8ClampedArray(t.w * t.h * 4);
  for (let y = 0; y < t.h; y++) {
    const src = ((t.y + y) * W + t.x) * 4;
    tile.set(px.subarray(src, src + t.w * 4), y * t.w * 4);
  }
  // Three box passes approximate a Gaussian closely enough that no block
  // structure survives to hint at the radius.
  const rr = Math.max(1, Math.min(radius, Math.floor(Math.min(t.w, t.h) / 2) || 1));
  boxPass(tile, t.w, t.h, rr);
  boxPass(tile, t.w, t.h, rr);
  boxPass(tile, t.w, t.h, rr);
  for (let y = 0; y < box.h; y++) {
    for (let x = 0; x < box.w; x++) {
      if (!mask[y * box.w + x]) continue;
      const o = ((box.y + y) * W + box.x + x) * 4;
      const s = ((box.y + y - t.y) * t.w + (box.x + x - t.x)) * 4;
      px[o] = tile[s];
      px[o + 1] = tile[s + 1];
      px[o + 2] = tile[s + 2];
      px[o + 3] = 255;
    }
  }
}

/** Apply every region, in order, in place. Later regions cover earlier ones. */
export function applyAll(data: ImageData, regions: readonly Region[]): void {
  for (const r of regions) applyRegion(data, r);
}

/* -------------------------------------------------------------- residual ---- */

export type Residual = {
  /** Distinct RGB values left inside the region. 1 means one flat colour. */
  distinct: number;
  /** Standard deviation of brightness inside it, 0..127ish. 0 means flat. */
  spread: number;
  /** Pixels measured. 0 when the region is off-canvas. */
  pixels: number;
  /** For pixelate: the surviving grid, e.g. 12 x 4 blocks. */
  blocks: { across: number; down: number } | null;
};

/**
 * Measure what is still there after a region was redacted.
 *
 * This is deliberately a measurement of the output, not a guess about the
 * input. We do not look at the photo and decide it contains a number plate —
 * we count how much structure the redaction left behind, and the caller can
 * tell the person that number.
 */
export function residual(data: ImageData, r: Region): Residual {
  const box = clampBox(regionBox(r), data.width, data.height);
  const out: Residual = { distinct: 0, spread: 0, pixels: 0, blocks: null };
  if (box.w <= 0 || box.h <= 0) return out;

  if (r.mode === "pixelate") {
    const bs = Math.max(MIN_BLOCK, Math.round(r.strength));
    out.blocks = { across: Math.ceil(box.w / bs), down: Math.ceil(box.h / bs) };
  }

  const mask = regionMask(r, box);
  const px = data.data;
  const W = data.width;
  const seen = new Set<number>();
  let sum = 0;
  let sumSq = 0;
  let n = 0;

  for (let y = 0; y < box.h; y++) {
    for (let x = 0; x < box.w; x++) {
      if (!mask[y * box.w + x]) continue;
      const o = ((box.y + y) * W + box.x + x) * 4;
      const rr = px[o];
      const gg = px[o + 1];
      const bb = px[o + 2];
      if (seen.size < 100_000) seen.add((rr << 16) | (gg << 8) | bb);
      const luma = 0.2126 * rr + 0.7152 * gg + 0.0722 * bb;
      sum += luma;
      sumSq += luma * luma;
      n++;
    }
  }

  if (n === 0) return out;
  const mean = sum / n;
  out.pixels = n;
  out.distinct = seen.size;
  out.spread = Math.sqrt(Math.max(0, sumSq / n - mean * mean));
  return out;
}
