/**
 * Making an image bigger, honestly.
 *
 * There is no neural network in this file and nothing is downloaded. What is
 * here is classical resampling done properly, which is a long way better than
 * `ctx.drawImage` and better than most of what the free sites do — but it
 * cannot invent detail that the sensor never recorded. Every claim this module
 * supports is a claim about *filtering*, not about *inventing*.
 *
 * Three decisions carry most of the quality:
 *
 *  - **A real reconstruction filter, applied separably.** Lanczos3 is a sinc
 *    windowed by a wider sinc: it passes frequencies the image actually has and
 *    stops abruptly above them, which is why edges come out crisp instead of
 *    smeared. Its support is 3 source pixels, so a naive 2-D implementation
 *    would touch 6x6 = 36 taps per output pixel. Because the kernel is
 *    separable we do a horizontal pass then a vertical pass and touch 6 + 6,
 *    linear in the radius rather than quadratic. That is the whole reason a
 *    good filter is affordable on a phone.
 *
 *  - **Premultiplied alpha.** Filtering straight (non-premultiplied) RGBA mixes
 *    the colour of fully transparent pixels — usually black, because that is
 *    what a cleared canvas holds — into the colour of their visible
 *    neighbours. The result is the dark fringe you see around cut-out PNGs on
 *    most sites. Multiplying colour by alpha before filtering and dividing it
 *    back out afterwards makes the transparent pixels contribute nothing,
 *    which is the correct answer.
 *
 *  - **Clamping, and being up front about why it is needed.** Lanczos and
 *    bicubic both have negative lobes, so near a hard edge they *overshoot*:
 *    the arithmetic asks for values below 0 and above 255. Clamping is what
 *    turns that into a visible light-and-dark rim — ringing. It is the price
 *    of the sharpness and it is not a bug; bilinear has no negative lobe and no
 *    ringing, and also no bite. The UI says so.
 *
 * Optionally the resample runs in **linear light**: sRGB values are decoded to
 * light intensity, filtered, and re-encoded. Averaging gamma-encoded numbers is
 * averaging the wrong quantity, and it is most visible where light and dark
 * meet. It costs a little speed and it is off by default only because the sRGB
 * path is the one people compare against.
 *
 * Sharpening lives here too, because resampling and sharpening are one
 * operation in practice: any reconstruction filter is a low-pass filter, so
 * everything comes out of it slightly soft, and unsharp masking is how the
 * apparent detail is put back.
 */

/* ---------------------------------------------------------------- kernels -- */

export type Kernel = "bilinear" | "bicubic" | "lanczos3";

export type KernelInfo = {
  id: Kernel;
  label: string;
  /** Half-width of the filter in source pixels. Taps per axis is 2 x support. */
  support: number;
  /** Whether the kernel has negative lobes, i.e. whether it can ring. */
  rings: boolean;
  note: string;
};

export const KERNELS: readonly KernelInfo[] = [
  {
    id: "bilinear",
    label: "Bilinear",
    support: 1,
    rings: false,
    note: "Two taps per axis. Never rings, never overshoots, and loses the most detail — a straight weighted average of the nearest pixels. Useful as the baseline you are comparing against.",
  },
  {
    id: "bicubic",
    label: "Bicubic",
    support: 2,
    rings: true,
    note: "Four taps per axis (Catmull-Rom). The standard compromise: clearly sharper than bilinear, mild overshoot at hard edges.",
  },
  {
    id: "lanczos3",
    label: "Lanczos 3",
    support: 3,
    rings: true,
    note: "Six taps per axis, a windowed sinc. The sharpest of the three and the slowest. Can show a faint light/dark rim along very hard edges — that is ringing, and it is inherent to the filter.",
  },
];

export function kernelInfo(id: Kernel): KernelInfo {
  const k = KERNELS.find((x) => x.id === id);
  if (!k) throw new Error(`Unknown kernel: ${String(id)}`);
  return k;
}

function triangle(x: number): number {
  const t = Math.abs(x);
  return t < 1 ? 1 - t : 0;
}

/** Catmull-Rom, the a = -0.5 member of the cubic family. Interpolating. */
function catmullRom(x: number): number {
  const t = Math.abs(x);
  if (t < 1) return 1.5 * t * t * t - 2.5 * t * t + 1;
  if (t < 2) return -0.5 * t * t * t + 2.5 * t * t - 4 * t + 2;
  return 0;
}

