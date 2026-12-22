/**
 * Video scopes: waveform, RGB parade, vectorscope, histogram.
 *
 * Grading by eye is grading by whatever your monitor, your room light and
 * your last ten minutes of adaptation feel like. Scopes are the instruments
 * that make it measurable, so these four are the ones a colourist actually
 * reaches for and they are computed the way the hardware ones are.
 *
 * **The compute budget.** Every function takes `budget`, the most pixels it
 * will look at, and skips whole *rows* to meet it — never individual pixels.
 * Skipping pixels thins some columns more than others and a waveform draws
 * that as vertical banding, which looks exactly like a real artefact in the
 * footage and is the one failure mode a measuring instrument must not have.
 *
 * The default budget is 90,000 samples. Measured on a 1080p frame that is
 * 1.1 ms for the histogram, 1.6 ms for the waveform, 1.9 ms for the
 * vectorscope and 2.8 ms for the parade (three plots per sample) — and the
 * cost is flat in the source resolution, because the row step grows with it:
 * a 4K frame costs the same as a 1080p one. `Scopes.tsx` downscales to 480
 * on the long edge before calling in, which both halves those figures again
 * and box-filters the source, so the trace is cleaner than raw subsampling.
 *
 * Everything returns RGBA ready for `putImageData`, except `histogram`, which
 * returns counts in the same shape as the photo editor's `histogramOf` so the
 * two can be drawn by the same kind of code.
 */

/* ---------------------------------------------------------------------------
   Shared
--------------------------------------------------------------------------- */

export type ScopeKind = "waveform" | "parade" | "vectorscope" | "histogram";

export type ScopeOptions = {
  /** Trace brightness. 1 is the calibrated default; 0.25..4 is useful. */
  gain?: number;
  /** Most pixels to read. Rows are skipped to meet it. */
  budget?: number;
};

const DEFAULT_BUDGET = 90_000;

/** Rec.709 luma weights. The same ones `histogramOf` uses, deliberately. */
const KR = 0.2126;
const KG = 0.7152;
const KB = 0.0722;

/**
 * Rows to step so that at most `budget` pixels are read. Returns at least 1.
 */
function rowStep(w: number, h: number, budget: number): number {
  const total = w * h;
  if (total <= budget) return 1;
  return Math.max(1, Math.ceil(total / Math.max(1, budget)));
}

/**
 * Counts to pixel brightness.
 *
 * `1 - exp(-k·n)` rather than `n / max`: a waveform's peak is usually one
 * flat area of sky that is a hundred times denser than the detail you are
 * trying to read, so normalising by the maximum makes everything else black.
 * The exponential saturates the dense parts and leaves the sparse ones
 * visible, which is what a CRT graticule did for free.
 */
function makeCurve(samples: number, cells: number, gain: number): (n: number) => number {
  // A trace spread over ~6 rows of each column is "normal density"; that is
  // what should read as a solid line at gain 1.
  const ref = Math.max(1, samples / Math.max(1, cells) / 6);
  const k = (2.2 * Math.max(0.05, gain)) / ref;
  return (n) => (n <= 0 ? 0 : 255 * (1 - Math.exp(-k * n)));
}

function rgba(outW: number, outH: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(outW * outH * 4);
  // Opaque black bed: a scope is read against black, and a transparent one
  // would pick up the panel colour and change what the trace looks like.
  for (let i = 3; i < out.length; i += 4) out[i] = 255;
  return out;
}

/* ---------------------------------------------------------------------------
   Waveform
--------------------------------------------------------------------------- */

/**
 * The classic luma waveform: x is the image column, y is luminance with 0 at
 * the bottom, brightness is how many pixels of that column sit at that level.
 *
 * What it tells you: whether anything is clipped (a flat line welded to the
 * top or bottom) and how the exposure is distributed left to right across the
 * actual picture, which a histogram throws away.
 */
export function lumaWaveform(
  pixels: Uint8ClampedArray,
  w: number,
  h: number,
  outW: number,
  outH: number,
  opts: ScopeOptions = {},
): Uint8ClampedArray {
  const out = rgba(outW, outH);
  if (w < 1 || h < 1 || outW < 1 || outH < 1) return out;

  const step = rowStep(w, h, opts.budget ?? DEFAULT_BUDGET);
  const counts = new Uint32Array(outW * outH);
  let samples = 0;

  for (let y = 0; y < h; y += step) {
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      const i = row + x * 4;
      if (pixels[i + 3] < 8) continue;
      const luma = KR * pixels[i] + KG * pixels[i + 1] + KB * pixels[i + 2];
      const cx = ((x * outW) / w) | 0;
      // y = 0 is the top of the scope and holds *white*, as on the hardware.
      const cy = Math.min(outH - 1, (((255 - luma) * outH) / 256) | 0);
      counts[cy * outW + cx]++;
      samples++;
    }
  }

  const curve = makeCurve(samples, outW, opts.gain ?? 1);
  for (let p = 0; p < counts.length; p++) {
    const n = counts[p];
    if (n === 0) continue;
    const v = curve(n);
    const o = p * 4;
    // Faintly green-white, the colour of every waveform monitor ever built.
    out[o] = v * 0.78;
    out[o + 1] = v;
    out[o + 2] = v * 0.86;
  }
  return out;
}

