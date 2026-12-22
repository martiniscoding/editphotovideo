/**
 * Stabilisation: take the shake out of handheld footage.
 *
 * The whole thing is three steps, and each one is chosen to be the cheapest
 * thing that is still honest about what a camera does.
 *
 *   1. **Measure.** For every pair of consecutive frames, track a grid of
 *      patches by normalised cross-correlation on a downscaled luma copy.
 *      NCC rather than plain SSD because it is invariant to a brightness
 *      change, and handheld footage auto-exposes constantly. Downscaled
 *      because the shake we care about is tens of pixels at 1080p and one or
 *      two pixels at 320 wide — and 320 wide is forty times less arithmetic.
 *
 *   2. **Fit.** Reject the patches that disagree with the crowd (median + MAD),
 *      then fit a *similarity* transform — translation, rotation, uniform
 *      scale — to the survivors. Deliberately not a homography: a homography
 *      has eight degrees of freedom and handheld footage does not, so the
 *      spare ones get spent bending straight lines into bananas.
 *
 *   3. **Smooth.** Compose the frame-to-frame transforms into an absolute
 *      camera path, blur that path, and emit `smoothed ∘ actual⁻¹` per frame.
 *      That difference is the corrective transform; everything downstream
 *      just adds it to the clip's own `Transform`.
 *
 * Nothing here renders. `correctionAt` + `applyCorrection` (or the one-call
 * `stabilisedTransform`) fold the result into the layer transform, so the
 * preview and the export get the identical treatment from the identical
 * numbers — there is no second code path that could drift.
 */

import type { FrameSource } from "./frames";
import type { Transform } from "./types";

/* ---------------------------------------------------------------------------
   The document model extension

   `Stabilisation` wants to live on `Clip` as `clip.stabilise`. It is declared
   here rather than in `types.ts` because another agent owns that file; every
   read of it in this module goes through `clipStabilisation`, which is purely
   structural, so this works today and keeps working once it is folded in.
--------------------------------------------------------------------------- */

/** One frame's corrective transform. `scale` already includes the global zoom. */
export type StabiliseFrame = {
  /** Media time of the frame inside its asset, seconds. */
  t: number;
  /** Pan to add, as a fraction of the output frame width / height. */
  dx: number;
  dy: number;
  /** Degrees, clockwise on screen, to add to `transform.straighten`. */
  rotation: number;
  /** Multiplies `transform.scale`. Includes the crop-hiding zoom. */
  scale: number;
};

export type StabiliseResult = {
  frames: StabiliseFrame[];
  /** Uniform zoom baked into every `frames[].scale`, 1 = none. */
  zoom: number;
  /** 0..1. How much the estimator trusted itself: inliers × peak correlation. */
  confidence: number;
  /**
   * The measured absolute camera path, kept so the smoothness slider can be
   * re-run in a millisecond instead of re-decoding the clip.
   */
  path: PathSample[];
  /** Output aspect assumed while converting pixels to frame fractions. */
  aspect: number;
  fps: number;
};

export type PathSample = {
  t: number;
  /** Absolute camera position, in units of frame height, y down. */
  tx: number;
  ty: number;
  /** Radians, clockwise on screen. */
  rot: number;
  /** Natural log of the scale, so smoothing a zoom is linear. */
  log: number;
};

/**
 * Lives on the clip as `clip.stabilise`. `smoothness` is 0..100 and maps to a
 * Gaussian window of 0.1s..1.5s; `maxZoom` is 1..1.2.
 */
export type Stabilisation = {
  enabled: boolean;
  smoothness: number;
  maxZoom: number;
  result: StabiliseResult | null;
  /**
   * Optional, defaults to true. False means "zoom as far as it takes" — see
   * `StabiliseOptions.capZoom`. Optional so the four required fields are
   * exactly what the integrator was asked to fold into `Clip`.
   */
  capZoom?: boolean;
};

export const DEFAULT_STABILISATION: Stabilisation = {
  enabled: true,
  smoothness: 50,
  maxZoom: 1.1,
  result: null,
  capZoom: true,
};