function sinc(x: number): number {
  if (x === 0) return 1;
  const p = Math.PI * x;
  return Math.sin(p) / p;
}

/** sinc(x) windowed by sinc(x/3): the ideal filter, cut off at three lobes. */
function lanczos3(x: number): number {
  const t = Math.abs(x);
  if (t >= 3) return 0;
  return sinc(t) * sinc(t / 3);
}

function kernelFn(id: Kernel): (x: number) => number {
  if (id === "bilinear") return triangle;
  if (id === "bicubic") return catmullRom;
  return lanczos3;
}

/* ------------------------------------------------------------ colour LUTs -- */

const INV255 = 1 / 255;

/** sRGB byte -> linear light, 0..1. 256 entries, so this is free at run time. */
const SRGB_TO_LINEAR = (() => {
  const t = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const v = i * INV255;
    t[i] = v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  }
  return t;
})();

/** Straight 0..255 as floats, for the non-linear path. Same shape, no branch. */
const IDENTITY = (() => {
  const t = new Float32Array(256);
  for (let i = 0; i < 256; i++) t[i] = i;
  return t;
})();

/* Linear light -> sRGB is a pow() per channel per pixel, which at 50 megapixels
   is 150 million calls. The curve is smooth, so a 4096-entry table with linear
   interpolation between entries reproduces it to well under a code value. */
const ENCODE_STEPS = 4096;
const ENCODE_LUT = (() => {
  const t = new Float32Array(ENCODE_STEPS + 1);
  for (let i = 0; i <= ENCODE_STEPS; i++) {
    const v = i / ENCODE_STEPS;
    const s = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
    t[i] = s * 255;
  }
  return t;
})();

function linearToSrgb255(v: number): number {
  if (v <= 0) return 0;
  if (v >= 1) return 255;
  const f = v * ENCODE_STEPS;
  const i = f | 0;
  const frac = f - i;
  return ENCODE_LUT[i] + (ENCODE_LUT[i + 1] - ENCODE_LUT[i]) * frac;
}

/* ---------------------------------------------------------------- weights -- */

type Weights = {
  /** Source indices for output i live at [i*stride, i*stride + counts[i]). */
  indices: Int32Array;
  weights: Float32Array;
  counts: Int32Array;
  stride: number;
};

/**
 * Precompute, for every output position along one axis, which source samples
 * feed it and with what weight. Doing this once per axis rather than per pixel
 * is the difference between a second and a minute.
 *
 * When minifying (ratio < 1) the filter is *widened* by 1/ratio so that it
 * averages every source pixel that falls into an output pixel. Skipping this is
 * the classic one-step-downscale aliasing bug.
 */
function computeWeights(srcLen: number, dstLen: number, id: Kernel): Weights {
  const f = kernelFn(id);
  const support = kernelInfo(id).support;
  const ratio = dstLen / srcLen;
  const filterScale = ratio < 1 ? 1 / ratio : 1;
  const reach = support * filterScale;
  const stride = Math.ceil(reach * 2) + 2;

  const indices = new Int32Array(dstLen * stride);
  const weights = new Float32Array(dstLen * stride);
  const counts = new Int32Array(dstLen);
  const invScale = 1 / filterScale;

  for (let i = 0; i < dstLen; i++) {
    // Pixel centres, not pixel corners: output i covers source [i/ratio,
    // (i+1)/ratio), whose centre sits at (i + 0.5)/ratio - 0.5.
    const centre = (i + 0.5) / ratio - 0.5;
    const left = Math.ceil(centre - reach);
    const right = Math.floor(centre + reach);
    const base = i * stride;

    let n = 0;
    let sum = 0;
    for (let j = left; j <= right && n < stride; j++) {
      const w = f((j - centre) * invScale);
      if (w === 0) continue;
      // Clamp at the edges: the outermost row/column is repeated outwards,
      // which is the least surprising of the bad options (wrapping bleeds the
      // far edge in, zeroing darkens the border).
      indices[base + n] = j < 0 ? 0 : j >= srcLen ? srcLen - 1 : j;
      weights[base + n] = w;
      sum += w;
      n++;
    }

    // Normalise so every output pixel is a true weighted average. Without this
    // a Lanczos pass drifts in brightness, worst at the edges where taps were
    // clamped onto the same sample.
    if (sum !== 0) {
      const inv = 1 / sum;
      for (let k = 0; k < n; k++) weights[base + k] *= inv;
    }
    counts[i] = n;
  }

  return { indices, weights, counts, stride };
}

