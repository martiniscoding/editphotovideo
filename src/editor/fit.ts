/**
 * Hitting a byte budget, for real.
 *
 * `encode.ts` can chase a target size, but it only has one knob: encoder
 * quality. That is enough for "make this a bit smaller" and useless for the
 * request people actually arrive with — "my photo is 3 MP and the exam portal
 * will only take 20 KB". At quality 10 a 3 MP JPEG is still a couple of hundred
 * kilobytes, so `encodeToTargetSize` honestly gives up and says `hitTarget:
 * false`. The other half of the answer is fewer pixels.
 *
 * This module turns both knobs at once. It owns the search, the resampling and
 * the honesty: whatever comes back is either genuinely at or under the budget,
 * or clearly marked as the smallest we could manage.
 *
 * Two things worth knowing about the search:
 *  - File size tracks pixel count far more closely than it tracks anything
 *    else, so the next scale is *predicted* from the last measurement
 *    (4x over budget means try about half the width) and then refined inside a
 *    bracket. Every pass is a full encode of a large image, so passes are the
 *    expensive thing and a ladder of fixed steps would waste most of them.
 *  - Shrinking is done in halves rather than one giant `drawImage`, because the
 *    browser's downscaler samples far too few source pixels in a single big
 *    step and a detailed photo comes out crawling with aliasing.
 */

import { encode, formatInfo, type EncodeFormat } from "./encode";

export type FitStrategy = "quality-first" | "balanced" | "dimension-first";

export type FitResult = {
  blob: Blob;
  bytes: number;
  width: number;
  height: number;
  /** 0..1. Always 1 for lossless formats, where quality means nothing. */
  quality: number;
  /** 1 = original pixels. */
  scale: number;
  hitTarget: boolean;
  /** How many encodes it took. Worth showing — it is where the time went. */
  passes: number;
};

export type FitOptions = {
  /** What to sacrifice first. Default "balanced". */
  strategy?: FitStrategy;
  /** Never shrink below this. Defaults 64x64 — smaller is not a photo any more. */
  minWidth?: number;
  minHeight?: number;
  /** Quality bounds as percentages. Below ~35 photos go blocky, so that is the floor. */
  minQuality?: number;
  maxQuality?: number;
  maxPasses?: number;
  /** How far under target still counts as "close enough". 0.02 == 2%. */
  tolerance?: number;
  /** Flatten transparency onto this colour when the format cannot keep alpha. */
  background?: string;
  signal?: AbortSignal;
  onProgress?: (pass: number, bytes: number, target: number) => void;
};

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Source = ImageBitmap | HTMLCanvasElement | OffscreenCanvas;

/** One encode, with everything we need to describe or return it. */
type Shot = {
  blob: Blob;
  bytes: number;
  width: number;
  height: number;
  quality: number;
  scale: number;
};

/* ---------------------------------------------------------------------------
   Canvas plumbing

   Deliberately duplicated from encode.ts rather than exported from it: these
   are three-line helpers, and this module is meant to sit on top of encode's
   public surface without reaching into it.
--------------------------------------------------------------------------- */

function makeCanvas(w: number, h: number): AnyCanvas {
  if (typeof document !== "undefined") {
    const el = document.createElement("canvas");
    el.width = w;
    el.height = h;
    return el;
  }
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  throw new Error("No canvas implementation available in this environment.");
}

function isOffscreen(c: AnyCanvas): c is OffscreenCanvas {
  return typeof OffscreenCanvas !== "undefined" && c instanceof OffscreenCanvas;
}

function ctxOf(c: AnyCanvas): Ctx2D {
  // The redundant-looking branch is what keeps the two getContext overloads
  // from collapsing into a union that includes the bitmap renderer.
  const ctx = isOffscreen(c) ? c.getContext("2d") : c.getContext("2d");
  if (!ctx) throw new Error("Could not get a 2D context for resizing.");
  return ctx;
}

/**
 * Hand the memory back. A long search builds a dozen full-size canvases; on a
 * phone, leaving them to the garbage collector is how the tab gets killed
 * halfway through. Zeroing the dimensions frees the backing store immediately.
 */
