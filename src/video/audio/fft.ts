/**
 * A radix-2 in-place FFT.
 *
 * There is no dependency to reach for, and the spectral tools here (denoise,
 * onset detection) only ever need power-of-two real frames, so an iterative
 * Cooley-Tukey butterfly over a precomputed bit-reversal table is all the
 * machinery required.
 *
 * The one decision worth recording: the twiddle tables and the scratch
 * imaginary buffer are allocated once per `FFT` instance and reused across
 * frames. A 90-minute file at a 1024-sample frame and 256-sample hop is
 * ~1.3 million transforms; allocating two Float32Arrays per transform is what
 * turns a two-second denoise into a thirty-second one.
 */

export function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p *= 2;
  return p;
}

export function isPow2(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0;
}

export class FFT {
  readonly size: number;
  private readonly levels: number;
  private readonly rev: Uint32Array;
  private readonly cos: Float32Array;
  private readonly sin: Float32Array;
  /** Scratch imaginary part, for the real-input helpers. */
  private readonly scratchIm: Float32Array;
  private readonly scratchRe: Float32Array;

  constructor(size: number) {
    if (!isPow2(size)) throw new Error("FFT size must be a power of two");
    this.size = size;
    this.levels = Math.round(Math.log2(size));
    this.rev = new Uint32Array(size);
    for (let i = 0; i < size; i++) {
      let x = i;
      let r = 0;
      for (let b = 0; b < this.levels; b++) {
        r = (r << 1) | (x & 1);
        x >>= 1;
      }
      this.rev[i] = r;
    }
    const half = size / 2;
    this.cos = new Float32Array(half);
    this.sin = new Float32Array(half);
    for (let i = 0; i < half; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / size);
      this.sin[i] = Math.sin((2 * Math.PI * i) / size);
    }
    this.scratchIm = new Float32Array(size);
    this.scratchRe = new Float32Array(size);
  }

  /** In-place forward transform. `re` and `im` are both length `size`. */
  forward(re: Float32Array, im: Float32Array): void {
    this.transform(re, im, false);
  }

  /** In-place inverse transform, scaled by 1/N so forward->inverse is identity. */
  inverse(re: Float32Array, im: Float32Array): void {
    this.transform(re, im, true);
    const inv = 1 / this.size;
    for (let i = 0; i < this.size; i++) {
      re[i] *= inv;
      im[i] *= inv;
    }
  }

  private transform(re: Float32Array, im: Float32Array, conj: boolean): void {
    const n = this.size;
    const rev = this.rev;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i];
        re[i] = re[j];
        re[j] = t;
        t = im[i];
        im[i] = im[j];
        im[j] = t;
      }
    }
    const sign = conj ? 1 : -1;
    for (let span = 2; span <= n; span *= 2) {
      const half = span / 2;
      const step = n / span;
      for (let base = 0; base < n; base += span) {
        for (let k = 0, tw = 0; k < half; k++, tw += step) {
          const wr = this.cos[tw];
          const wi = sign * this.sin[tw];
          const a = base + k;
          const b = a + half;
          const xr = re[b] * wr - im[b] * wi;
          const xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr;
          im[b] = im[a] - xi;
          re[a] += xr;
          im[a] += xi;
        }
      }
    }
  }

  /**
   * Magnitude spectrum of a real frame, into `out` (length size/2 + 1).
   * The input is copied, so the caller's frame is untouched.
   */
  magnitudes(frame: Float32Array, out: Float32Array): void {
    const n = this.size;
    const re = this.scratchRe;
    const im = this.scratchIm;
    re.set(frame.subarray(0, Math.min(n, frame.length)));
    if (frame.length < n) re.fill(0, frame.length);
    im.fill(0);
    this.forward(re, im);
    const bins = n / 2 + 1;
    for (let i = 0; i < bins; i++) out[i] = Math.hypot(re[i], im[i]);
  }
}

/** Periodic Hann window: the right choice when frames overlap and are summed. */
export function hann(n: number): Float32Array {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return w;
}

/**
 * A Hann window scaled so that overlap-adding at `hop` sums to unity.
 * Analysis and synthesis both window, hence the sqrt of the COLA factor.
 */
export function colaHann(n: number, hop: number): Float32Array {
  const w = hann(n);
  const acc = new Float32Array(hop);
  for (let i = 0; i < n; i++) acc[i % hop] += w[i] * w[i];
  let peak = 0;
  for (let i = 0; i < hop; i++) peak = Math.max(peak, acc[i]);
  const s = peak > 0 ? 1 / Math.sqrt(peak) : 1;
  for (let i = 0; i < n; i++) w[i] *= s;
  return w;
}