/* -------------------------------------------------------------- resampling -- */

export type ResampleOptions = {
  /** Default "lanczos3". */
  kernel?: Kernel;
  /** Filter light rather than gamma-encoded numbers. Default false. */
  linearLight?: boolean;
};

/** Anything with the shape of an ImageData; lets callers pass plain buffers. */
export type Pixels = {
  data: Uint8ClampedArray;
  width: number;
  height: number;
};

/* `ImageData` will only take a view onto a plain ArrayBuffer, never a shared
   one, so the buffer type has to be named here. */
function makeImageData(
  data: Uint8ClampedArray<ArrayBuffer>,
  w: number,
  h: number,
): ImageData {
  return new ImageData(data, w, h);
}

/** Output rows handled per band. See the note in `resample`. */
const BAND_ROWS = 64;

/**
 * Resample `src` to exactly `dstW` x `dstH`.
 *
 * Alpha is premultiplied for the duration and divided back out at the end, so
 * transparent regions cannot darken their neighbours. Out-of-range values from
 * the negative lobes are clamped at the last moment, after un-premultiplying,
 * so clamping never distorts the colour/alpha relationship.
 *
 * The horizontal pass is done in **bands** rather than over the whole image.
 * The obvious implementation keeps a Float32 intermediate of dstW x srcH x 4,
 * which for an 8000 x 6000 result is 384 MB of scratch on top of the result
 * itself — enough to lose the tab. Working a few dozen output rows at a time
 * needs only the source rows those rows draw from, so the scratch buffer is a
 * couple of megabytes whatever the image size, and the only large allocation
 * left is the output. The arithmetic is identical; nothing is approximated.
 */
export function resample(
  src: Pixels,
  dstW: number,
  dstH: number,
  opts: ResampleOptions = {},
): ImageData {
  const { width: srcW, height: srcH, data: sd } = src;
  if (!(srcW > 0 && srcH > 0)) throw new Error("Cannot resample an empty image.");
  if (!(dstW > 0 && dstH > 0)) throw new Error("Output size must be at least 1 x 1 pixel.");

  const kernel = opts.kernel ?? "lanczos3";
  const linear = opts.linearLight ?? false;
  const decode = linear ? SRGB_TO_LINEAR : IDENTITY;

  const hx = computeWeights(srcW, dstW, kernel);
  const vy = computeWeights(srcH, dstH, kernel);

  // `new ArrayBuffer(n)` rather than the length overload: it is the only way to
  // get a Uint8ClampedArray<ArrayBuffer>, which is what `new ImageData` accepts.
  const out = new Uint8ClampedArray(new ArrayBuffer(dstW * dstH * 4));
  const acc = new Float32Array(dstW * 4);
  const maxValue = linear ? 1 : 255;

  // Worst case source rows a band can reach, with slack for the filter tails.
  const bandSrcRows = Math.min(
    srcH,
    Math.ceil((BAND_ROWS * srcH) / dstH) + vy.stride + 2,
  );
  const tmp = new Float32Array(dstW * bandSrcRows * 4);
  const rowStride = dstW * 4;

  for (let y0 = 0; y0 < dstH; y0 += BAND_ROWS) {
    const y1 = Math.min(dstH, y0 + BAND_ROWS);

    // Which source rows does this band of output rows actually read?
    let sMin = srcH - 1;
    let sMax = 0;
    for (let y = y0; y < y1; y++) {
      const base = y * vy.stride;
      for (let k = 0; k < vy.counts[y]; k++) {
        const r = vy.indices[base + k];
        if (r < sMin) sMin = r;
        if (r > sMax) sMax = r;
      }
    }

    // Horizontal pass for just those rows.
    for (let sy = sMin; sy <= sMax; sy++) {
      const srow = sy * srcW * 4;
      const trow = (sy - sMin) * rowStride;
      for (let x = 0; x < dstW; x++) {
        const base = x * hx.stride;
        const n = hx.counts[x];
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        for (let k = 0; k < n; k++) {
          const si = srow + hx.indices[base + k] * 4;
          const w = hx.weights[base + k];
          // Premultiply here rather than in a separate pass: it costs one
          // multiply per tap and saves a full float copy of the source.
          const av = sd[si + 3] * INV255;
          const wa = w * av;
          r += decode[sd[si]] * wa;
          g += decode[sd[si + 1]] * wa;
          b += decode[sd[si + 2]] * wa;
          a += wa;
        }
        const ti = trow + x * 4;
        tmp[ti] = r;
        tmp[ti + 1] = g;
        tmp[ti + 2] = b;
        tmp[ti + 3] = a;
      }
    }

    // Vertical pass, straight into the output bytes. Taps are the outer loop
    // so the inner loop walks two buffers forwards — several times faster than
    // gathering a column per output pixel.
    for (let y = y0; y < y1; y++) {
      acc.fill(0);
      const base = y * vy.stride;
      const n = vy.counts[y];
      for (let k = 0; k < n; k++) {
        const w = vy.weights[base + k];
        const srow = (vy.indices[base + k] - sMin) * rowStride;
        for (let i = 0, j = srow; i < rowStride; i++, j++) {
          acc[i] += tmp[j] * w;
        }
      }

      const orow = y * rowStride;
      for (let x = 0; x < dstW; x++) {
        const i = x * 4;
        const o = orow + i;
        let a = acc[i + 3];
        if (a <= 0) {
          // Fully transparent: colour is meaningless, and dividing by ~0 would
          // amplify ringing into wild colours. Write transparent black.
          out[o] = 0;
          out[o + 1] = 0;
          out[o + 2] = 0;
          out[o + 3] = 0;
          continue;
        }
        if (a > 1) a = 1;
        const inv = 1 / a;
        const r = acc[i] * inv;
        const g = acc[i + 1] * inv;
        const b = acc[i + 2] * inv;
        if (linear) {
          out[o] = linearToSrgb255(r);
          out[o + 1] = linearToSrgb255(g);
          out[o + 2] = linearToSrgb255(b);
        } else {
          // Uint8ClampedArray rounds and clamps for us; naming the ceiling
          // keeps the two branches symmetrical.
          out[o] = r > maxValue ? maxValue : r;
          out[o + 1] = g > maxValue ? maxValue : g;
          out[o + 2] = b > maxValue ? maxValue : b;
        }
        out[o + 3] = a * 255;
      }
    }
  }

  return makeImageData(out, dstW, dstH);
}

