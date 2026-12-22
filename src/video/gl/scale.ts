/**
 * Choosing how to get from the source size to the output size.
 *
 * Two facts drive everything here:
 *
 *  - **Upscaling** past about 1.3x is where a bilinear stretch starts to look
 *    like a bilinear stretch. Below that nobody can tell and the cheap path
 *    is the right one; above it, Lanczos-3 is worth the taps.
 *  - **Downscaling** by a lot with a single wide kernel is both slow and
 *    wrong-looking: the tap count grows with the ratio, and at 4K -> 720p a
 *    27-tap kernel is asking one pass to do the job of a proper pyramid.
 *    Halving with an exact box filter costs four taps a pixel and throws away
 *    exactly the frequencies that would otherwise alias, so we halve while
 *    the remaining ratio is still above 2 and let the real kernel do the last
 *    stretch.
 *
 * Pure functions, no GL — the renderer asks, then runs what it is told. That
 * also makes the policy testable without a canvas.
 */

import type { ScaleKernel } from "../types";

/** The scale factor the output asks of the source, per axis, as one number. */
function factor(srcW: number, srcH: number, dstW: number, dstH: number): number {
  const fx = dstW / Math.max(1, srcW);
  const fy = dstH / Math.max(1, srcH);
  // Take the axis that is stretched most: that is the one that will show it.
  return Math.max(fx, fy);
}

/**
 * The kernel actually worth running, given what was asked for.
 *
 * "none" is honoured as written — it is the user saying "don't spend time on
 * this" — but "bicubic" is quietly promoted to Lanczos on a big upscale,
 * because that is the one case where the difference is plainly visible and
 * the cost is a few milliseconds a frame.
 */
export function pickKernel(
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  requested: ScaleKernel,
): ScaleKernel {
  if (srcW <= 0 || srcH <= 0 || dstW <= 0 || dstH <= 0) return "none";
  if (srcW === dstW && srcH === dstH) return "none";
  if (requested === "none") return "none";

  const f = factor(srcW, srcH, dstW, dstH);

  // Barely a resize: a GPU bilinear tap is indistinguishable and free.
  if (f > 0.97 && f < 1.03) return "none";

  if (f > 1.3) return "lanczos";
  return requested;
}

/** What `present` should actually do to get from source to destination. */
export type ResamplePlan = {
  /** Exact 2x box reductions to run before the kernel. */
  halvings: number;
  /** Size after those halvings — the input the kernel sees. */
  interW: number;
  interH: number;
  kernel: ScaleKernel;
  /** True when nothing at all needs to happen. */
  identity: boolean;
};

/**
 * Work out the pyramid. We only halve while *both* axes stay at or above the
 * destination: halving past it would throw away detail the kernel still
 * wants, which is the classic way a "two-step downscale" ends up softer than
 * the one-step version it was meant to beat.
 */
export function planResample(
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  requested: ScaleKernel,
): ResamplePlan {
  const kernel = pickKernel(srcW, srcH, dstW, dstH, requested);
  let w = Math.max(1, Math.round(srcW));
  let h = Math.max(1, Math.round(srcH));
  let halvings = 0;

  if (kernel !== "none") {
    // Leave at least a 1.0..2.0 ratio for the kernel to finish with.
    while (halvings < 4 && w >= dstW * 2 && h >= dstH * 2 && w > 2 && h > 2) {
      w = Math.max(1, w >> 1);
      h = Math.max(1, h >> 1);
      halvings++;
    }
  }

  const identity = kernel === "none" && halvings === 0 && w === dstW && h === dstH;
  return { halvings, interW: w, interH: h, kernel, identity };
}

/**
 * Unsharp radius and amount tuned for the scale factor.
 *
 * An upscale needs a wider radius (the detail it is trying to restore is now
 * spread over more pixels) and a downscale needs a narrow, gentle one, because
 * the resample itself already lost the frequencies a wide mask would chase —
 * pushing hard there just builds halos on top of the softening.
 */
export function sharpenForScale(
  amount01: number,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): { sigma: number; amount: number; threshold: number } {
  const f = factor(srcW, srcH, dstW, dstH);
  const sigma = f >= 1 ? Math.min(2.4, 0.6 + (f - 1) * 0.8) : 0.55;
  const amount = amount01 * (f >= 1 ? 1.5 : 1.0);
  // Noise rides at a higher level on a downscaled frame per unit of detail,
  // so the gate has to sit a little higher there.
  const threshold = f >= 1 ? 0.006 : 0.010;
  return { sigma, amount, threshold };
}