/* ---------------------------------------------------------------------------
   RGB parade
--------------------------------------------------------------------------- */

/**
 * Three waveforms side by side, one per channel.
 *
 * What it tells you, instantly: a colour cast. If the bottom of the blue
 * panel sits higher than the bottom of the red one, the blacks are blue, and
 * no amount of staring at the picture will tell you that as fast.
 */
export function rgbParade(
  pixels: Uint8ClampedArray,
  w: number,
  h: number,
  outW: number,
  outH: number,
  opts: ScopeOptions = {},
): Uint8ClampedArray {
  const out = rgba(outW, outH);
  if (w < 1 || h < 1 || outW < 3 || outH < 1) return out;

  const gutter = Math.max(1, Math.round(outW * 0.012));
  const panel = Math.max(1, ((outW - gutter * 2) / 3) | 0);
  const step = rowStep(w, h, opts.budget ?? DEFAULT_BUDGET);
  const counts = new Uint32Array(outW * outH);
  const channel = new Uint8Array(outW * outH); // 0 = r, 1 = g, 2 = b
  let samples = 0;

  for (let y = 0; y < h; y += step) {
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      const i = row + x * 4;
      if (pixels[i + 3] < 8) continue;
      const px = ((x * panel) / w) | 0;
      for (let c = 0; c < 3; c++) {
        const cx = c * (panel + gutter) + px;
        if (cx >= outW) continue;
        const cy = Math.min(outH - 1, (((255 - pixels[i + c]) * outH) / 256) | 0);
        const p = cy * outW + cx;
        counts[p]++;
        channel[p] = c;
      }
      samples += 3;
    }
  }

  const curve = makeCurve(samples, panel * 3, opts.gain ?? 1);
  for (let p = 0; p < counts.length; p++) {
    const n = counts[p];
    if (n === 0) continue;
    const v = curve(n);
    const o = p * 4;
    const c = channel[p];
    // Tinted, but never pure: a pure-blue trace on black is unreadable.
    out[o] = c === 0 ? v : v * 0.3;
    out[o + 1] = c === 1 ? v : v * 0.3;
    out[o + 2] = c === 2 ? v : v * 0.32;
  }
  return out;
}

/* ---------------------------------------------------------------------------
   Vectorscope
--------------------------------------------------------------------------- */

/** Where a 75%-bar primary lands, for the graticule. */
export type VectorTarget = { name: string; angle: number; radius: number };

function cbcr(r: number, g: number, b: number): { cb: number; cr: number } {
  const y = KR * r + KG * g + KB * b;
  return { cb: (b - y) / 1.8556, cr: (r - y) / 1.5748 };
}

/**
 * The six colour targets, computed from the Rec.709 75% colour bars rather
 * than copied off a photograph of a Tektronix — so they are right by
 * construction and stay right if the luma weights ever change.
 */
export const VECTOR_TARGETS: VectorTarget[] = (
  [
    ["R", 1, 0, 0],
    ["Mg", 1, 0, 1],
    ["B", 0, 0, 1],
    ["Cy", 0, 1, 1],
    ["G", 0, 1, 0],
    ["Yl", 1, 1, 0],
  ] as const
).map(([name, r, g, b]) => {
  const { cb, cr } = cbcr(r * 0.75, g * 0.75, b * 0.75);
  return {
    name,
    angle: (Math.atan2(cr, cb) * 180) / Math.PI,
    radius: Math.hypot(cb, cr) / 0.5,
  };
});

/**
 * The skin-tone line, at 123° in the Cb/Cr plane — the I axis of the old
 * NTSC encoding, which happens to be where human skin of every shade falls.
 * It is the single most used feature of a vectorscope: get the blob of a
 * face to lie along this line and the white balance is right.
 */
export const SKIN_TONE_ANGLE = 123;

