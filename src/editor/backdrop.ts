/**
 * Backdrop keying: the model-free three quarters of "remove background".
 *
 * A real one-click cut-out of a person on a busy street needs a segmentation
 * network — megabytes of weights, a WASM/WebGPU runtime, and a cold start. That
 * is a separate piece of work. This module deliberately does NOT do that.
 *
 * What it does cover is the large, boring majority of what people actually
 * upload to a photo tool: a subject shot against a flat or near-flat backdrop.
 * Passport and ID photos, product shots on white, anything on a green or blue
 * screen. For those, plain arithmetic beats a model: it is instant, it runs on
 * any device, it needs no download, and it is exact rather than approximate.
 *
 * The important part is the honesty signal. `guessBackdrop` reports how uniform
 * the border really was, so the UI can say "this photo needs the AI version"
 * instead of handing back a mangled cut-out. A confident wrong answer is worse
 * than no answer: a user who sees half a head missing stops trusting the whole
 * app, whereas a user told "this one needs the heavy tool" just clicks it.
 *
 * The output is a dumb 8-bit `Alpha` plane on purpose. When the AI matter lands
 * it produces exactly the same shape, so everything downstream — painting,
 * shrinking, compositing, background replacement — is shared and does not care
 * which engine produced the matte.
 *
 * No dependencies. Typed arrays throughout, no per-pixel objects, no recursion.
 */

import type { Point } from "./types";

export type Rgb = { r: number; g: number; b: number };

/** 8-bit coverage of the FOREGROUND. 255 = keep, 0 = drop. */
export type Alpha = { width: number; height: number; data: Uint8ClampedArray };

export type BackdropGuess = {
  color: Rgb;
  /** 0..1 — how uniform the border actually was. Low means do not trust this. */
  confidence: number;
  /** True when the border is busy enough that keying will look bad. */
  busy: boolean;
};

export type KeyOptions = {
  tolerance?: number; // 0..1, default 0.18
  softness?: number; // 0..1 edge ramp width, default 0.35
  despill?: number; // 0..1, how hard to pull backdrop colour out of edge pixels
  contiguous?: boolean; // default true: only backdrop connected to the border
  shrink?: number; // px, pull the matte in to kill halos
};

/* ---------------------------------------------------------------------------
   Colour

   Keying is done in Oklab, not RGB. In RGB the same numeric tolerance behaves
   completely differently depending on the backdrop: a blue studio wall (very
   common for Indian ID photos) and a white wall sit at wildly different RGB
   distances from skin, so one tolerance slider would feel broken on half the
   photos. Oklab distances are roughly perceptual, so "0.18" means about the
   same amount of visible difference whatever the backdrop is.

   Everything goes through 256-entry lookup tables; at 12 MP the per-pixel cost
   is three cube roots and nine table reads, which is the whole budget.
--------------------------------------------------------------------------- */

const LR = new Float32Array(256);
const LG = new Float32Array(256);
const LB = new Float32Array(256);
const MR = new Float32Array(256);
const MG = new Float32Array(256);
const MB = new Float32Array(256);
const SR = new Float32Array(256);
const SG = new Float32Array(256);
const SB = new Float32Array(256);

for (let i = 0; i < 256; i++) {
  const c = i / 255;
  const lin = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  LR[i] = 0.4122214708 * lin;
  LG[i] = 0.5363325363 * lin;
  LB[i] = 0.0514459929 * lin;
  MR[i] = 0.2119034982 * lin;
  MG[i] = 0.6806995451 * lin;
  MB[i] = 0.1073969566 * lin;
  SR[i] = 0.0883024619 * lin;
  SG[i] = 0.2817188376 * lin;
  SB[i] = 0.6299787005 * lin;
}

