/**
 * Motion tracking: follow a patch of picture through a shot.
 *
 * The editor already draws blur and pixelate masks over a rectangle, which is
 * useful for exactly as long as the face or the number plate underneath holds
 * still. This module is what turns that into a feature: pick the region once,
 * track it, and the mask goes where the subject goes.
 *
 * ## The algorithm, and why each piece earns its place
 *
 * **Normalised cross-correlation**, not sum-of-absolute-differences. NCC
 * subtracts the mean and divides by the standard deviation of both patches
 * before comparing them, so it is invariant to a brightness offset *and* to a
 * contrast change. A cloud crossing the sun, an auto-exposure step, a lamp
 * coming on — all of them move an SAD tracker straight off the subject and
 * leave NCC where it was. The peak value also falls out of the arithmetic in
 * -1..1, which is a confidence measure for free.
 *
 * **A two-level pyramid.** A full search at working resolution over a window
 * wide enough for real motion is tens of millions of multiplies a frame and
 * turns a ten-second clip into a coffee break. Searching a half-resolution
 * image first costs a quarter as much per candidate and a quarter as many
 * candidates for the same reach in real pixels — sixteen times cheaper — and
 * the full-resolution pass that follows only has to clean up ±2 pixels.
 *
 * **A slowly adapting template.** A template frozen at frame one loses the
 * subject as soon as they turn their head; a template replaced every frame
 * drifts, because each frame's small error becomes next frame's definition of
 * the subject, and after a hundred frames the tracker is confidently
 * following a patch of wall. Blending ~8% of the current patch in per frame
 * is slow enough that error does not compound and fast enough to survive a
 * gradual turn. It is also suspended whenever confidence is marginal, so a
 * blurred or half-occluded frame never gets written into the template.
 *
 * **Sub-pixel refinement.** The correlation surface near its peak is close to
 * a parabola; fitting one through the peak and its two neighbours on each
 * axis recovers the fraction of a pixel the integer search threw away.
 * Without it every frame rounds independently and the mask shivers by a pixel
 * in a way that reads as cheap even though the track is correct.
 *
 * **It admits when it is lost.** Confidence is the correlation peak. Two
 * consecutive frames below the threshold end the run, the frames in question
 * are trimmed off, and the caller is told why. A tracker that silently
 * wanders onto the background is worse than one that stops, because the user
 * only finds out after they have exported.
 *
 * ## Threading
 *
 * This runs on the main thread. A worker would need the decoder in there too
 * — `FrameSource` owns a `VideoDecoder` and its `VideoFrame`s, and shipping
 * frames across is a transfer per frame plus a second canvas — and doing that
 * without a build step for the worker module is not worth the complexity for
 * a pass that costs well under a millisecond a frame. Instead the loop hands
 * the event loop back every few frames through a `MessageChannel` macrotask
 * (not `setTimeout`, which clamps to 4ms once nested and would add seconds
 * over a long clip), so the UI keeps painting and the cancel button keeps
 * responding throughout.
 *
 * Every `VideoFrame` pulled from the source is closed in a `finally` before
 * anything else happens with it, including before any yield.
 *
 * ## Coordinates
 *
 * Everything public is **normalised to the source frame**: 0..1, origin
 * top-left, the same convention `types.ts` uses for `Crop`. `t` is the
 * asset's own media time in seconds, because that is what `FrameSource`
 * deals in; `applyTrackToOverlay` is where it becomes timeline time.
 */

import type { FrameSource } from "./frames";

/* ---------------------------------------------------------------------------
   Types
--------------------------------------------------------------------------- */

/** A rectangle on the source frame, normalised 0..1, origin top-left. */
export type TrackBox = { x: number; y: number; w: number; h: number };

export type TrackPoint = {
  /** Media time in the asset, seconds. */
  t: number;
  /** Centre of the tracked region, normalised to the source frame. */
  x: number;
  y: number;
  /** Size relative to the region as it was at the first frame. 1 = unchanged. */
  scale: number;
  /** Correlation peak, 0..1. Below ~0.5 the track is guessing. */
  confidence: number;
};