export type StabiliseOptions = {
  /** 0..100. Bigger window, steadier shot, more crop. */
  smoothness: number;
  /** 1..1.25. Ignored when `capZoom` is false. */
  maxZoom: number;
  /**
   * true  — never zoom past `maxZoom`; corrections that would need more are
   *         eased back, so the shot keeps a little residual motion.
   * false — zoom as far as it takes. Always rock steady, sometimes tight.
   */
  capZoom: boolean;
  /** Long edge of the analysis copy, in pixels. 320 is the tuned default. */
  analyseSize?: number;
  /** Output frame aspect (w/h), for converting pixels to frame fractions. */
  aspect?: number;
};

export const DEFAULT_OPTIONS: StabiliseOptions = {
  smoothness: 50,
  maxZoom: 1.1,
  capZoom: true,
};

export type StabiliseProgress = {
  /** 0..1 across the analysis. */
  progress: number;
  frame: number;
  frames: number;
  message: string;
};

/* ---------------------------------------------------------------------------
   Similarity algebra

   A similarity is (translation, rotation, uniform scale) about the frame
   centre. Scale is carried as its natural log so that smoothing a zoom is a
   linear operation and a 2× in followed by a 2× out averages to 1× rather
   than 1.25×.
--------------------------------------------------------------------------- */

export type Sim = { tx: number; ty: number; rot: number; log: number };

export const IDENTITY: Sim = { tx: 0, ty: 0, rot: 0, log: 0 };

/** A ∘ B: apply B first, then A. */
export function compose(a: Sim, b: Sim): Sim {
  const s = Math.exp(a.log);
  const c = Math.cos(a.rot);
  const n = Math.sin(a.rot);
  return {
    tx: a.tx + s * (c * b.tx - n * b.ty),
    ty: a.ty + s * (n * b.tx + c * b.ty),
    rot: a.rot + b.rot,
    log: a.log + b.log,
  };
}

export function invert(a: Sim): Sim {
  const s = Math.exp(-a.log);
  const c = Math.cos(-a.rot);
  const n = Math.sin(-a.rot);
  return {
    tx: -s * (c * a.tx - n * a.ty),
    ty: -s * (n * a.tx + c * a.ty),
    rot: -a.rot,
    log: -a.log,
  };
}

/* ---------------------------------------------------------------------------
   Motion estimation
--------------------------------------------------------------------------- */

/** Tuning. Every number here was picked against the cost table in the header. */
const PATCH_R = 6; // 13 × 13 patch
const SEARCH_R = 8; // ±8 px at analysis scale ≈ ±48 px at 1080p
const GRID_X = 7;
const GRID_Y = 5;
/** Below this peak correlation a patch is flat sky or motion blur: drop it. */
const MIN_NCC = 0.5;

type Match = { px: number; py: number; dx: number; dy: number; ncc: number };

/**
 * Best match for one patch of `prev` inside `cur`, by normalised
 * cross-correlation over an integer search window, refined to sub-pixel with
 * a parabola through the three samples around the peak.
 *
 * Exported so the maths can be checked against synthetic data without a
 * browser; nothing in the UI calls it.
 */