/** Write Oklab L,a,b of an 8-bit sRGB triple into `out` at offset `o`. */
function toOklab(r: number, g: number, b: number, out: Float32Array, o: number): void {
  const l = Math.cbrt(LR[r] + LG[g] + LB[b]);
  const m = Math.cbrt(MR[r] + MG[g] + MB[b]);
  const s = Math.cbrt(SR[r] + SG[g] + SB[b]);
  out[o] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  out[o + 1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  out[o + 2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Cubic ease. Used for every ramp so edges never show a hard stair-step. */
function smoothstep(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

/* ---------------------------------------------------------------------------
   Guessing the backdrop
--------------------------------------------------------------------------- */

/** Oklab radius counted as "the same colour as the backdrop" when scoring. */
const SAME_COLOUR = 0.1;

/** Below this share of agreeing border pixels, keying will look bad. */
const BUSY_BELOW = 0.7;

/**
 * Sample the image border to work out what the backdrop is.
 *
 * The border band is sampled, binned coarsely in Oklab, and the heaviest bin is
 * refined by two mean-shift passes. The returned colour is the plain RGB mean
 * of the winning cluster (averaging in Oklab then converting back would be
 * marginally more correct and measurably slower, and the difference is under
 * one 8-bit step for the flat backdrops this is for).
 */
export function guessBackdrop(image: ImageData, borderPct = 0.06): BackdropGuess {
  const { width: w, height: h, data } = image;
  const short = Math.min(w, h);
  const band = Math.max(1, Math.round(short * clamp(borderPct, 0.005, 0.45)));

  // Cap the sample count so a 50 MP panorama costs the same as a phone shot.
  const perimeter = 2 * (w + h) * band;
  const stride = Math.max(1, Math.floor(perimeter / 24000));

  const lab: number[] = [];
  const rgb: number[] = [];
  let n = 0;
  let step = 0;
  const buf = new Float32Array(3);

  const take = (x: number, y: number): void => {
    if (step++ % stride !== 0) return;
    const i = (y * w + x) * 4;
    // Fully transparent pixels say nothing about the backdrop.
    if (data[i + 3] === 0) return;
    toOklab(data[i], data[i + 1], data[i + 2], buf, 0);
    lab.push(buf[0], buf[1], buf[2]);
    rgb.push(data[i], data[i + 1], data[i + 2]);
    n++;
  };

  for (let y = 0; y < Math.min(band, h); y++) for (let x = 0; x < w; x++) take(x, y);
  for (let y = Math.max(0, h - band); y < h; y++) for (let x = 0; x < w; x++) take(x, y);
  for (let y = band; y < h - band; y++) {
    for (let x = 0; x < Math.min(band, w); x++) take(x, y);
    for (let x = Math.max(band, w - band); x < w; x++) take(x, y);
  }

  if (n === 0) return { color: { r: 0, g: 0, b: 0 }, confidence: 0, busy: true };

  // Coarse 3D histogram. L in 0..1, a and b in roughly -0.4..0.4.
  const BINS = 16;
  const hist = new Int32Array(BINS * BINS * BINS);
  const binOf = (L: number, A: number, B: number): number => {
    const li = clamp(Math.floor(L * BINS), 0, BINS - 1);
    const ai = clamp(Math.floor((A + 0.4) / 0.8 * BINS), 0, BINS - 1);
    const bi = clamp(Math.floor((B + 0.4) / 0.8 * BINS), 0, BINS - 1);
    return (li * BINS + ai) * BINS + bi;
  };
  for (let k = 0; k < n; k++) hist[binOf(lab[k * 3], lab[k * 3 + 1], lab[k * 3 + 2])]++;

  let best = 0;
  let bestCount = -1;
  for (let i = 0; i < hist.length; i++) {
    if (hist[i] > bestCount) {
      bestCount = hist[i];
      best = i;
    }
  }

  // Seed at the centre of the winning bin, then mean-shift onto the real peak.
  const bi = best % BINS;
  const ai = ((best - bi) / BINS) % BINS;
  const li = Math.floor(best / (BINS * BINS));
  let cL = (li + 0.5) / BINS;
  let cA = (ai + 0.5) / BINS * 0.8 - 0.4;
  let cB = (bi + 0.5) / BINS * 0.8 - 0.4;

  let mr = 0;
  let mg = 0;
  let mb = 0;
  let inside = 0;

  for (let pass = 0; pass < 3; pass++) {
    let sL = 0;
    let sA = 0;
    let sB = 0;
    mr = 0;
    mg = 0;
    mb = 0;
    inside = 0;
    for (let k = 0; k < n; k++) {
      const dL = lab[k * 3] - cL;
      const dA = lab[k * 3 + 1] - cA;
      const dB = lab[k * 3 + 2] - cB;
      if (dL * dL + dA * dA + dB * dB > SAME_COLOUR * SAME_COLOUR) continue;
      sL += lab[k * 3];
      sA += lab[k * 3 + 1];
      sB += lab[k * 3 + 2];
      mr += rgb[k * 3];
      mg += rgb[k * 3 + 1];
      mb += rgb[k * 3 + 2];
      inside++;
    }
    if (inside === 0) break;
    cL = sL / inside;
    cA = sA / inside;
    cB = sB / inside;
  }

  if (inside === 0) {
    return { color: { r: 0, g: 0, b: 0 }, confidence: 0, busy: true };
  }

  const confidence = inside / n;
  return {
    color: {
      r: Math.round(mr / inside),
      g: Math.round(mg / inside),
      b: Math.round(mb / inside),
    },
    confidence,
    busy: confidence < BUSY_BELOW,
  };
}

/* ---------------------------------------------------------------------------
   Keying
--------------------------------------------------------------------------- */

/**
 * Build a foreground matte by keying out a backdrop colour.
 *
 * `despill` is the one option that touches pixels: it rewrites the RGB of edge
 * pixels in `image` in place. That is deliberate and it lives here because this
 * is the only function that knows both the matte and the backdrop colour at the
 * same time. It defaults to 0, so keying is read-only unless you ask for it.
 */
export function keyBackdrop(image: ImageData, backdrop: Rgb, opts: KeyOptions = {}): Alpha {
  const { width: w, height: h, data } = image;
  const tolerance = clamp(opts.tolerance ?? 0.18, 0, 1);
  const softness = clamp(opts.softness ?? 0.35, 0, 1);
  const despill = clamp(opts.despill ?? 0, 0, 1);
  const contiguous = opts.contiguous ?? true;
  const shrink = Math.max(0, Math.round(opts.shrink ?? 0));

  const ref = new Float32Array(3);
  toOklab(
    clamp(Math.round(backdrop.r), 0, 255),
    clamp(Math.round(backdrop.g), 0, 255),
    clamp(Math.round(backdrop.b), 0, 255),
    ref,
    0,
  );
  const rL = ref[0];
  const rA = ref[1];
  const rB = ref[2];

  // Inside `lo` the pixel is pure backdrop; past `hi` it is pure subject; in
  // between it ramps, which is the only reason hair and antialiased outlines
  // survive at all. The floor on the ramp width keeps a tiny tolerance from
  // degenerating into a hard, jagged cut.
  const lo = tolerance;
  const hi = tolerance + softness * Math.max(tolerance, 0.05);

  const out = new Uint8ClampedArray(w * h);
  const px = new Float32Array(3);

  for (let i = 0, p = 0; p < w * h; p++, i += 4) {
    toOklab(data[i], data[i + 1], data[i + 2], px, 0);
    const dL = px[0] - rL;
    const dA = px[1] - rA;
    const dB = px[2] - rB;
    const d = Math.sqrt(dL * dL + dA * dA + dB * dB);
    if (d <= lo) out[p] = 0;
    else if (d >= hi) out[p] = 255;
    else out[p] = Math.round(255 * smoothstep((d - lo) / (hi - lo)));
  }

  // Contiguous is the default, and it is the single thing that separates a
  // usable cut-out from a naive one. Without it a white shirt, white teeth or a
  // white product label in the middle of the frame gets deleted along with the
  // white wall behind the subject, because colour alone cannot tell them apart.
  // Only backdrop that is actually connected to the image border is removed.
  if (contiguous) keepEnclosed(out, w, h);

  // Erode the matte: the last pixel or two around a subject is a blend of
  // subject and backdrop, and keeping it leaves a bright halo on a dark new
  // background. Cheaper and more predictable than trying to unmix it.
  if (shrink > 0) erode(out, w, h, shrink);

  if (despill > 0) applyDespill(image, out, backdrop, despill);

  return { width: w, height: h, data: out };
}

/**
 * Promote every keyed pixel NOT reachable from the border back to opaque.
 * Scanline span fill with an explicit stack — a 12 MP white field would blow
 * the JS call stack many times over with the recursive version.
 */
function keepEnclosed(a: Uint8ClampedArray, w: number, h: number): void {
  const reached = new Uint8Array(w * h);
  let st = new Int32Array(Math.max(1024, w * 4));
  let cap = st.length;
  let sp = 0;
  const keyable = (p: number): boolean => a[p] < 255;

  const pushSafe = (x: number, y: number): void => {
    if (sp + 2 > cap) {
      const bigger = new Int32Array(cap * 2);
      bigger.set(st);
      st = bigger;
      cap = bigger.length;
    }
    st[sp++] = x;
    st[sp++] = y;
  };

  for (let x = 0; x < w; x++) {
    pushSafe(x, 0);
    pushSafe(x, h - 1);
  }
  for (let y = 0; y < h; y++) {
    pushSafe(0, y);
    pushSafe(w - 1, y);
  }

  while (sp > 0) {
    const y = st[--sp];
    const x = st[--sp];
    const row = y * w;
    if (reached[row + x] || !keyable(row + x)) continue;

    let x1 = x;
    while (x1 > 0 && !reached[row + x1 - 1] && keyable(row + x1 - 1)) x1--;
    let x2 = x;
    while (x2 < w - 1 && !reached[row + x2 + 1] && keyable(row + x2 + 1)) x2++;

    for (let i = x1; i <= x2; i++) reached[row + i] = 1;

    if (y > 0) {
      const up = row - w;
      for (let i = x1; i <= x2; i++) {
        if (!reached[up + i] && keyable(up + i)) pushSafe(i, y - 1);
      }
    }
    if (y < h - 1) {
      const dn = row + w;
      for (let i = x1; i <= x2; i++) {
        if (!reached[dn + i] && keyable(dn + i)) pushSafe(i, y + 1);
      }
    }
  }

  for (let p = 0; p < a.length; p++) if (!reached[p]) a[p] = 255;
}

/** Separable min filter: shrinks the foreground by `r` pixels. */
function erode(a: Uint8ClampedArray, w: number, h: number, r: number): void {
  const tmp = new Uint8ClampedArray(a.length);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let m = 255;
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(w - 1, x + r);
      for (let i = x0; i <= x1; i++) if (a[row + i] < m) m = a[row + i];
      tmp[row + x] = m;
    }
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      let m = 255;
      const y0 = Math.max(0, y - r);
      const y1 = Math.min(h - 1, y + r);
      for (let i = y0; i <= y1; i++) {
        const v = tmp[i * w + x];
        if (v < m) m = v;
      }
      a[y * w + x] = m;
    }
  }
}

/**
 * Pull the backdrop colour back out of partially-keyed pixels.
 *
 * An edge pixel is a mix: `C = a*F + (1-a)*B`. Solving for F and keeping it is
 * what stops every green-screen cut-out from wearing a green rim, and every
 * blue ID-photo subject from having blue hair. The correction is weighted by
 * how transparent the pixel became, so solid interior pixels are untouched.
 *
 * The unmix on its own is not safe. `a` comes from a colour *distance* ramp,
 * not from the true mix fraction, so it routinely overestimates the backdrop
 * share and the "fix" swings the pixel past neutral — a green fringe becomes a
 * magenta one, which looks worse than what it replaced. So the correction is
 * capped at neutral along the backdrop's own chroma axis: the classic spill
 * limiter, with the unmix supplying the amount up to that ceiling.
 */
function applyDespill(image: ImageData, a: Uint8ClampedArray, b: Rgb, amount: number): void {
  // The axis of the backdrop's own colour cast, as a unit vector from grey.
  const bm = (b.r + b.g + b.b) / 3;
  let ur = b.r - bm;
  let ug = b.g - bm;
  let ub = b.b - bm;
  const len = Math.sqrt(ur * ur + ug * ug + ub * ub);
  // A white, grey or black backdrop has no colour to spill. What it does spill
  // is luminance, which cannot be separated from the subject without knowing
  // the subject — so there is nothing honest to do and we leave it alone.
  if (len < 4) return;
  ur /= len;
  ug /= len;
  ub /= len;

  const d = image.data;
  for (let p = 0, i = 0; p < a.length; p++, i += 4) {
    const av = a[p];
    if (av === 0 || av === 255) continue;
    const k = 1 - av / 255; // backdrop share of this pixel
    const keep = 1 - k;
    // Below this the pixel is almost pure backdrop and the division explodes.
    if (keep < 0.15) continue;

    const r0 = d[i];
    const g0 = d[i + 1];
    const b0 = d[i + 2];
    const m0 = (r0 + g0 + b0) / 3;
    const cast = (r0 - m0) * ur + (g0 - m0) * ug + (b0 - m0) * ub;
    if (cast <= 0) continue; // already clean of the backdrop's hue

    const r1 = (r0 - k * b.r) / keep;
    const g1 = (g0 - k * b.g) / keep;
    const b1 = (b0 - k * b.b) / keep;
    const m1 = (r1 + g1 + b1) / 3;
    const after = (r1 - m1) * ur + (g1 - m1) * ug + (b1 - m1) * ub;

    // Never cross zero on the spill axis.
    const w = after < 0 ? Math.min(amount, cast / (cast - after)) : amount;
    d[i] = r0 + (r1 - r0) * w;
    d[i + 1] = g0 + (g1 - g0) * w;
    d[i + 2] = b0 + (b1 - b0) * w;
  }
}

/** Convenience: guess the backdrop and key it in one call. */
export function autoCutout(
  image: ImageData,
  opts: KeyOptions = {},
): { alpha: Alpha; guess: BackdropGuess } {
  const guess = guessBackdrop(image);
  // The matte is produced even when the guess is busy. Deciding what to do with
  // a low-confidence result is the UI's job, not this module's — it may still
  // be a perfectly good starting point for the paint brush.
  return { alpha: keyBackdrop(image, guess.color, opts), guess };
}

/* ---------------------------------------------------------------------------
   Hand correction and compositing
--------------------------------------------------------------------------- */

/**
 * Paint the matte by hand where keying got it wrong.
 *
 * `value` 255 restores subject, 0 removes it. Points are stamped along each
 * segment rather than at the raw sample positions, because pointer events
 * arrive far apart on a fast drag and would otherwise leave a dotted line.
 */
export function paintAlpha(
  a: Alpha,
  stroke: Point[],
  opts: { radius: number; value: number; softness?: number },
): void {
  if (stroke.length === 0) return;
  const r = Math.max(0.5, opts.radius);
  const value = clamp(opts.value, 0, 255);
  const softness = clamp(opts.softness ?? 0.5, 0, 1);
  const inner = r * (1 - softness);

  const stamp = (cx: number, cy: number): void => {
    const x0 = Math.max(0, Math.floor(cx - r));
    const x1 = Math.min(a.width - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r));
    const y1 = Math.min(a.height - 1, Math.ceil(cy + r));
    for (let y = y0; y <= y1; y++) {
      const row = y * a.width;
      const dy = y - cy;
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist > r) continue;
        const wgt = dist <= inner ? 1 : 1 - smoothstep((dist - inner) / (r - inner));
        if (wgt <= 0) continue;
        const p = row + x;
        a.data[p] = Math.round(a.data[p] + (value - a.data[p]) * wgt);
      }
    }
  };

  stamp(stroke[0].x, stroke[0].y);
  const step = Math.max(0.5, r * 0.25);
  for (let i = 1; i < stroke.length; i++) {
    const ax = stroke[i - 1].x;
    const ay = stroke[i - 1].y;
    const bx = stroke[i].x;
    const by = stroke[i].y;
    const len = Math.hypot(bx - ax, by - ay);
    const n = Math.max(1, Math.ceil(len / step));
    for (let s = 1; s <= n; s++) stamp(ax + ((bx - ax) * s) / n, ay + ((by - ay) * s) / n);
  }
}