/* -------------------------------------------------------------- sharpening -- */

export type SharpenOptions = {
  /** Gaussian sigma in output pixels. 0 disables. Useful range 0.3 - 3. */
  radius: number;
  /** Strength. 1 = add the whole high-pass back; 0.6 is a sane default. */
  amount: number;
  /** Only sharpen where the local contrast exceeds this, 0..255. Keeps noise
   *  and smooth skin out of it. */
  threshold: number;
};

export const DEFAULT_SHARPEN: SharpenOptions = { radius: 0.8, amount: 0.6, threshold: 2 };

function gaussianKernel(sigma: number): Float32Array {
  const half = Math.max(1, Math.ceil(sigma * 3));
  const k = new Float32Array(half * 2 + 1);
  const d = 2 * sigma * sigma;
  let sum = 0;
  for (let i = -half; i <= half; i++) {
    const v = Math.exp(-(i * i) / d);
    k[i + half] = v;
    sum += v;
  }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  return k;
}

/**
 * Unsharp masking, in place.
 *
 * out = in + amount x (in - blur(in)), applied only where |in - blur| exceeds
 * the threshold.
 *
 * Transparency needs care in both directions. The blur has to run on
 * premultiplied colour, or it drags the colour of invisible pixels into
 * visible ones. But the *subtraction* has to happen on straight colour, or the
 * sharpener compares a visible pixel against a blur that has been dimmed by
 * its transparent neighbours, decides the pixel is too bright, and darkens it
 * — measured at 255 -> 184 on a red/transparent edge before this was fixed.
 * So alpha is blurred alongside the colour and the blurred colour is divided
 * by the blurred alpha before anything is compared.
 *
 * The Gaussian is separable, so it is a horizontal pass then a vertical one.
 * The vertical pass is *fused* with the subtraction: it computes a blurred
 * pixel and immediately writes the sharpened result, which means the whole
 * operation needs one scratch image rather than two.
 *
 * Returns the same ImageData it was given.
 */