function release(c: AnyCanvas): void {
  c.width = 0;
  c.height = 0;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function abortIf(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException("Resizing was cancelled.", "AbortError");
}

/**
 * Redraw `source` at exactly w x h.
 *
 * Browsers downscale with a cheap filter that reads only a handful of source
 * pixels per destination pixel. Going from 4000px to 400px in one call
 * therefore throws away 99% of the image and the result shimmers with aliasing.
 * Halving repeatedly keeps the ratio at each step inside what the filter can
 * actually handle, and the last partial step lands on the exact size.
 */
function resample(source: Source, w: number, h: number, background?: string): AnyCanvas {
  let cur: AnyCanvas | null = null;
  let cw = Math.max(1, Math.floor(source.width));
  let ch = Math.max(1, Math.floor(source.height));

  while (cw >= w * 2 && ch >= h * 2) {
    const nw = Math.max(w, Math.round(cw / 2));
    const nh = Math.max(h, Math.round(ch / 2));
    if (nw === cw && nh === ch) break; // nothing left to halve; bail rather than spin
    const step = makeCanvas(nw, nh);
    const sctx = ctxOf(step);
    sctx.imageSmoothingEnabled = true;
    sctx.imageSmoothingQuality = "high";
    sctx.drawImage(cur ?? source, 0, 0, nw, nh);
    if (cur) release(cur);
    cur = step;
    cw = nw;
    ch = nh;
  }

  const out = makeCanvas(w, h);
  const ctx = ctxOf(out);
  if (background) {
    // The format is about to drop the alpha channel; decide what shows through
    // here rather than letting the encoder pick black.
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(cur ?? source, 0, 0, w, h);
  if (cur) release(cur);
  return out;
}

/* ---------------------------------------------------------------------------
   The search
--------------------------------------------------------------------------- */

/** Quality is the only lever these formats have, and it does nothing. */
function qualityFloorFor(strategy: FitStrategy, minQ: number, maxQ: number): number {
  // How far quality is allowed to fall *before* we start removing pixels.
  if (strategy === "quality-first") return minQ; // spend all the quality first
  if (strategy === "dimension-first") return maxQ; // spend none of it
  return minQ + (maxQ - minQ) * 0.5; // balanced: meet in the middle
}

/**
 * Hit a byte budget by trading pixel dimensions against encoder quality.
 *
 * Returns the largest result that still fits — largest means best looking. If
 * nothing fits even at the floor of both knobs, returns the smallest achieved
 * with `hitTarget: false`; it never pretends.
 */
export async function fitToSize(
  source: Source,
  format: EncodeFormat,
  targetBytes: number,
  opts: FitOptions = {},
): Promise<FitResult> {
  const srcW = Math.floor(source.width);
  const srcH = Math.floor(source.height);
  if (!(srcW > 0) || !(srcH > 0)) throw new Error("Cannot resize an image with no pixels.");
  abortIf(opts.signal);

  const target = Math.max(1, Math.floor(targetBytes));
  const strategy = opts.strategy ?? "balanced";
  const minQ = clamp((opts.minQuality ?? 35) / 100, 0, 1);
  const maxQ = clamp((opts.maxQuality ?? 95) / 100, minQ, 1);
  const maxPasses = Math.max(1, Math.floor(opts.maxPasses ?? 14));
  const tolerance = clamp(opts.tolerance ?? 0.02, 0, 1);
  const aimFloor = target * (1 - tolerance);
  // Predictions aim at the middle of the tolerance band, not at the ceiling, so
  // a slightly optimistic model still lands under budget.
  const aimBytes = target * (1 - tolerance * 0.5);

  const minW = Math.max(1, Math.floor(opts.minWidth ?? 64));
  const minH = Math.max(1, Math.floor(opts.minHeight ?? 64));
  // Never enlarge, and never shrink past the floor. If the image already starts
  // below the floor this is 1 and scaling is simply unavailable.
  const minScale = Math.min(1, Math.max(minW / srcW, minH / srcH));

  const lossy = formatInfo(format).lossy;
  // JPEG has no alpha channel at all, so transparency has to be resolved here.
  const background = opts.background ?? (format === "image/jpeg" ? "#ffffff" : undefined);

  let passes = 0;
  // Held on an object rather than in two `let`s: they are written from inside
  // `shoot`, and TypeScript's narrowing cannot follow a closure's assignments.
  const kept: { best: Shot | null; smallest: Shot | null } = { best: null, smallest: null };
  let canvas: AnyCanvas | null = null;
  let canvasW = 0;
  let canvasH = 0;

  const shoot = async (scale: number, quality: number): Promise<Shot> => {
    abortIf(opts.signal);
    const w = Math.max(1, Math.round(srcW * scale));
    const h = Math.max(1, Math.round(srcH * scale));
    // Quality sweeps re-encode the same pixels; only rebuild on a size change.
    if (!canvas || canvasW !== w || canvasH !== h) {
      if (canvas) release(canvas);
      canvas = resample(source, w, h, background);
      canvasW = w;
      canvasH = h;
    }
    const blob = await encode(canvas, format, lossy ? quality : undefined);
    passes++;
    opts.onProgress?.(passes, blob.size, target);
    const shot: Shot = {
      blob,
      bytes: blob.size,
      width: w,
      height: h,
      quality: lossy ? quality : 1,
      scale,
    };
    // Largest that fits is the best-looking that fits.
    if (shot.bytes <= target && (!kept.best || shot.bytes > kept.best.bytes)) kept.best = shot;
    if (!kept.smallest || shot.bytes < kept.smallest.bytes) kept.smallest = shot;
    return shot;
  };

  const finish = (): FitResult => {
    if (canvas) release(canvas);
    canvas = null;
    const pick = kept.best ?? kept.smallest;
    if (!pick) throw new Error("Resizing produced no result.");
    return {
      blob: pick.blob,
      bytes: pick.bytes,
      width: pick.width,
      height: pick.height,
      quality: pick.quality,
      scale: pick.scale,
      hitTarget: pick.bytes <= target,
      passes,
    };
  };

  const closeEnough = (): boolean => kept.best !== null && kept.best.bytes >= aimFloor;

  /* Pass one: full size, best quality. If that already fits there is nothing to
     search for, and — importantly — the image is never scaled needlessly. */
  const full = await shoot(1, maxQ);
  if (full.bytes <= target) return finish();

  const qFloor = qualityFloorFor(strategy, minQ, maxQ);
  // Quality at scale 1 is the last measurement we have; the scale search
  // extrapolates from whatever quality it will go on using.
  let qScale = maxQ;
  let overScale = 1;
  let overBytes = full.bytes;

  if (lossy && qFloor < maxQ && passes < maxPasses) {
    const low = await shoot(1, qFloor);
    qScale = qFloor;
    overBytes = low.bytes;
    if (low.bytes <= target) {
      // Quality alone can do it. Binary-search back up for the best-looking fit
      // and leave the pixel dimensions untouched.
      let lo = qFloor;
      let hi = maxQ;
      while (passes < maxPasses && hi - lo > 0.01 && !closeEnough()) {
        const q = (lo + hi) / 2;
        const shot = await shoot(1, q);
        if (shot.bytes <= target) lo = q;
        else hi = q;
      }
      return finish();
    }
  }

  /* Quality has gone as far as this strategy allows and we are still over.
     Now remove pixels, holding quality at qScale. */
  let fitScale = 0;
  let fitBytes = 0;
  let scale = 1;
  let lastW = srcW;
  let lastH = srcH;

  while (passes < maxPasses && !closeEnough()) {
    let next: number;
    if (fitScale <= 0) {
      // Nothing fits yet. Bytes grow roughly with pixel count, so the scale that
      // lands on budget is about sqrt(aim / current).
      next = overScale * Math.sqrt(aimBytes / Math.max(1, overBytes));
      if (!(next < overScale)) next = overScale * 0.75;
      // Headers, palettes and chroma floors mean the model over-predicts at the
      // small end; refuse to leap more than 4x in one go.
      next = Math.max(next, overScale * 0.25);
    } else {
      // Bracket closed to within 1% — relative, because 0.01 of absolute scale
      // is a rounding error at 1.0 and a visible jump at 0.05.
      if (overScale - fitScale <= fitScale * 0.01) break;
      // Something fits; creep back up toward the budget for a sharper result.
      next = fitScale * Math.sqrt(aimBytes / Math.max(1, fitBytes));
      if (!(next > fitScale) || next >= overScale) next = (fitScale + overScale) / 2;
    }
    next = clamp(next, minScale, 1);

    // Terminate on pixels, not on scale. Below a certain step the next scale
    // rounds to the same width and height, so there is no new image to encode —
    // and at scale 0.15 that step is twenty times smaller than it is at 1.0.
    let nw = Math.max(1, Math.round(srcW * next));
    let nh = Math.max(1, Math.round(srcH * next));
    if (nw === lastW && nh === lastH) {
      // Nothing fits yet and the model says we are within a pixel of the
      // budget. Being 48 bytes over is still over, so take that one pixel
      // rather than stopping just short of a result.
      if (fitScale > 0) break;
      const long = Math.max(nw, nh);
      if (long <= 1) break;
      next = clamp((next * (long - 1)) / long, minScale, 1);
      nw = Math.max(1, Math.round(srcW * next));
      nh = Math.max(1, Math.round(srcH * next));
      if (nw === lastW && nh === lastH) break; // pinned at minScale
    }
    lastW = nw;
    lastH = nh;

    scale = next;
    const shot = await shoot(scale, qScale);
    if (shot.bytes <= target) {
      fitScale = scale;
      fitBytes = shot.bytes;
    } else {
      overScale = scale;
      overBytes = shot.bytes;
      // At the smallest size we are allowed to produce and still over budget:
      // the target is simply not reachable. Stop rather than burn passes.
      if (scale <= minScale + 1e-9) break;
    }
  }

  /* Last resort. We are at the dimension floor and still over, but the strategy
     was holding quality back — dimension-first most of all. Failing outright
     would be honouring a preference at the cost of the actual job, so spend the
     quality we were saving. */
  let rescued = false;
  if (kept.best === null && lossy && qScale > minQ && passes < maxPasses) {
    const at = overScale;
    const floorShot = await shoot(at, minQ);
    if (floorShot.bytes <= target) {
      rescued = true;
      let lo = minQ;
      let hi = qScale;
      while (passes < maxPasses && hi - lo > 0.02 && !closeEnough()) {
        const q = (lo + hi) / 2;
        const shot = await shoot(at, q);
        if (shot.bytes <= target) lo = q;
        else hi = q;
      }
    }
  }

  /* Balanced only: we gave up half the quality before scaling. Having found a
     size that fits, buy some of that quality back — this is the "alternating"
     half of the strategy, and it is why balanced usually looks best. */
  const anchor = kept.best;
  if (strategy === "balanced" && lossy && !rescued && anchor !== null && anchor.scale < 1) {
    let lo = anchor.quality;
    let hi = maxQ;
    const at = anchor.scale;
    while (passes < maxPasses && hi - lo > 0.02 && !closeEnough()) {
      const q = (lo + hi) / 2;
      const shot = await shoot(at, q);
      if (shot.bytes <= target) lo = q;
      else hi = q;
    }
  }

  return finish();
}

/* ---------------------------------------------------------------------------
   Budgets people are given
--------------------------------------------------------------------------- */

const UNIT_BYTES: Record<string, number> = {
  b: 1,
  byte: 1,
  bytes: 1,
  k: 1024,
  kb: 1024,
  kib: 1024,
  m: 1024 * 1024,
  mb: 1024 * 1024,
  mib: 1024 * 1024,
  g: 1024 * 1024 * 1024,
  gb: 1024 * 1024 * 1024,
  gib: 1024 * 1024 * 1024,
};

/**
 * Parse "20kb", "1.5 MB", "200" into a byte count. A bare number means KB,
 * because that is what a form asking for "200" means every single time.
 * Returns null for anything unparseable or non-positive.
 */
export function parseSize(text: string): number | null {
  const m = /^([0-9]+(?:\.[0-9]+)?|\.[0-9]+)\s*([a-z]*)$/i.exec(text.trim().replace(/,/g, ""));
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  const unit = m[2].toLowerCase();
  const mult = unit === "" ? 1024 : UNIT_BYTES[unit];
  if (mult === undefined) return null;
  return Math.max(1, Math.round(n * mult));
}

/**
 * One-tap budgets. Weighted toward Indian exam and government portals — 20, 50
 * and 100 KB photo/signature limits are the single most common reason anyone
 * opens a compressor — with the ordinary web sizes after them.
 */
export const SIZE_PRESETS: ReadonlyArray<{ label: string; bytes: number }> = [
  { label: "20 KB", bytes: 20 * 1024 },
  { label: "50 KB", bytes: 50 * 1024 },
  { label: "100 KB", bytes: 100 * 1024 },
  { label: "200 KB", bytes: 200 * 1024 },
  { label: "300 KB", bytes: 300 * 1024 },
  { label: "500 KB", bytes: 500 * 1024 },
  { label: "1 MB", bytes: 1024 * 1024 },
  { label: "2 MB", bytes: 2 * 1024 * 1024 },
];