export type TrackStopReason = "done" | "lost" | "cancelled" | "unsupported" | "empty";

export type TrackResult = {
  frames: TrackPoint[];
  /** The region as it was handed in, so a re-track or a bake can reconstruct it. */
  box: TrackBox;
  reason: TrackStopReason;
  /** One sentence, fit to show the user. */
  message: string;
};

export type TrackOptions = {
  /** Longest side of the image the search runs on, in pixels. Default 512. */
  working?: number;
  /** Search reach per frame, as a fraction of the region's longest side. Default 0.75. */
  search?: number;
  /** Stop when the correlation peak stays under this. 0..1. Default 0.45. */
  minConfidence?: number;
  /** How much of the current patch is blended into the template each frame. Default 0.08. */
  adapt?: number;
  /** Fit a parabola to the correlation peak. Default true. */
  subPixel?: boolean;
  /** Also search ±2% of scale each frame, so a subject walking in stays locked. Default true. */
  scaleSearch?: boolean;
  /** Hard cap on frames, so a mis-click on a long clip cannot run away. Default 3000. */
  maxFrames?: number;
};

export type TrackProgress = {
  /** 0..1 across the requested range. */
  progress: number;
  /** Frames tracked so far. */
  frame: number;
  /** Media time of the frame just tracked. */
  t: number;
  /** Confidence of the frame just tracked. */
  confidence: number;
};

/* Tuning that is not worth a knob. */
/** Template side, in working pixels. 36 is enough texture to be distinctive
 *  and small enough that the coarse scan over a few thousand candidate
 *  positions stays inside a couple of milliseconds. */
const TEMPLATE_MAX = 28;
const TEMPLATE_MIN = 8;
/** Frames below threshold tolerated before giving up — one blink, not a trend. */
const GRACE = 2;
/** Yield to the event loop this often. */
const YIELD_EVERY = 4;

/* ---------------------------------------------------------------------------
   Grayscale working images
--------------------------------------------------------------------------- */

type Gray = { data: Float32Array; w: number; h: number };

type Scaler = {
  draw(src: CanvasImageSource, w: number, h: number): ImageData | null;
  dispose(): void;
};

/**
 * One reusable canvas for the whole run. `willReadFrequently` matters here:
 * without it a browser keeps the canvas on the GPU and every `getImageData`
 * is a synchronous readback, which is the single slowest thing this module
 * could possibly do.
 */
function makeScaler(): Scaler | null {
  type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  let canvas: HTMLCanvasElement | OffscreenCanvas | null = null;
  let ctx: Ctx | null = null;
  try {
    if (typeof OffscreenCanvas !== "undefined") {
      canvas = new OffscreenCanvas(1, 1);
      ctx = canvas.getContext("2d", { willReadFrequently: true }) as Ctx | null;
    }
    if (!ctx && typeof document !== "undefined") {
      canvas = document.createElement("canvas");
      ctx = canvas.getContext("2d", { willReadFrequently: true }) as Ctx | null;
    }
  } catch {
    return null;
  }
  if (!canvas || !ctx) return null;
  const c = canvas;
  const g = ctx;
  return {
    draw(src, w, h) {
      try {
        if (c.width !== w || c.height !== h) {
          c.width = w;
          c.height = h;
        }
        g.clearRect(0, 0, w, h);
        g.drawImage(src, 0, 0, w, h);
        return g.getImageData(0, 0, w, h);
      } catch {
        return null;
      }
    },
    dispose() {
      // Shrinking it releases the backing store immediately rather than at
      // the next GC, which matters when the next thing the user does is
      // export at 4K.
      try {
        c.width = 1;
        c.height = 1;
      } catch {
        /* nothing to do */
      }
    },
  };
}