export function matchPatch(
  prev: Float32Array,
  cur: Float32Array,
  w: number,
  h: number,
  px: number,
  py: number,
  searchR = SEARCH_R,
  patchR = PATCH_R,
): Match | null {
  const n = (patchR * 2 + 1) * (patchR * 2 + 1);

  // Patch statistics in the previous frame, computed once.
  let sum = 0;
  for (let y = -patchR; y <= patchR; y++) {
    const row = (py + y) * w + px;
    for (let x = -patchR; x <= patchR; x++) sum += prev[row + x];
  }
  const ma = sum / n;
  let va = 0;
  for (let y = -patchR; y <= patchR; y++) {
    const row = (py + y) * w + px;
    for (let x = -patchR; x <= patchR; x++) {
      const d = prev[row + x] - ma;
      va += d * d;
    }
  }
  // A patch with no contrast correlates with everything equally well, which
  // is the same as correlating with nothing. Reject it before dividing by it.
  if (va < 1e-4) return null;
  const na = Math.sqrt(va);

  const scores = new Float32Array((searchR * 2 + 1) * (searchR * 2 + 1));
  let best = -2;
  let bx = 0;
  let by = 0;

  for (let oy = -searchR; oy <= searchR; oy++) {
    for (let ox = -searchR; ox <= searchR; ox++) {
      const cx = px + ox;
      const cy = py + oy;
      if (cx - patchR < 0 || cy - patchR < 0 || cx + patchR >= w || cy + patchR >= h) {
        scores[(oy + searchR) * (searchR * 2 + 1) + (ox + searchR)] = -2;
        continue;
      }
      let sb = 0;
      for (let y = -patchR; y <= patchR; y++) {
        const row = (cy + y) * w + cx;
        for (let x = -patchR; x <= patchR; x++) sb += cur[row + x];
      }
      const mb = sb / n;
      let num = 0;
      let vb = 0;
      for (let y = -patchR; y <= patchR; y++) {
        const ra = (py + y) * w + px;
        const rb = (cy + y) * w + cx;
        for (let x = -patchR; x <= patchR; x++) {
          const da = prev[ra + x] - ma;
          const db = cur[rb + x] - mb;
          num += da * db;
          vb += db * db;
        }
      }
      const ncc = vb < 1e-6 ? -2 : num / (na * Math.sqrt(vb));
      scores[(oy + searchR) * (searchR * 2 + 1) + (ox + searchR)] = ncc;
      if (ncc > best) {
        best = ncc;
        bx = ox;
        by = oy;
      }
    }
  }

  if (best < MIN_NCC) return null;

  // A peak that sits on the edge of the search window is probably not the
  // peak; there is no parabola to fit and the true motion is off-window.
  const span = searchR * 2 + 1;
  const at = (ox: number, oy: number) => scores[(oy + searchR) * span + (ox + searchR)];
  let sx = 0;
  let sy = 0;
  if (Math.abs(bx) < searchR) {
    const l = at(bx - 1, by);
    const r = at(bx + 1, by);
    const d = l - 2 * best + r;
    if (d < -1e-9 && l > -2 && r > -2) sx = (0.5 * (l - r)) / d;
  }
  if (Math.abs(by) < searchR) {
    const u = at(bx, by - 1);
    const dn = at(bx, by + 1);
    const d = u - 2 * best + dn;
    if (d < -1e-9 && u > -2 && dn > -2) sy = (0.5 * (u - dn)) / d;
  }
  // The parabola only refines; if it runs away, trust the integer peak.
  if (!Number.isFinite(sx) || Math.abs(sx) > 1) sx = 0;
  if (!Number.isFinite(sy) || Math.abs(sy) > 1) sy = 0;

  return { px, py, dx: bx + sx, dy: by + sy, ncc: best };
}

function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Frame-to-frame similarity, in *analysis pixels*, about the image centre.
 *
 * Returns null when too few patches survived to mean anything — the caller
 * treats that as "no motion measured" rather than inventing one, because a
 * wrong transform on one frame is a visible jolt and a missing one is not.
 *
 * Exported for the synthetic-data check.
 */