/** Multiply the image's own alpha channel by the matte, in place. */
export function applyAlpha(image: ImageData, a: Alpha): void {
  const d = image.data;
  const n = Math.min(a.data.length, (d.length / 4) | 0);
  for (let p = 0, i = 3; p < n; p++, i += 4) d[i] = (d[i] * a.data[p]) / 255;
}

export type Backing =
  | { kind: "transparent" }
  | { kind: "color"; color: Rgb }
  | { kind: "blur"; radius: number };

/**
 * Put something behind the subject: transparent, a flat colour, or the photo's
 * own blurred self.
 *
 * The blur backing blurs a copy of the ORIGINAL frame, backdrop included, and
 * composites the subject over it. Blurring the cut-out instead would smear
 * transparency into the halo and look like a bad Zoom filter; blurring the
 * original is what a real wide-aperture lens does and what phone portrait mode
 * imitates.
 */
export function replaceBackdrop(image: ImageData, a: Alpha, backing: Backing): ImageData {
  const { width: w, height: h } = image;
  const src = image.data;
  const out = new Uint8ClampedArray(src.length);

  if (backing.kind === "transparent") {
    out.set(src);
    for (let p = 0, i = 3; p < a.data.length; p++, i += 4) out[i] = (src[i] * a.data[p]) / 255;
    return makeImageData(out, w, h);
  }

  let back: Uint8ClampedArray;
  if (backing.kind === "color") {
    back = new Uint8ClampedArray(src.length);
    for (let i = 0; i < back.length; i += 4) {
      back[i] = backing.color.r;
      back[i + 1] = backing.color.g;
      back[i + 2] = backing.color.b;
      back[i + 3] = 255;
    }
  } else {
    back = blurRgba(src, w, h, Math.max(0, Math.round(backing.radius)));
  }

  for (let p = 0, i = 0; p < a.data.length; p++, i += 4) {
    const t = a.data[p] / 255;
    out[i] = back[i] + (src[i] - back[i]) * t;
    out[i + 1] = back[i + 1] + (src[i + 1] - back[i + 1]) * t;
    out[i + 2] = back[i + 2] + (src[i + 2] - back[i + 2]) * t;
    out[i + 3] = 255;
  }
  return makeImageData(out, w, h);
}