/** Luma into a caller-owned buffer. Reusing it matters: a fresh Float32Array
 *  per frame is half a megabyte of garbage per frame, and the collector
 *  pauses it causes land in the middle of the UI's own frame budget. */
function toGray(pixels: ImageData, out: Float32Array): Gray {
  const { data, width, height } = pixels;
  for (let i = 0, o = 0; o < out.length; i += 4, o++) {
    out[o] = (data[i] * 0.2126 + data[i + 1] * 0.7152 + data[i + 2] * 0.0722) / 255;
  }
  return { data: out, w: width, h: height };
}

/** 2x2 box downsample into a caller-owned buffer. Averaging rather than
 *  dropping pixels keeps the coarse level's correlation peak in the same
 *  place the fine level's is. */
function halve(src: Gray, out: Float32Array): Gray {
  const w = Math.max(1, src.w >> 1);
  const h = Math.max(1, src.h >> 1);
  for (let j = 0; j < h; j++) {
    const r0 = (j * 2) * src.w;
    const r1 = Math.min(j * 2 + 1, src.h - 1) * src.w;
    for (let i = 0; i < w; i++) {
      const c0 = i * 2;
      const c1 = Math.min(c0 + 1, src.w - 1);
      out[j * w + i] =
        (src.data[r0 + c0] + src.data[r0 + c1] + src.data[r1 + c0] + src.data[r1 + c1]) * 0.25;
    }
  }
  return { data: out, w, h };
}

function at(g: Gray, x: number, y: number): number {
  const ix = x < 0 ? 0 : x >= g.w ? g.w - 1 : x;
  const iy = y < 0 ? 0 : y >= g.h ? g.h - 1 : y;
  return g.data[iy * g.w + ix];
}

function bilinear(g: Gray, px: number, py: number): number {
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const fx = px - x0;
  const fy = py - y0;
  const a = at(g, x0, y0);
  const b = at(g, x0 + 1, y0);
  const c = at(g, x0, y0 + 1);
  const d = at(g, x0 + 1, y0 + 1);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

/* ---------------------------------------------------------------------------
   The template and the correlation
--------------------------------------------------------------------------- */

/**
 * The patch being followed, stored zero-mean so the inner loop of the NCC is
 * a plain dot product.
 */
type Template = {
  /** Zero-mean samples, row-major, `tw` by `th`. */
  z: Float32Array;
  /** sqrt of the sum of squares of `z`. Zero for a featureless patch. */
  norm: number;
  tw: number;
  th: number;
  /** Working pixels between adjacent samples, at scale 1. */
  stepX: number;
  stepY: number;
};

function buildTemplate(raw: Float32Array, tw: number, th: number, stepX: number, stepY: number): Template {
  const n = tw * th;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += raw[i];
  const mean = sum / n;
  const z = new Float32Array(n);
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const v = raw[i] - mean;
    z[i] = v;
    sq += v * v;
  }
  return { z, norm: Math.sqrt(sq), tw, th, stepX, stepY };
}

/** The 2x2-averaged half-size twin, for the coarse level of the pyramid.
 *  Its step stays the same number because both the region and the image
 *  halve together — see the note in `trackRegion`. */
function halveTemplate(t: Template, raw: Float32Array): Template {
  const tw = Math.max(2, t.tw >> 1);
  const th = Math.max(2, t.th >> 1);
  const small = new Float32Array(tw * th);
  for (let j = 0; j < th; j++) {
    const r0 = Math.min(j * 2, t.th - 1) * t.tw;
    const r1 = Math.min(j * 2 + 1, t.th - 1) * t.tw;
    for (let i = 0; i < tw; i++) {
      const c0 = Math.min(i * 2, t.tw - 1);
      const c1 = Math.min(i * 2 + 1, t.tw - 1);
      small[j * tw + i] = (raw[r0 + c0] + raw[r0 + c1] + raw[r1 + c0] + raw[r1 + c1]) * 0.25;
    }
  }
  return buildTemplate(small, tw, th, (t.stepX * t.tw) / tw / 2, (t.stepY * t.th) / th / 2);
}