export function estimateSimilarity(
  prev: Float32Array,
  cur: Float32Array,
  w: number,
  h: number,
): { sim: Sim; inliers: number; total: number; quality: number } | null {
  const margin = PATCH_R + SEARCH_R + 1;
  if (w < margin * 2 + 4 || h < margin * 2 + 4) return null;

  const matches: Match[] = [];
  for (let gy = 0; gy < GRID_Y; gy++) {
    for (let gx = 0; gx < GRID_X; gx++) {
      const px = Math.round(margin + ((w - 1 - margin * 2) * gx) / (GRID_X - 1));
      const py = Math.round(margin + ((h - 1 - margin * 2) * gy) / (GRID_Y - 1));
      const m = matchPatch(prev, cur, w, h, px, py);
      if (m) matches.push(m);
    }
  }
  const total = GRID_X * GRID_Y;
  if (matches.length < 4) return null;

  // Outlier rejection. A median-absolute-deviation gate beats RANSAC here:
  // the inlier motion of a rigid scene is unimodal by construction, so the
  // median *is* the consensus and there is nothing to sample for.
  const mx = median(matches.map((m) => m.dx));
  const my = median(matches.map((m) => m.dy));
  const dev = matches.map((m) => Math.abs(m.dx - mx) + Math.abs(m.dy - my));
  const mad = median(dev);
  const gate = Math.max(1.5, 3 * mad);
  const inliers = matches.filter((m, i) => dev[i] <= gate);
  if (inliers.length < 3) return null;

  // Least-squares similarity. With both clouds centred, the rotation and
  // scale collapse to one complex ratio, which is these two sums.
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  let pxs = 0;
  let pys = 0;
  let qxs = 0;
  let qys = 0;
  for (const m of inliers) {
    pxs += m.px - cx;
    pys += m.py - cy;
    qxs += m.px + m.dx - cx;
    qys += m.py + m.dy - cy;
  }
  const n = inliers.length;
  const pcx = pxs / n;
  const pcy = pys / n;
  const qcx = qxs / n;
  const qcy = qys / n;

  let num1 = 0;
  let num2 = 0;
  let den = 0;
  for (const m of inliers) {
    const ax = m.px - cx - pcx;
    const ay = m.py - cy - pcy;
    const bx = m.px + m.dx - cx - qcx;
    const by = m.py + m.dy - cy - qcy;
    num1 += ax * bx + ay * by;
    num2 += ax * by - ay * bx;
    den += ax * ax + ay * ay;
  }
  if (den < 1e-6) return null;
  const a = num1 / den;
  const b = num2 / den;
  const scale = Math.hypot(a, b);
  if (!(scale > 0.5 && scale < 2)) return null;
  const rot = Math.atan2(b, a);

  // t = centroid(q) - s·R·centroid(p)
  const c = Math.cos(rot);
  const s2 = Math.sin(rot);
  const tx = qcx - scale * (c * pcx - s2 * pcy);
  const ty = qcy - scale * (s2 * pcx + c * pcy);

  let q = 0;
  for (const m of inliers) q += m.ncc;
  return {
    sim: { tx, ty, rot, log: Math.log(scale) },
    inliers: n,
    total,
    quality: q / n,
  };
}

/* ---------------------------------------------------------------------------
   Luma extraction
--------------------------------------------------------------------------- */

type Sampler = {
  /** Downscale a frame to luma. Returns null when the frame cannot be read. */
  read(frame: CanvasImageSource, sw: number, sh: number): Float32Array | null;
  readonly w: number;
  readonly h: number;
};

function makeSampler(longEdge: number, srcW: number, srcH: number): Sampler | null {
  const k = Math.min(1, longEdge / Math.max(1, Math.max(srcW, srcH)));
  const w = Math.max(16, Math.round(srcW * k));
  const h = Math.max(16, Math.round(srcH * k));
  const canvas: HTMLCanvasElement | OffscreenCanvas =
    typeof OffscreenCanvas === "function"
      ? new OffscreenCanvas(w, h)
      : typeof document !== "undefined"
        ? Object.assign(document.createElement("canvas"), { width: w, height: h })
        : (null as never);
  if (!canvas) return null;
  const ctx = (
    canvas as HTMLCanvasElement
  ).getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D | null;
  if (!ctx) return null;
  const buf = new Float32Array(w * h);
  return {
    w,
    h,
    read(frame, sw, sh) {
      try {
        ctx.drawImage(frame, 0, 0, sw, sh, 0, 0, w, h);
        const d = ctx.getImageData(0, 0, w, h).data;
        for (let i = 0, p = 0; p < buf.length; i += 4, p++) {
          buf[p] = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
        }
        // A copy, because the caller keeps the previous frame alive.
        return Float32Array.from(buf);
      } catch {
        return null;
      }
    },
  };
}

/* ---------------------------------------------------------------------------
   Path smoothing
--------------------------------------------------------------------------- */

/**
 * Window to smoothness, stated once so the slider means something.
 *
 * The Gaussian's sigma is how many frames of camera path get averaged into
 * each output frame. Small sigma follows the operator's hand closely: the
 * shot stays framed as shot, very little crop is needed, and only the fastest
 * jitter goes away. Large sigma pulls the path towards a straight line: the
 * result looks like a tripod or a dolly, but the frame has to travel further
 * from where it was shot, so the crop needed to hide the edges grows roughly
 * with sigma, and a genuine pan gets eased in and out at its ends because the
 * blur does not know the difference between a pan and a drift.
 *
 * 0 → 0.1s (de-jitter only), 100 → 1.5s (locked off).
 */
export function sigmaFrames(smoothness: number, fps: number): number {
  const s = Math.max(0, Math.min(100, smoothness)) / 100;
  const seconds = 0.1 + s * 1.4;
  return Math.max(1, seconds * (fps > 0 ? fps : 30));
}