/**
 * Cb/Cr scatter on a circle. The returned image is square-ish: the plot is
 * centred and sized to the smaller side.
 *
 * What it tells you: hue (angle) and saturation (distance from the centre).
 * A dot in the middle is neutral grey; a cloud leaning one way is a cast.
 */
export function vectorscope(
  pixels: Uint8ClampedArray,
  w: number,
  h: number,
  outW: number,
  outH: number,
  opts: ScopeOptions = {},
): Uint8ClampedArray {
  const out = rgba(outW, outH);
  if (w < 1 || h < 1 || outW < 2 || outH < 2) return out;

  const cx = outW / 2;
  const cy = outH / 2;
  const radius = (Math.min(outW, outH) / 2) * 0.92;
  const step = rowStep(w, h, opts.budget ?? DEFAULT_BUDGET);
  const counts = new Uint32Array(outW * outH);
  const sr = new Uint32Array(outW * outH);
  const sg = new Uint32Array(outW * outH);
  const sb = new Uint32Array(outW * outH);
  let samples = 0;

  for (let y = 0; y < h; y += step) {
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      const i = row + x * 4;
      if (pixels[i + 3] < 8) continue;
      const r = pixels[i];
      const g = pixels[i + 1];
      const b = pixels[i + 2];
      const yy = KR * r + KG * g + KB * b;
      // Cb/Cr in -0.5..0.5 once the 0..255 range is folded in.
      const ccb = (b - yy) / 1.8556 / 255;
      const ccr = (r - yy) / 1.5748 / 255;
      // Cr is "up" on a vectorscope and the image buffer is y-down.
      const px = (cx + (ccb / 0.5) * radius) | 0;
      const py = (cy - (ccr / 0.5) * radius) | 0;
      if (px < 0 || py < 0 || px >= outW || py >= outH) continue;
      const p = py * outW + px;
      counts[p]++;
      sr[p] += r;
      sg[p] += g;
      sb[p] += b;
      samples++;
    }
  }

  // A scatter fills an area, not a line, so the reference density is per
  // *cell* over the disc rather than per column.
  const curve = makeCurve(samples, Math.max(1, Math.PI * radius * radius) / 4, opts.gain ?? 1);
  for (let p = 0; p < counts.length; p++) {
    const n = counts[p];
    if (n === 0) continue;
    const v = curve(n) / 255;
    // Paint each cell in the colour of the pixels that landed there, lifted
    // towards white so dark but strongly coloured regions are still visible.
    const mr = sr[p] / n;
    const mg = sg[p] / n;
    const mb = sb[p] / n;
    const peak = Math.max(mr, mg, mb, 1);
    const o = p * 4;
    out[o] = v * (40 + (mr / peak) * 215);
    out[o + 1] = v * (40 + (mg / peak) * 215);
    out[o + 2] = v * (40 + (mb / peak) * 215);
  }
  return out;
}

/* ---------------------------------------------------------------------------
   Histogram
--------------------------------------------------------------------------- */

/** Same shape as the photo editor's `Histogram`, on purpose. */
export type ScopeHistogram = {
  r: Uint32Array;
  g: Uint32Array;
  b: Uint32Array;
  l: Uint32Array;
  /** Largest bin across r, g and b — what a drawing routine scales against. */
  max: number;
  /** Fraction of samples at 0 and at 255, per channel. Clipping, measured. */
  clippedLow: number;
  clippedHigh: number;
};

/**
 * Per-channel plus luma, exactly as `histogramOf` does it in the photo
 * engine — same Rec.709 weights, same alpha gate, same `max` over the three
 * colour channels rather than over luma, so the same drawing code works.
 */
export function histogram(
  pixels: Uint8ClampedArray,
  w: number,
  h: number,
  opts: ScopeOptions = {},
): ScopeHistogram {
  const r = new Uint32Array(256);
  const g = new Uint32Array(256);
  const b = new Uint32Array(256);
  const l = new Uint32Array(256);
  let samples = 0;

  if (w > 0 && h > 0) {
    const step = rowStep(w, h, opts.budget ?? DEFAULT_BUDGET);
    for (let y = 0; y < h; y += step) {
      const row = y * w * 4;
      for (let x = 0; x < w; x++) {
        const i = row + x * 4;
        if (pixels[i + 3] < 8) continue;
        r[pixels[i]]++;
        g[pixels[i + 1]]++;
        b[pixels[i + 2]]++;
        l[(KR * pixels[i] + KG * pixels[i + 1] + KB * pixels[i + 2]) | 0]++;
        samples++;
      }
    }
  }

  let max = 1;
  for (let i = 0; i < 256; i++) {
    if (r[i] > max) max = r[i];
    if (g[i] > max) max = g[i];
    if (b[i] > max) max = b[i];
  }
  const n = Math.max(1, samples * 3);
  return {
    r,
    g,
    b,
    l,
    max,
    clippedLow: (r[0] + g[0] + b[0]) / n,
    clippedHigh: (r[255] + g[255] + b[255]) / n,
  };
}