/** Sample the template's grid out of an image, into `out`. */
function gather(
  g: Gray, out: Float32Array,
  cx: number, cy: number, scale: number,
  tw: number, th: number, stepX: number, stepY: number,
  smooth: boolean,
): void {
  const sx = stepX * scale;
  const sy = stepY * scale;
  const ox = cx - ((tw - 1) / 2) * sx;
  const oy = cy - ((th - 1) / 2) * sy;
  let o = 0;
  for (let j = 0; j < th; j++) {
    const py = oy + j * sy;
    if (smooth) {
      for (let i = 0; i < tw; i++) out[o++] = bilinear(g, ox + i * sx, py);
    } else {
      const iy = Math.round(py);
      for (let i = 0; i < tw; i++) out[o++] = at(g, Math.round(ox + i * sx), iy);
    }
  }
}

/**
 * Zero-mean normalised cross-correlation of the template against the patch at
 * (cx, cy, scale). -1..1; 1 is a perfect match.
 *
 * Expanded so the patch's mean never has to be subtracted sample by sample:
 * because the template is already zero-mean, `sum(p_i * z_i)` is the whole
 * numerator, and the patch's variance comes from its running sum and sum of
 * squares in the same pass.
 */
function ncc(
  g: Gray, t: Template, scratch: Float32Array,
  cx: number, cy: number, scale: number, smooth: boolean,
): number {
  if (t.norm <= 1e-6) return 0;
  gather(g, scratch, cx, cy, scale, t.tw, t.th, t.stepX, t.stepY, smooth);
  const n = t.tw * t.th;
  let sp = 0;
  let sp2 = 0;
  let dot = 0;
  for (let i = 0; i < n; i++) {
    const v = scratch[i];
    sp += v;
    sp2 += v * v;
    dot += v * t.z[i];
  }
  const varp = sp2 - (sp * sp) / n;
  if (varp <= 1e-8) return 0;
  return dot / (Math.sqrt(varp) * t.norm);
}

/**
 * Where the peak of a parabola through three samples sits, as an offset in
 * -0.5..0.5 from the middle one. Flat or inverted triples give 0.
 */
function parabola(left: number, mid: number, right: number): number {
  const den = left - 2 * mid + right;
  if (!(Math.abs(den) > 1e-6)) return 0;
  const d = (0.5 * (left - right)) / den;
  return d > 0.5 ? 0.5 : d < -0.5 ? -0.5 : d;
}

/* ---------------------------------------------------------------------------
   Yielding
--------------------------------------------------------------------------- */

/**
 * Hand the event loop back without `setTimeout`'s 4ms nesting clamp, which
 * over a thousand frames would be four seconds of doing nothing.
 */
function yieldNow(): Promise<void> {
  if (typeof MessageChannel === "undefined") return Promise.resolve();
  return new Promise<void>((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      ch.port1.close();
      resolve();
    };
    ch.port2.postMessage(0);
  });
}

/* ---------------------------------------------------------------------------
   trackRegion
--------------------------------------------------------------------------- */

/**
 * Follow `box` from media time `from` to `to`.
 *
 * Returns rather than throws for every failure a user can cause: a browser
 * with no `VideoFrame`, an asset that will not decode, a region with no
 * texture in it. `reason` says which, and `message` is already written for
 * the panel to show.
 */