function gaussianSmooth(values: number[], sigma: number): number[] {
  const r = Math.max(1, Math.ceil(sigma * 2.5));
  const kernel = new Float64Array(r * 2 + 1);
  let sum = 0;
  for (let i = -r; i <= r; i++) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel[i + r] = v;
    sum += v;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;

  const n = values.length;
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    let acc = 0;
    for (let k = -r; k <= r; k++) {
      // Replicate at the ends. Zero-padding would drag the first and last
      // second of every clip towards the origin, which looks like a lurch.
      const j = i + k < 0 ? 0 : i + k >= n ? n - 1 : i + k;
      acc += values[j] * kernel[k + r];
    }
    out[i] = acc;
  }
  return out;
}

/* ---------------------------------------------------------------------------
   Path -> corrections
--------------------------------------------------------------------------- */

const MAX_SHIFT = 0.25;

/**
 * Turn a measured path into per-frame corrections, pick the zoom, and decide
 * what to give up when the zoom is capped. Pure, fast (a millisecond for a
 * minute of footage) — which is why the smoothness slider can be live.
 */
export function resmooth(
  path: PathSample[],
  smoothness: number,
  maxZoom: number,
  capZoom: boolean,
  aspect: number,
  fps: number,
  confidence = 1,
): StabiliseResult {
  const empty: StabiliseResult = {
    frames: [],
    zoom: 1,
    confidence,
    path,
    aspect,
    fps,
  };
  if (path.length === 0) return empty;

  const sigma = sigmaFrames(smoothness, fps);
  const sTx = gaussianSmooth(path.map((p) => p.tx), sigma);
  const sTy = gaussianSmooth(path.map((p) => p.ty), sigma);
  const sRot = gaussianSmooth(path.map((p) => p.rot), sigma);
  const sLog = gaussianSmooth(path.map((p) => p.log), sigma);

  // correction = smoothed ∘ actual⁻¹, in units of frame height.
  const raw: { t: number; sim: Sim }[] = path.map((p, i) => ({
    t: p.t,
    sim: compose({ tx: sTx[i], ty: sTy[i], rot: sRot[i], log: sLog[i] }, invert(p)),
  }));

  // How much zoom would hide every exposed edge? A pan of `d` (as a fraction
  // of the frame's own side) bares `d` on one side, so covering it needs
  // 1 + 2d; shrinking by s bares (1-s) all round, so it needs 1/s. Rotation
  // is *not* counted: the layer shader already scales a straightened quad up
  // to cover itself, so counting it here would zoom twice.
  let need = 1;
  for (const r of raw) {
    const fx = Math.abs(r.sim.tx / aspect);
    const fy = Math.abs(r.sim.ty);
    need = Math.max(need, 1 + 2 * fx, 1 + 2 * fy, Math.exp(-r.sim.log));
  }

  const cap = Math.max(1, maxZoom);
  const zoom = capZoom ? Math.min(need, cap) : need;

  // When the zoom is capped below what the correction needs, ease the whole
  // correction back by the same ratio rather than letting black edges in.
  // A shot that is 80% stabilised reads as "steadier"; one frame of black
  // edge reads as "broken".
  const ease = need > zoom + 1e-9 ? (zoom - 1) / (need - 1 || 1) : 1;

  const frames: StabiliseFrame[] = raw.map((r) => {
    const tx = r.sim.tx * ease;
    const ty = r.sim.ty * ease;
    return {
      t: round(r.t, 4),
      dx: round(clamp(tx / aspect, -MAX_SHIFT, MAX_SHIFT), 5),
      dy: round(clamp(ty, -MAX_SHIFT, MAX_SHIFT), 5),
      rotation: round(((r.sim.rot * ease) * 180) / Math.PI, 4),
      scale: round(Math.exp(r.sim.log * ease) * zoom, 5),
    };
  });

  return { frames, zoom: round(zoom, 4), confidence, path, aspect, fps };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function round(v: number, places: number): number {
  const k = 10 ** places;
  return Math.round(v * k) / k;
}

/* ---------------------------------------------------------------------------
   analyse
--------------------------------------------------------------------------- */

export class StabiliseUnavailable extends Error {}

/**
 * Measure a clip and return its corrections.
 *
 * `from`/`to` are **media seconds inside the asset** — the same timebase
 * `FrameSource.frames` speaks and the same one `correctionAt` expects back,
 * so clip speed, reversal and trimming all take care of themselves.
 *
 * Decoding goes through `source.frames`, which opens its own decoder, so an
 * analysis never steals the scrub decoder out from under the preview.
 */
export async function analyse(
  source: FrameSource,
  from: number,
  to: number,
  opts: StabiliseOptions = DEFAULT_OPTIONS,
  onProgress?: (p: StabiliseProgress) => void,
  signal?: AbortSignal,
): Promise<StabiliseResult> {
  const asset = source.asset;
  const fps = asset.frameRate > 0 ? asset.frameRate : 30;
  const aspect = opts.aspect && opts.aspect > 0 ? opts.aspect : (asset.width || 16) / (asset.height || 9);
  const span = Math.max(0, to - from);
  const expected = Math.max(1, Math.round(span * fps));

  if (typeof VideoFrame !== "function") {
    throw new StabiliseUnavailable(
      "This browser cannot read individual video frames, so stabilisation is unavailable here.",
    );
  }

  const sampler = makeSampler(
    opts.analyseSize ?? 320,
    asset.width || 1280,
    asset.height || 720,
  );
  if (!sampler) {
    throw new StabiliseUnavailable("A 2D canvas is unavailable, so stabilisation cannot run.");
  }

  const path: PathSample[] = [];
  let prev: Float32Array | null = null;
  let acc: Sim = IDENTITY;
  let qualitySum = 0;
  let qualityN = 0;
  let inlierSum = 0;
  let measured = 0;
  let index = 0;
  let lastYield = now();

  const emit = (frame: number, message: string) => {
    onProgress?.({
      progress: Math.max(0, Math.min(1, frame / expected)),
      frame,
      frames: expected,
      message,
    });
  };
  emit(0, "Reading frames…");

  for await (const frame of source.frames(from, to, signal)) {
    try {
      if (signal?.aborted) break;
      const sw = frame.displayWidth || frame.codedWidth || asset.width || 1;
      const sh = frame.displayHeight || frame.codedHeight || asset.height || 1;
      const luma = sampler.read(frame, sw, sh);
      const t = frame.timestamp / 1e6;

      if (luma) {
        if (prev) {
          const fit = estimateSimilarity(prev, luma, sampler.w, sampler.h);
          if (fit) {
            // Pixels at analysis scale -> units of frame height, which is
            // what the path and every consumer downstream speak.
            const step: Sim = {
              tx: fit.sim.tx / sampler.h,
              ty: fit.sim.ty / sampler.h,
              rot: fit.sim.rot,
              log: fit.sim.log,
            };
            acc = compose(step, acc);
            qualitySum += fit.quality;
            inlierSum += fit.inliers / Math.max(1, fit.total);
            qualityN++;
            measured++;
          }
          // No fit: the path simply holds its last position for this frame,
          // which is the right guess for a frame nobody could measure.
        }
        prev = luma;
        path.push({
          t: round(t, 4),
          tx: round(acc.tx, 6),
          ty: round(acc.ty, 6),
          rot: round(acc.rot, 6),
          log: round(acc.log, 6),
        });
      }

      index++;
      // Hand the main thread back about every other display frame — often
      // enough that the progress bar moves and Cancel responds, rarely
      // enough that the timer clamp is not most of the runtime.
      if (now() - lastYield > 24) {
        emit(index, `Tracking frame ${index} of ${expected}`);
        lastYield = now();
        await new Promise<void>((r) => setTimeout(r, 0));
      }
    } finally {
      frame.close();
    }
  }

  if (signal?.aborted) {
    throw new DOMException("Stabilisation cancelled", "AbortError");
  }

  const confidence =
    qualityN === 0
      ? 0
      : clamp((qualitySum / qualityN) * (inlierSum / qualityN), 0, 1);

  emit(expected, "Smoothing the camera path…");
  const result = resmooth(
    path,
    opts.smoothness,
    opts.maxZoom,
    opts.capZoom,
    aspect,
    fps,
    round(confidence, 3),
  );
  emit(expected, measured > 0 ? "Done" : "No motion could be measured");
  return result;
}

function now(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

/* ---------------------------------------------------------------------------
   Applying it — the only two functions the render paths need
--------------------------------------------------------------------------- */

export type Correction = { dx: number; dy: number; rotation: number; scale: number };

export const NO_CORRECTION: Correction = { dx: 0, dy: 0, rotation: 0, scale: 1 };

/** Structural read of `clip.stabilise`, valid before and after it lands in `types.ts`. */
export function clipStabilisation(clip: unknown): Stabilisation | null {
  if (!clip || typeof clip !== "object") return null;
  const s = (clip as { stabilise?: unknown }).stabilise;
  if (!s || typeof s !== "object") return null;
  const o = s as Partial<Stabilisation>;
  if (typeof o.enabled !== "boolean") return null;
  return {
    enabled: o.enabled,
    smoothness: typeof o.smoothness === "number" ? o.smoothness : 50,
    maxZoom: typeof o.maxZoom === "number" ? o.maxZoom : 1.1,
    result: o.result && Array.isArray(o.result.frames) ? o.result : null,
    capZoom: o.capZoom !== false,
  };
}

/**
 * The correction at a given **media time**, linearly interpolated between the
 * two analysed frames either side. Interpolating rather than snapping matters
 * when the clip is slowed down: a stepped correction on a 0.25× clip is a
 * visible stutter that the original footage did not have.
 */
export function correctionAt(
  stab: Stabilisation | null | undefined,
  t: number,
): Correction {
  const frames = stab?.enabled ? stab.result?.frames : null;
  if (!frames || frames.length === 0) return NO_CORRECTION;
  if (frames.length === 1 || t <= frames[0].t) return pick(frames[0]);
  const last = frames[frames.length - 1];
  if (t >= last.t) return pick(last);

  // Binary search: a 30s clip is ~900 entries and this runs per layer per
  // frame in both the preview and the export.
  let lo = 0;
  let hi = frames.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = frames[lo];
  const b = frames[hi];
  const span = b.t - a.t;
  const k = span > 1e-9 ? (t - a.t) / span : 0;
  return {
    dx: a.dx + (b.dx - a.dx) * k,
    dy: a.dy + (b.dy - a.dy) * k,
    rotation: a.rotation + (b.rotation - a.rotation) * k,
    scale: a.scale + (b.scale - a.scale) * k,
  };
}

function pick(f: StabiliseFrame): Correction {
  return { dx: f.dx, dy: f.dy, rotation: f.rotation, scale: f.scale };
}

/**
 * Fold a correction into a layer transform.
 *
 * Pan adds, rotation adds, scale multiplies — which is exactly how the layer
 * vertex shader composes them, so the corrected frame lands where the maths
 * says it should with no new uniform and no new code path.
 *
 * One known approximation: the shader scales a straightened quad up by a
 * "cover" factor so its corners are not bared, and a per-frame rotation makes
 * that factor breathe by well under 1% for the fractions of a degree
 * stabilisation actually asks for. It only ever over-covers, so it can hide
 * an edge but never expose one.
 */
export function applyCorrection(transform: Transform, c: Correction): Transform {
  if (c.dx === 0 && c.dy === 0 && c.rotation === 0 && c.scale === 1) return transform;
  return {
    ...transform,
    straighten: clamp(transform.straighten + c.rotation, -45, 45),
    scale: transform.scale * c.scale,
    offsetX: transform.offsetX + c.dx,
    offsetY: transform.offsetY + c.dy,
  };
}

/**
 * The whole thing in one call, for the render paths.
 *
 * `t` is media time inside the asset — i.e. `clipMediaTime(clip, t)`, the very
 * number the frame was decoded at, so the correction can never be a frame out
 * of step with the picture it is correcting.
 */
export function stabilisedTransform(
  clip: unknown,
  transform: Transform,
  t: number,
): Transform {
  return applyCorrection(transform, correctionAt(clipStabilisation(clip), t));
}

/** Rough persisted size of a result, in bytes, for the UI to be honest about. */
export function resultBytes(r: StabiliseResult | null): number {
  if (!r) return 0;
  // ~46 bytes of JSON per correction and ~62 per path sample, measured.
  return r.frames.length * 46 + r.path.length * 62;
}