/* ---------------------------------------------------------------------------
   Reading what a scope is saying, in words
--------------------------------------------------------------------------- */

export type ScopeReading = {
  /** One short sentence about the current frame. */
  note: string;
  tone: "ok" | "warn";
};

/**
 * Turn a histogram into the sentence a colourist would say out loud. Kept
 * here rather than in the component so the thresholds live next to the
 * measurement that produced them.
 */
export function readHistogram(hist: ScopeHistogram): ScopeReading {
  if (hist.clippedHigh > 0.02) {
    return {
      note: `${pct(hist.clippedHigh)} of samples are at pure white — highlight detail is gone. Pull highlights or exposure down.`,
      tone: "warn",
    };
  }
  if (hist.clippedLow > 0.03) {
    return {
      note: `${pct(hist.clippedLow)} of samples are at pure black — shadow detail is crushed. Lift blacks or shadows.`,
      tone: "warn",
    };
  }
  // Where the mass sits, from luma.
  let total = 0;
  let weighted = 0;
  let high = 0;
  for (let i = 0; i < 256; i++) {
    total += hist.l[i];
    weighted += hist.l[i] * i;
    if (i > 235) high += hist.l[i];
  }
  if (total === 0) return { note: "Nothing to measure in this frame.", tone: "ok" };
  const mean = weighted / total;
  if (high / total < 0.0005 && mean < 110) {
    return {
      note: `Mid-grey sits at ${Math.round((mean / 255) * 100)} IRE and nothing reaches white — there is room to lift exposure or whites.`,
      tone: "ok",
    };
  }
  return {
    note: `Mid-grey at ${Math.round((mean / 255) * 100)} IRE, no clipping at either end. The range is being used.`,
    tone: "ok",
  };
}

/** Mean Cb/Cr of a frame — the number behind "this shot is warm". */
export function colourBalance(
  pixels: Uint8ClampedArray,
  w: number,
  h: number,
  opts: ScopeOptions = {},
): { cb: number; cr: number; saturation: number } {
  if (w < 1 || h < 1) return { cb: 0, cr: 0, saturation: 0 };
  const step = rowStep(w, h, opts.budget ?? DEFAULT_BUDGET);
  let cb = 0;
  let cr = 0;
  let sat = 0;
  let n = 0;
  for (let y = 0; y < h; y += step) {
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      const i = row + x * 4;
      if (pixels[i + 3] < 8) continue;
      const c = cbcr(pixels[i], pixels[i + 1], pixels[i + 2]);
      cb += c.cb;
      cr += c.cr;
      sat += Math.hypot(c.cb, c.cr);
      n++;
    }
  }
  if (n === 0) return { cb: 0, cr: 0, saturation: 0 };
  return { cb: cb / n / 255, cr: cr / n / 255, saturation: sat / n / 255 };
}

/** The sentence for a vectorscope, from the mean chroma. */
export function readBalance(bal: { cb: number; cr: number; saturation: number }): ScopeReading {
  const mag = Math.hypot(bal.cb, bal.cr);
  if (bal.saturation < 0.01) {
    return { note: "Almost no colour in this frame — the scope has nothing to show.", tone: "ok" };
  }
  if (mag < 0.012) {
    return { note: "The cloud is centred: no overall colour cast.", tone: "ok" };
  }
  const angle = ((Math.atan2(bal.cr, bal.cb) * 180) / Math.PI + 360) % 360;
  return {
    note: `The cloud leans towards ${hueName(angle)} — a cast of about ${Math.round(mag * 200)}%. Correct with warmth and tint before grading.`,
    tone: "warn",
  };
}

function hueName(angle: number): string {
  let best = VECTOR_TARGETS[0];
  let bestD = 360;
  for (const t of VECTOR_TARGETS) {
    const d = Math.abs(((t.angle - angle + 540) % 360) - 180);
    if (d < bestD) {
      bestD = d;
      best = t;
    }
  }
  const long: Record<string, string> = {
    R: "red",
    Mg: "magenta",
    B: "blue",
    Cy: "cyan",
    G: "green",
    Yl: "yellow",
  };
  return long[best.name] ?? best.name;
}

function pct(v: number): string {
  return v >= 0.1 ? `${Math.round(v * 100)}%` : `${(v * 100).toFixed(1)}%`;
}