export async function trackRegion(
  source: FrameSource,
  box: TrackBox,
  from: number,
  to: number,
  opts: TrackOptions = {},
  onProgress?: (p: TrackProgress) => void,
  signal?: AbortSignal,
): Promise<TrackResult> {
  const working = clampNum(opts.working ?? 512, 160, 1280);
  const searchFrac = clampNum(opts.search ?? 0.75, 0.15, 2);
  const minConfidence = clampNum(opts.minConfidence ?? 0.45, 0.05, 0.95);
  const adapt = clampNum(opts.adapt ?? 0.08, 0, 0.5);
  const subPixel = opts.subPixel !== false;
  const scaleSearch = opts.scaleSearch !== false;
  const maxFrames = Math.max(1, Math.round(opts.maxFrames ?? 3000));

  const norm: TrackBox = {
    x: clampNum(box.x, 0, 1),
    y: clampNum(box.y, 0, 1),
    w: clampNum(box.w, 0.01, 1),
    h: clampNum(box.h, 0.01, 1),
  };
  const fail = (reason: TrackStopReason, message: string): TrackResult => ({
    frames: [], box: norm, reason, message,
  });

  if (!(to > from)) return fail("empty", "There is nothing after the playhead to track.");
  if (typeof VideoFrame === "undefined") {
    return fail("unsupported", "This browser cannot read individual video frames.");
  }
  const scaler = makeScaler();
  if (!scaler) return fail("unsupported", "This browser would not give us a canvas to measure on.");

  const points: TrackPoint[] = [];
  let reason: TrackStopReason = "done";
  let message = "";

  // State carried frame to frame.
  let fine: Template | null = null;
  let coarse: Template | null = null;
  let rawTemplate: Float32Array | null = null;
  let scratchFine: Float32Array | null = null;
  let scratchCoarse: Float32Array | null = null;
  let W = 0;
  let H = 0;
  let cx = 0;
  let cy = 0;
  let scale = 1;
  let vx = 0;
  let vy = 0;
  let misses = 0;
  let count = 0;
  const grid = new Float32Array(25);
  let grayBuf: Float32Array | null = null;
  let halfBuf: Float32Array | null = null;

  try {
    const cell = new Float32Array(25);
    for await (const frame of source.frames(from, to, signal)) {
      let gray: Gray | null = null;
      let t = from;
      try {
        t = frame.timestamp / 1e6;
        if (W === 0) {
          const fw = frame.displayWidth || frame.codedWidth;
          const fh = frame.displayHeight || frame.codedHeight;
          const k = Math.min(1, working / Math.max(1, Math.max(fw, fh)));
          W = Math.max(16, Math.round(fw * k));
          H = Math.max(16, Math.round(fh * k));
        }
        if (!grayBuf || grayBuf.length !== W * H) grayBuf = new Float32Array(W * H);
        const pixels = scaler.draw(frame, W, H);
        gray = pixels ? toGray(pixels, grayBuf) : null;
      } finally {
        // Before anything else, and before any yield: a held VideoFrame
        // starves the decoder and on some builds stalls the whole pipeline.
        frame.close();
      }
      if (signal?.aborted) {
        reason = "cancelled";
        break;
      }
      if (!gray) {
        reason = "unsupported";
        message = "That video's frames could not be read into a canvas.";
        break;
      }

      if (!fine) {
        /* ---- first frame: cut the template ---------------------------- */
        const bw = Math.max(2, norm.w * W);
        const bh = Math.max(2, norm.h * H);
        const tw = Math.round(clampNum(bw, TEMPLATE_MIN, TEMPLATE_MAX));
        const th = Math.round(clampNum(bh, TEMPLATE_MIN, TEMPLATE_MAX));
        cx = (norm.x + norm.w / 2) * W;
        cy = (norm.y + norm.h / 2) * H;
        rawTemplate = new Float32Array(tw * th);
        gather(gray, rawTemplate, cx, cy, 1, tw, th, bw / tw, bh / th, true);
        fine = buildTemplate(rawTemplate, tw, th, bw / tw, bh / th);
        if (fine.norm / Math.sqrt(tw * th) < 0.012) {
          // A flat patch — a clear sky, a white wall — correlates equally
          // well with everywhere, and the track would be noise. Saying so
          // now is kinder than producing a path that wanders.
          reason = "lost";
          message = "That region has too little detail to follow. Pick something with an edge in it.";
          break;
        }
        coarse = halveTemplate(fine, rawTemplate);
        scratchFine = new Float32Array(fine.tw * fine.th);
        scratchCoarse = new Float32Array(coarse.tw * coarse.th);
        points.push({
          t,
          x: norm.x + norm.w / 2,
          y: norm.y + norm.h / 2,
          scale: 1,
          confidence: 1,
        });
        count++;
        onProgress?.({ progress: 0, frame: 1, t, confidence: 1 });
        continue;
      }

      if (!coarse || !scratchFine || !scratchCoarse || !rawTemplate) break;

      /* ---- coarse pass: half resolution, wide window ------------------ */
      const halfLen = Math.max(1, gray.w >> 1) * Math.max(1, gray.h >> 1);
      if (!halfBuf || halfBuf.length !== halfLen) halfBuf = new Float32Array(halfLen);
      const half = halve(gray, halfBuf);
      const reach = Math.round(
        clampNum((searchFrac * Math.max(fine.tw * fine.stepX, fine.th * fine.stepY) * scale) / 2, 3, 26),
      );
      // Constant velocity is a much better guess than "where it was", and it
      // is what lets a modest search window keep up with a pan.
      let px = cx + vx * 0.85;
      let py = cy + vy * 0.85;
      let bestX = px / 2;
      let bestY = py / 2;
      let bestC = -2;
      for (let dy = -reach; dy <= reach; dy++) {
        for (let dx = -reach; dx <= reach; dx++) {
          const s = ncc(half, coarse, scratchCoarse, px / 2 + dx, py / 2 + dy, scale, false);
          if (s > bestC) {
            bestC = s;
            bestX = px / 2 + dx;
            bestY = py / 2 + dy;
          }
        }
      }
      px = bestX * 2;
      py = bestY * 2;

      /* ---- fine pass: full working resolution, ±2px, ±2% of scale ----- */
      const scales = scaleSearch ? [scale * 0.98, scale, scale * 1.02] : [scale];
      let fx = px;
      let fy = py;
      let fs = scale;
      let fc = -2;
      let gi = -1;
      for (let si = 0; si < scales.length; si++) {
        const s = scales[si];
        let localBest = -2;
        let localIx = 0;
        let localIy = 0;
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const v = ncc(gray, fine, scratchFine, px + dx, py + dy, s, true);
            cell[(dy + 2) * 5 + (dx + 2)] = v;
            if (v > localBest) {
              localBest = v;
              localIx = dx;
              localIy = dy;
            }
          }
        }
        if (localBest > fc) {
          fc = localBest;
          fx = px + localIx;
          fy = py + localIy;
          fs = s;
          gi = (localIy + 2) * 5 + (localIx + 2);
          grid.set(cell);
        }
      }

      /* ---- sub-pixel ------------------------------------------------- */
      if (subPixel && gi >= 0) {
        const gx = gi % 5;
        const gy = (gi / 5) | 0;
        if (gx > 0 && gx < 4) fx += parabola(grid[gy * 5 + gx - 1], grid[gi], grid[gy * 5 + gx + 1]);
        if (gy > 0 && gy < 4) fy += parabola(grid[(gy - 1) * 5 + gx], grid[gi], grid[(gy + 1) * 5 + gx]);
      }

      const confidence = Math.max(0, Math.min(1, fc));
      if (confidence < minConfidence) {
        misses++;
        if (misses > GRACE) {
          reason = "lost";
          message = `Lost the subject at ${t.toFixed(2)}s — the match fell to ${(confidence * 100) | 0}%.`;
          break;
        }
      } else {
        misses = 0;
      }

      vx = fx - cx;
      vy = fy - cy;
      cx = clampNum(fx, 0, W);
      cy = clampNum(fy, 0, H);
      scale = clampNum(fs, 0.25, 4);
      points.push({ t, x: cx / W, y: cy / H, scale, confidence });
      count++;

      /* ---- adapt the template ---------------------------------------- */
      // Only on a frame we believe. Folding a doubtful match in is how a
      // tracker talks itself onto the background one frame at a time.
      if (adapt > 0 && confidence >= minConfidence + 0.1) {
        gather(gray, scratchFine, cx, cy, scale, fine.tw, fine.th, fine.stepX, fine.stepY, true);
        for (let i = 0; i < rawTemplate.length; i++) {
          rawTemplate[i] = rawTemplate[i] * (1 - adapt) + scratchFine[i] * adapt;
        }
        fine = buildTemplate(rawTemplate, fine.tw, fine.th, fine.stepX, fine.stepY);
        coarse = halveTemplate(fine, rawTemplate);
      }

      onProgress?.({
        progress: clampNum((t - from) / Math.max(1e-6, to - from), 0, 1),
        frame: count,
        t,
        confidence,
      });

      if (count >= maxFrames) {
        message = `Stopped after ${maxFrames} frames.`;
        break;
      }
      if (count % YIELD_EVERY === 0) await yieldNow();
      if (signal?.aborted) {
        reason = "cancelled";
        break;
      }
    }
  } catch (err) {
    if (signal?.aborted) {
      reason = "cancelled";
    } else {
      reason = "unsupported";
      message = err instanceof Error ? err.message : "That clip could not be read frame by frame.";
    }
  } finally {
    scaler.dispose();
  }

  // Trim the doubtful tail: if we gave up, the last frames are the ones that
  // were wrong, and leaving them in puts the mask somewhere the user will
  // have to notice and undo.
  if (reason === "lost") {
    while (points.length > 1 && points[points.length - 1].confidence < minConfidence) points.pop();
  }
  if (points.length === 0 && reason === "done") {
    reason = "empty";
    message = "No frames came back for that range.";
  }
  if (!message) {
    message =
      reason === "cancelled"
        ? `Cancelled after ${points.length} frames.`
        : `Tracked ${points.length} frames.`;
  }
  return { frames: points, box: norm, reason, message };
}