/**
 * Three separable box passes ≈ a Gaussian, at O(w*h) regardless of radius.
 * A square kernel would be O(w*h*r*r) and at a portrait-mode radius of 30 px
 * that is nine hundred reads per pixel, which is seconds, not milliseconds.
 */
function blurRgba(src: Uint8ClampedArray, w: number, h: number, radius: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(src.length);
  out.set(src);
  if (radius <= 0) return out;
  const r = Math.max(1, Math.round(radius / 3));
  const tmp = new Uint8ClampedArray(src.length);
  for (let pass = 0; pass < 3; pass++) {
    boxH(out, tmp, w, h, r);
    boxV(tmp, out, w, h, r);
  }
  return out;
}

function boxH(src: Uint8ClampedArray, dst: Uint8ClampedArray, w: number, h: number, r: number): void {
  const win = r * 2 + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    let s0 = 0;
    let s1 = 0;
    let s2 = 0;
    let s3 = 0;
    for (let k = -r; k <= r; k++) {
      const i = row + clamp(k, 0, w - 1) * 4;
      s0 += src[i];
      s1 += src[i + 1];
      s2 += src[i + 2];
      s3 += src[i + 3];
    }
    for (let x = 0; x < w; x++) {
      const o = row + x * 4;
      dst[o] = s0 / win;
      dst[o + 1] = s1 / win;
      dst[o + 2] = s2 / win;
      dst[o + 3] = s3 / win;
      const add = row + clamp(x + r + 1, 0, w - 1) * 4;
      const sub = row + clamp(x - r, 0, w - 1) * 4;
      s0 += src[add] - src[sub];
      s1 += src[add + 1] - src[sub + 1];
      s2 += src[add + 2] - src[sub + 2];
      s3 += src[add + 3] - src[sub + 3];
    }
  }
}