export function unsharpMask(img: ImageData, o: SharpenOptions): ImageData {
  const { width: w, height: h, data } = img;
  if (!(o.radius > 0) || !(o.amount > 0)) return img;

  // Is there any transparency at all? Opaque is the common case and lets us
  // skip a full-size buffer and a divide per pixel.
  let opaque = true;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] !== 255) {
      opaque = false;
      break;
    }
  }

  let work: Uint8ClampedArray;
  if (opaque) {
    work = data;
  } else {
    work = new Uint8ClampedArray(new ArrayBuffer(data.length));
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3] * INV255;
      work[i] = data[i] * a;
      work[i + 1] = data[i + 1] * a;
      work[i + 2] = data[i + 2] * a;
      work[i + 3] = data[i + 3];
    }
  }

  const k = gaussianKernel(o.radius);
  const half = (k.length - 1) / 2;
  // Uint8 rather than float: a Gaussian blur is low-frequency by construction,
  // so rounding it to whole code values shifts the sharpening delta by at most
  // half a step — invisible, and it quarters the scratch memory.
  const mid = new Uint8ClampedArray(new ArrayBuffer(data.length));

  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let t = -half; t <= half; t++) {
        let sx = x + t;
        if (sx < 0) sx = 0;
        else if (sx >= w) sx = w - 1;
        const si = row + sx * 4;
        const wt = k[t + half];
        r += work[si] * wt;
        g += work[si + 1] * wt;
        b += work[si + 2] * wt;
        if (!opaque) a += work[si + 3] * wt;
      }
      const di = row + x * 4;
      mid[di] = r;
      mid[di + 1] = g;
      mid[di + 2] = b;
      mid[di + 3] = a;
    }
  }

  const amount = o.amount;
  const threshold = o.threshold;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const di = (y * w + x) * 4;
      const a = work[di + 3];
      if (!opaque && a === 0) {
        data[di] = 0;
        data[di + 1] = 0;
        data[di + 2] = 0;
        continue;
      }

      // Blurred alpha, needed to turn the blurred premultiplied colour back
      // into a straight colour that is comparable with this pixel's own.
      let blurA = 255;
      if (!opaque) {
        blurA = 0;
        for (let t = -half; t <= half; t++) {
          let sy = y + t;
          if (sy < 0) sy = 0;
          else if (sy >= h) sy = h - 1;
          blurA += mid[(sy * w + x) * 4 + 3] * k[t + half];
        }
      }
      const unblur = blurA > 0 ? 255 / blurA : 0;
      const straighten = opaque ? 1 : 255 / a;

      for (let c = 0; c < 3; c++) {
        let blurred = 0;
        for (let t = -half; t <= half; t++) {
          let sy = y + t;
          if (sy < 0) sy = 0;
          else if (sy >= h) sy = h - 1;
          blurred += mid[(sy * w + x) * 4 + c] * k[t + half];
        }
        const v = work[di + c] * straighten;
        const d = blurA > 0 ? v - blurred * unblur : 0;
        // Below the threshold the pixel is left alone: this is what keeps
        // sensor noise and smooth skin from being amplified.
        data[di + c] = d > -threshold && d < threshold ? v : v + amount * d;
      }
    }
  }

  return img;
}

/* -------------------------------------------------------------- size rules -- */

/**
 * Hard ceiling on either dimension. Browsers refuse to allocate a canvas wider
 * or taller than this, and the result has to go on a canvas to be encoded.
 */
export const MAX_DIMENSION = 16384;

/**
 * Hard ceiling on output pixels, 64 MP.
 *
 * Not a guess: the pipeline needs about 12 bytes per output pixel at its peak
 * (the output bytes, the blur scratch the sharpener holds, and the copy the
 * browser makes to encode a canvas), so 64 MP is roughly 770 MB and that is
 * already past what a phone will hand over. The banded resample is what makes
 * even this possible; the naive version needed four times as much.
 *
 * In practice this is the line between "slow" and "the tab dies": a 4000 x 3000
 * photo at 2x is 48 MP and runs, at 4x it is 192 MP and is refused outright.
 */
export const MAX_OUTPUT_PIXELS = 64_000_000;

/** Above this (24 MP) it still works, but it will take seconds and freeze the
 *  tab while it does. Worth saying before the person commits. */
export const WARN_OUTPUT_PIXELS = 24_000_000;

/** Roughly what the browser will be asked for at the peak, in bytes. */
export function estimatePeakBytes(dstW: number, dstH: number): number {
  return dstW * dstH * 12;
}

export type SizePlan = {
  width: number;
  height: number;
  pixels: number;
  /** Linear scale factor relative to the source, averaged over both axes. */
  scale: number;
  /** False means we refuse to run it. */
  ok: boolean;
  /** True means it will run but it will hurt. */
  heavy: boolean;
  estimatedBytes: number;
  /** Set when ok is false, or when heavy is true: plain English, for the UI. */
  reason: string | null;
};