function clampNum(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

/* ---------------------------------------------------------------------------
   Smoothing
--------------------------------------------------------------------------- */

/**
 * Take the tremble out of a path.
 *
 * Repeated [1,2,1]/4 passes rather than one wide kernel: each pass is three
 * multiplies per sample, the result approaches a Gaussian after three or
 * four of them, and the ends clamp instead of pulling towards zero — which a
 * naive moving average does, dragging the first and last few frames of the
 * track off the subject.
 *
 * `strength` is 0..1. Confidence and timestamps are carried through
 * untouched: smoothing changes where the mask sits, not how much the tracker
 * believed itself.
 */
export function smoothTrack(result: TrackResult, strength: number): TrackResult {
  const s = clampNum(strength, 0, 1);
  const n = result.frames.length;
  const passes = Math.round(s * 6);
  if (passes <= 0 || n < 3) return result;

  let xs = Float64Array.from(result.frames, (p) => p.x);
  let ys = Float64Array.from(result.frames, (p) => p.y);
  let ss = Float64Array.from(result.frames, (p) => p.scale);
  for (let i = 0; i < passes; i++) {
    xs = blur121(xs);
    ys = blur121(ys);
    ss = blur121(ss);
  }
  return {
    ...result,
    frames: result.frames.map((p, i) => ({ ...p, x: xs[i], y: ys[i], scale: ss[i] })),
  };
}

function blur121(src: Float64Array<ArrayBufferLike>): Float64Array<ArrayBuffer> {
  const n = src.length;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = src[i > 0 ? i - 1 : 0];
    const b = src[i];
    const c = src[i < n - 1 ? i + 1 : n - 1];
    out[i] = (a + 2 * b + c) * 0.25;
  }
  return out;
}