function boxV(src: Uint8ClampedArray, dst: Uint8ClampedArray, w: number, h: number, r: number): void {
  const win = r * 2 + 1;
  for (let x = 0; x < w; x++) {
    const col = x * 4;
    let s0 = 0;
    let s1 = 0;
    let s2 = 0;
    let s3 = 0;
    for (let k = -r; k <= r; k++) {
      const i = clamp(k, 0, h - 1) * w * 4 + col;
      s0 += src[i];
      s1 += src[i + 1];
      s2 += src[i + 2];
      s3 += src[i + 3];
    }
    for (let y = 0; y < h; y++) {
      const o = y * w * 4 + col;
      dst[o] = s0 / win;
      dst[o + 1] = s1 / win;
      dst[o + 2] = s2 / win;
      dst[o + 3] = s3 / win;
      const add = clamp(y + r + 1, 0, h - 1) * w * 4 + col;
      const sub = clamp(y - r, 0, h - 1) * w * 4 + col;
      s0 += src[add] - src[sub];
      s1 += src[add + 1] - src[sub + 1];
      s2 += src[add + 2] - src[sub + 2];
      s3 += src[add + 3] - src[sub + 3];
    }
  }
}

/**
 * ImageData exists in windows and workers but not in every host this code is
 * exercised in. Reached through globalThis so the module stays importable in a
 * plain Node test run, and constructed through a narrowed alias because the
 * DOM lib's overloads pin the backing buffer type and would otherwise force an
 * extra 48 MB copy on a 12 MP frame just to satisfy the checker.
 */
type ImageDataCtor = new (data: Uint8ClampedArray, w: number, h: number) => ImageData;

function makeImageData(data: Uint8ClampedArray, w: number, h: number): ImageData {
  const ctor = (globalThis as { ImageData?: unknown }).ImageData;
  if (typeof ctor === "function") return new (ctor as ImageDataCtor)(data, w, h);
  return { data, width: w, height: h, colorSpace: "srgb" } as unknown as ImageData;
}