/**
 * Work out exactly what the output would be, before anyone commits to it.
 * The UI shows this the moment a size is typed — the point is that nobody
 * discovers a 192-megapixel mistake by waiting for their phone to die.
 */
export function planSize(
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): SizePlan {
  const width = Math.max(1, Math.round(dstW));
  const height = Math.max(1, Math.round(dstH));
  const pixels = width * height;
  const scale = Math.sqrt(pixels / Math.max(1, srcW * srcH));
  const estimatedBytes = estimatePeakBytes(width, height);

  if (width > MAX_DIMENSION || height > MAX_DIMENSION) {
    return {
      width,
      height,
      pixels,
      scale,
      ok: false,
      heavy: true,
      estimatedBytes,
      reason: `${width} x ${height} is past the ${MAX_DIMENSION} px limit a browser canvas will accept on one side. Ask for less and it will work.`,
    };
  }

  if (pixels > MAX_OUTPUT_PIXELS) {
    return {
      width,
      height,
      pixels,
      scale,
      ok: false,
      heavy: true,
      estimatedBytes,
      reason: `${width} x ${height} is ${megapixels(pixels)} — past the ${megapixels(MAX_OUTPUT_PIXELS)} ceiling. A result that big needs roughly ${Math.round(estimatedBytes / 1e6)} MB of memory and will kill the tab on a phone, so this tool will not attempt it.`,
    };
  }

  if (pixels > WARN_OUTPUT_PIXELS) {
    return {
      width,
      height,
      pixels,
      scale,
      ok: true,
      heavy: true,
      estimatedBytes,
      reason: `${megapixels(pixels)} is a lot. Expect several seconds during which the page will not respond, and about ${Math.round(estimatedBytes / 1e6)} MB of memory. On an older phone, try a smaller factor first.`,
    };
  }

  return { width, height, pixels, scale, ok: true, heavy: false, estimatedBytes, reason: null };
}

export function megapixels(pixels: number): string {
  const mp = pixels / 1e6;
  if (mp < 1) return `${(pixels / 1000).toFixed(0)}k pixels`;
  return `${mp >= 10 ? mp.toFixed(0) : mp.toFixed(1)} MP`;
}

/* ------------------------------------------------------------------- whole -- */

export type UpscaleOptions = ResampleOptions & {
  /** Pass null to skip sharpening entirely. */
  sharpen?: SharpenOptions | null;
};

export type UpscaleResult = {
  image: ImageData;
  /** Milliseconds, measured, split so the UI can say where the time went. */
  resampleMs: number;
  sharpenMs: number;
};

/** Resample then sharpen: the two halves of one operation. */
export function upscale(
  src: Pixels,
  dstW: number,
  dstH: number,
  opts: UpscaleOptions = {},
): UpscaleResult {
  const t0 = performance.now();
  const image = resample(src, dstW, dstH, opts);
  const t1 = performance.now();
  const s = opts.sharpen === undefined ? DEFAULT_SHARPEN : opts.sharpen;
  if (s) unsharpMask(image, s);
  const t2 = performance.now();
  return { image, resampleMs: t1 - t0, sharpenMs: t2 - t1 };
}

/* -------------------------------------------------------------- measuring -- */

/**
 * Peak signal-to-noise ratio in dB between two same-sized images, over RGB.
 * Higher is better; Infinity means identical. Exported because a claim about
 * which filter is sharper should be checkable, not asserted.
 */
export function psnr(a: Pixels, b: Pixels): number {
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error("PSNR needs two images of the same size.");
  }
  let sum = 0;
  let n = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const d = a.data[i + c] - b.data[i + c];
      sum += d * d;
      n++;
    }
  }
  if (sum === 0) return Infinity;
  return 10 * Math.log10((255 * 255 * n) / sum);
}

/** Per-channel variance of a rectangle, as a flatness check. */
export function variance(img: Pixels, x: number, y: number, w: number, h: number): number[] {
  const out: number[] = [];
  for (let c = 0; c < 3; c++) {
    let sum = 0;
    let sumSq = 0;
    let n = 0;
    for (let j = y; j < y + h; j++) {
      for (let i = x; i < x + w; i++) {
        const v = img.data[(j * img.width + i) * 4 + c];
        sum += v;
        sumSq += v * v;
        n++;
      }
    }
    const mean = sum / n;
    out.push(sumSq / n - mean * mean);
  }
  return out;
}