/* ---------------------------------------------------------------------------
   Baking a track onto an overlay
--------------------------------------------------------------------------- */

/**
 * One sample of a baked path. Lives on an overlay as `overlay.path`.
 *
 * `t` is **timeline** seconds, so the drawing code can look it up with the
 * same clock it uses for everything else. `x` and `y` are the overlay's
 * centre in its own normalised output-frame space, and `scale` multiplies its
 * `w` and `h`.
 */
export type OverlayPathPoint = { t: number; x: number; y: number; scale: number };

/** The minimum shape `applyTrackToOverlay` needs. Any `Overlay` satisfies it. */
type Positioned = { x: number; y: number; start: number; end: number };

export type BakeOptions = {
  /**
   * Seconds to add to each track time to reach timeline time. For a clip
   * playing at 1x that is `clip.start - clip.inPoint`.
   */
  offset?: number;
  /**
   * Source-frame normalised coordinates to output-frame normalised ones.
   * The identity is right whenever the clip fills the frame at the same
   * aspect, which is the common case; a letterboxed or cropped clip needs a
   * real mapping and the caller is the only one that knows it.
   */
  map?: (x: number, y: number) => { x: number; y: number };
  /** Drop samples below this confidence before baking. Default 0. */
  minConfidence?: number;
};

/**
 * Bake a track onto an overlay's position over time.
 *
 * The overlay's static `x`/`y` are moved to where the subject is at the
 * overlay's own `start`, and the full path is attached as `path`. Setting
 * both is deliberate: the static pair is what every existing code path
 * already honours, so the mask lands on the subject even before the drawing
 * code learns about `path`, and nothing about this is a cliff if the
 * integration lands in two steps.
 */
export function applyTrackToOverlay<O extends Positioned>(
  overlay: O,
  result: TrackResult,
  options: BakeOptions = {},
): O & { path: OverlayPathPoint[] } {
  const offset = options.offset ?? 0;
  const map = options.map ?? ((x: number, y: number) => ({ x, y }));
  const floor = options.minConfidence ?? 0;

  const path: OverlayPathPoint[] = [];
  const base = result.frames.find((p) => p.confidence >= floor)?.scale ?? 1;
  for (const p of result.frames) {
    if (p.confidence < floor) continue;
    const m = map(p.x, p.y);
    path.push({ t: p.t + offset, x: m.x, y: m.y, scale: base > 1e-6 ? p.scale / base : 1 });
  }
  if (path.length === 0) return { ...overlay, path };

  const here = pathAt(path, overlay.start);
  return { ...overlay, x: here.x, y: here.y, path };
}

/**
 * The position a baked path holds at time `t`, linearly interpolated and
 * held flat outside its ends.
 *
 * Exported because the overlay painter needs exactly this and should not
 * grow its own copy: a painter that interpolates differently from the baker
 * is a preview that disagrees with the export.
 */
export function pathAt(path: OverlayPathPoint[], t: number): { x: number; y: number; scale: number } {
  if (path.length === 0) return { x: 0.5, y: 0.5, scale: 1 };
  if (t <= path[0].t) return { x: path[0].x, y: path[0].y, scale: path[0].scale };
  const last = path[path.length - 1];
  if (t >= last.t) return { x: last.x, y: last.y, scale: last.scale };

  // Binary search: a four-minute track is thousands of samples and the
  // painter asks on every frame of the export.
  let lo = 0;
  let hi = path.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (path[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = path[lo];
  const b = path[hi];
  const span = b.t - a.t;
  const k = span > 1e-9 ? (t - a.t) / span : 0;
  return {
    x: a.x + (b.x - a.x) * k,
    y: a.y + (b.y - a.y) * k,
    scale: a.scale + (b.scale - a.scale) * k,
  };
}

/** Lowest, mean and final confidence of a track, for a readout. */
export function trackConfidence(result: TrackResult): { min: number; mean: number; last: number } {
  const f = result.frames;
  if (f.length === 0) return { min: 0, mean: 0, last: 0 };
  let min = 1;
  let sum = 0;
  for (const p of f) {
    if (p.confidence < min) min = p.confidence;
    sum += p.confidence;
  }
  return { min, mean: sum / f.length, last: f[f.length - 1].confidence };
}
