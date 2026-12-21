/**
 * Automatic enhancement: look at a photo, decide what the sliders should say.
 *
 * "Auto enhance" is the most-pressed button in any consumer photo editor,
 * because most people do not want to learn nineteen sliders — they want the
 * picture to stop looking flat. This module is that button's brain.
 *
 * Nothing here touches a pixel. Every function returns `Adjustments` values and
 * hands them to the existing render pipeline, which matters for three reasons:
 * the result is undoable like any other edit, it costs no new render code, and
 * — the important one — the user can see exactly what was done and move any
 * slider afterwards. An auto-fix you can inspect and argue with beats a black
 * box that "improves" the photo in ways nobody can name or reverse.
 *
 * The other principle is restraint. `autoEnhance` returns only the keys it
 * deliberately decided on, so a photo that is already well exposed gets back an
 * almost empty object and `explain` has nothing to say. Being willing to do
 * nothing is a feature: the common failure of auto-enhance is not that it is
 * too weak, it is that it mangles pictures that were already fine.
 */

import { clamp, type Adjustments } from "./types";

/* ---------------------------------------------------------------------------
   Ranges

   Copied from the comments in types.ts. Everything this module returns goes
   through `fit`, so no analysis quirk can push a slider out of its documented
   range and into whatever the renderer does with nonsense.
--------------------------------------------------------------------------- */

const RANGES: Record<keyof Adjustments, readonly [number, number]> = {
  exposure: [-100, 100],
  contrast: [-100, 100],
  highlights: [-100, 100],
  shadows: [-100, 100],
  whites: [-100, 100],
  blacks: [-100, 100],
  clarity: [-100, 100],
  sharpen: [0, 100],
  saturation: [-100, 100],
  vibrance: [-100, 100],
  warmth: [-100, 100],
  tint: [-100, 100],
  hue: [-180, 180],
  blur: [0, 100],
  vignette: [0, 100],
  fade: [0, 100],
  grain: [0, 100],
  grayscale: [0, 100],
  sepia: [0, 100],
};

/** Round to a whole slider step and clamp into the documented range. */
function fit(key: keyof Adjustments, value: number): number {
  const [lo, hi] = RANGES[key];
  return clamp(Math.round(value), lo, hi);
}

/* ---------------------------------------------------------------------------
   Sampling

   A 12 MP photo has twelve million pixels and an analysis that reads them all
   is a visible pause on a phone. Reading a grid of ~250k is statistically
   indistinguishable for histogram work. The stride is two-dimensional on
   purpose: a flat `i += step` over a row-major array lands on the same column
   every row whenever step and width share a factor, which is exactly how you
   end up measuring a window frame instead of a photo.
--------------------------------------------------------------------------- */

const DEFAULT_SAMPLE = 250_000;

function strideFor(image: ImageData, sample: number): number {
  const total = image.width * image.height;
  const want = Math.max(1000, Math.floor(sample));
  if (total <= want) return 1;
  return Math.max(1, Math.round(Math.sqrt(total / want)));
}

/** Rec. 709 luma, which is what "brightness" means to an eye looking at sRGB. */
function lumaOf(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/* ---------------------------------------------------------------------------
   Histogram
--------------------------------------------------------------------------- */

export type Histogram = { r: Uint32Array; g: Uint32Array; b: Uint32Array; luma: Uint32Array };

export function histogram(image: ImageData, sample: number = DEFAULT_SAMPLE): Histogram {
  const r = new Uint32Array(256);
  const g = new Uint32Array(256);
  const b = new Uint32Array(256);
  const luma = new Uint32Array(256);

  const { width, height, data } = image;
  const step = strideFor(image, sample);

  for (let y = 0; y < height; y += step) {
    const row = y * width;
    for (let x = 0; x < width; x += step) {
      const i = (row + x) * 4;
      // A transparent pixel has no colour worth measuring; counting it as
      // black would invent shadow clipping in every logo and cut-out.
      if (data[i + 3] === 0) continue;
      const pr = data[i];
      const pg = data[i + 1];
      const pb = data[i + 2];
      r[pr]++;
      g[pg]++;
      b[pb]++;
      luma[Math.round(lumaOf(pr, pg, pb))]++;
    }
  }

  return { r, g, b, luma };
}

/** Total samples in a channel histogram. */
function binTotal(bins: Uint32Array): number {
  let n = 0;
  for (let i = 0; i < 256; i++) n += bins[i];
  return n;
}

/**
 * The value below which `p` of the samples fall, 0..1.
 *
 * Percentiles, never the absolute min and max: one hot pixel from a sensor
 * defect or one blown specular highlight would otherwise define the entire
 * correction for the whole photo.
 */
function percentile(bins: Uint32Array, total: number, p: number): number {
  if (total <= 0) return 0;
  const target = p * total;
  let seen = 0;
  for (let i = 0; i < 256; i++) {
    seen += bins[i];
    if (seen >= target) return i;
  }
  return 255;
}

/* ---------------------------------------------------------------------------
   Analysis
--------------------------------------------------------------------------- */

export type Analysis = {
  /** Percentile luma values, 0..255. */
  blackPoint: number;
  whitePoint: number;
  median: number;
  meanLuma: number;
  /** 0..1, how much of the range the photo actually uses. */
  contrastUse: number;
  clippedShadows: number; // fraction of pixels at 0
  clippedHighlights: number; // fraction at 255
  /** Estimated colour cast as a neutral-grey offset. */
  cast: { warmth: number; tint: number };
  saturationMean: number; // 0..1
  /** Rough focus measure from local gradient energy; low means soft or blurred. */
  sharpness: number;
  /** True when the subject is much darker than the background. */
  backlit: boolean;
};

/*
   Colour-cast estimation, and the two ways it classically goes wrong.

   Plain grey-world (average everything, assume the average is grey) fails on
   any photo with a big saturated region: a blue sky drags the average blue, so
   the "fix" bakes an orange cast into a picture that was correct, and a red
   jumper does the reverse. So the average is taken only over near-neutral
   pixels — ones whose channel spread is small relative to their brightness.
   Sky and jumper are strongly chromatic and drop out; walls, pavement, skin,
   cloud and paper stay in, and those are the surfaces whose true colour we can
   actually guess at.

   The threshold has to adapt, though. A *strong* orange cast makes genuinely
   neutral surfaces measurably chromatic — grey card at (180,150,120) has a
   spread of 0.33 — so a fixed tight threshold would reject the very pixels
   that carry the evidence and report no cast at all on the worst photos. The
   sampled saturations are therefore bucketed, and the tightest bucket cut that
   still holds a usable share of the image is used.

   Clipped pixels are excluded at both ends: a blown highlight is (255,255,255)
   whatever light it was shot under, and crushed shadows are noise.
*/
const SAT_BANDS = 24; // buckets of 1/24 saturation
const MIN_NEUTRAL_SHARE = 0.06; // a cut must hold this much of the image to be trusted
const MAX_NEUTRAL_SAT = 0.62; // above this a pixel is a colour, not a cast-bearing surface
const CAST_GAIN = 90; // channel-ratio imbalance -> slider units
const CAST_LIMIT = 45; // auto white balance never swings further than this

export function analyse(image: ImageData, sample: number = DEFAULT_SAMPLE): Analysis {
  const hist = histogram(image, sample);
  const total = binTotal(hist.luma);

  const blackPoint = percentile(hist.luma, total, 0.005);
  const whitePoint = percentile(hist.luma, total, 0.995);
  const median = percentile(hist.luma, total, 0.5);

  let lumaSum = 0;
  for (let i = 0; i < 256; i++) lumaSum += i * hist.luma[i];
  const meanLuma = total > 0 ? lumaSum / total : 0;

  const clippedShadows = total > 0 ? hist.luma[0] / total : 0;
  const clippedHighlights = total > 0 ? hist.luma[255] / total : 0;
  const contrastUse = clamp((whitePoint - blackPoint) / 255, 0, 1);

  /* Second sampled pass: everything histograms cannot tell us — per-pixel
     colour relationships, local gradients, and where in the frame the light
     is. Same grid, so the cost is the same again and still milliseconds. */
  const { width, height, data } = image;
  const step = strideFor(image, sample);

  const bandR = new Float64Array(SAT_BANDS);
  const bandG = new Float64Array(SAT_BANDS);
  const bandB = new Float64Array(SAT_BANDS);
  const bandN = new Float64Array(SAT_BANDS);

  let satSum = 0;
  let satCount = 0;
  let gradSum = 0;
  let gradCount = 0;

  // Centre box (middle third) against the outer frame, for backlight.
  const cx0 = width / 3;
  const cx1 = (width * 2) / 3;
  const cy0 = height / 3;
  const cy1 = (height * 2) / 3;
  let centreSum = 0;
  let centreN = 0;
  let borderSum = 0;
  let borderN = 0;

  let samples = 0;

  for (let y = 0; y < height; y += step) {
    const row = y * width;
    for (let x = 0; x < width; x += step) {
      const i = (row + x) * 4;
      if (data[i + 3] === 0) continue;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      samples++;

      const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
      const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
      const sat = mx > 0 ? (mx - mn) / mx : 0;

      if (mx > 16) {
        // Pure black carries no colour; including it would report
        // every night photo as perfectly neutral and fully desaturated.
        satSum += sat;
        satCount++;
      }

      // Neutral-pixel accumulator for the cast estimate.
      if (mx < 250 && mn > 12) {
        const band = Math.min(SAT_BANDS - 1, Math.floor(sat * SAT_BANDS));
        bandR[band] += r;
        bandG[band] += g;
        bandB[band] += b;
        bandN[band]++;
      }

      const l = lumaOf(r, g, b);
      if (x >= cx0 && x < cx1 && y >= cy0 && y < cy1) {
        centreSum += l;
        centreN++;
      } else {
        borderSum += l;
        borderN++;
      }

      // Gradient energy against the immediately adjacent pixels, not the
      // next sample: focus is a property of neighbouring pixels, and
      // measuring across a stride would call every downsized photo blurry.
      if (x + 1 < width && y + 1 < height) {
        const ih = (row + x + 1) * 4;
        const iv = (row + width + x) * 4;
        const lh = lumaOf(data[ih], data[ih + 1], data[ih + 2]);
        const lv = lumaOf(data[iv], data[iv + 1], data[iv + 2]);
        gradSum += Math.abs(lh - l) + Math.abs(lv - l);
        gradCount++;
      }
    }
  }

  const saturationMean = satCount > 0 ? clamp(satSum / satCount, 0, 1) : 0;

  // ~18 units of mean gradient is a crisp photo; below about a third of that
  // the picture is soft. Clamped so the number always reads as 0..1.
  const sharpness = gradCount > 0 ? clamp(gradSum / gradCount / 18, 0, 1) : 0;

  const centre = centreN > 0 ? centreSum / centreN : 0;
  const border = borderN > 0 ? borderSum / borderN : 0;
  const backlit = centreN > 0 && borderN > 0 && border - centre > 35 && centre < 110;

  let cast = { warmth: 0, tint: 0 };
  if (samples > 0) {
    const needed = samples * MIN_NEUTRAL_SHARE;
    let sr = 0;
    let sg = 0;
    let sb = 0;
    let n = 0;
    // The cut may only widen to MAX_NEUTRAL_SAT. Without that ceiling the loop
    // would eventually swallow every band and "find" a neutral set in a photo
    // of nothing but primary colours, which is how a picture of red and green
    // stripes gets white-balanced into mud. The ceiling sits high enough to
    // admit a grey card under a hard tungsten cast (spread ~0.55) and still
    // reject real colour: sky, foliage and a red coat all run above it. It
    // only decides anything for images with no neutral pixels at all, because
    // where there are some, the loop stops at the tight bands long before here.
    const lastBand = Math.ceil(MAX_NEUTRAL_SAT * SAT_BANDS);
    for (let band = 0; band < lastBand; band++) {
      sr += bandR[band];
      sg += bandG[band];
      sb += bandB[band];
      n += bandN[band];
      // Stop at the tightest cut that still describes enough of the image.
      if (n >= needed) break;
    }
    if (n >= needed && n > 0) {
      const mr = sr / n;
      const mg = sg / n;
      const mb = sb / n;
      const grey = (mr + mg + mb) / 3;
      if (grey > 1) {
        // Positive warmth = the photo is too orange; positive tint = too
        // magenta. Same sign convention as the sliders, so the correction is
        // simply the negated cast.
        cast = {
          warmth: clamp(((mr - mb) / grey) * CAST_GAIN, -CAST_LIMIT, CAST_LIMIT),
          tint: clamp((((mr + mb) / 2 - mg) / grey) * CAST_GAIN, -CAST_LIMIT, CAST_LIMIT),
        };
      }
    }
    // If no cut held enough pixels the image is chromatic everywhere (a sunset,
    // a macro of a flower). There is no neutral to reason from, so we report no
    // cast rather than guessing — guessing is how sunsets get "corrected" grey.
  }

  return {
    blackPoint,
    whitePoint,
    median,
    meanLuma,
    contrastUse,
    clippedShadows,
    clippedHighlights,
    cast,
    saturationMean,
    sharpness,
    backlit,
  };
}

/* ---------------------------------------------------------------------------
   Deciding
--------------------------------------------------------------------------- */

export type AutoStrength = "gentle" | "normal" | "strong";
export type AutoOptions = { strength?: AutoStrength; keepColor?: boolean; keepExposure?: boolean };

const STRENGTH: Record<AutoStrength, number> = { gentle: 0.6, normal: 1, strong: 1.45 };

function gainOf(s: AutoStrength | undefined): number {
  return STRENGTH[s ?? "normal"];
}

/**
 * Write a key only if it is worth writing.
 *
 * Everything below `dead` is noise the user would never see but would read in
 * the slider panel as "the computer fiddled with my photo", so it is dropped.
 */
function put(
  out: Partial<Adjustments>,
  key: keyof Adjustments,
  value: number,
  dead = 2,
): void {
  const v = fit(key, value);
  if (Math.abs(v) < dead) return;
  out[key] = v;
}

function whiteBalanceFrom(a: Analysis): Pick<Adjustments, "warmth" | "tint"> {
  return {
    // Correct toward neutral, but only ~85% of the way: a photo corrected to a
    // perfect grey world looks clinical, and candlelight is supposed to be warm.
    warmth: fit("warmth", -a.cast.warmth * 0.85),
    tint: fit("tint", -a.cast.tint * 0.85),
  };
}

/** Just the white balance part, for a separate "auto colour" button. */
export function autoWhiteBalance(image: ImageData): Pick<Adjustments, "warmth" | "tint"> {
  return whiteBalanceFrom(analyse(image));
}

/** Levels decided from one analysis, shared by `autoLevels` and `autoEnhance`. */
function levelsFrom(a: Analysis, gain: number): Pick<Adjustments, "exposure" | "contrast" | "whites" | "blacks"> {
  // Pull the ends of the histogram out to where real black and real white are,
  // which is what makes a flat picture look like a photograph again.
  const blackGap = a.blackPoint - 4; // >0: nothing in the photo is actually dark
  const whiteGap = 251 - a.whitePoint; // >0: nothing in the photo is actually bright

  let blacks = 0;
  if (blackGap > 4) blacks = -blackGap * 0.55 * gain; // negative deepens
  else if (a.clippedShadows > 0.04) blacks = Math.min(22, a.clippedShadows * 180) * gain; // lift crushed shadows

  let whites = 0;
  if (whiteGap > 4) whites = whiteGap * 0.5 * gain;
  else if (a.clippedHighlights > 0.04) whites = -Math.min(22, a.clippedHighlights * 180) * gain;

  // Contrast only when the photo genuinely occupies little of the range. The
  // end-point moves above already add apparent contrast, so this stays small.
  let contrast = 0;
  if (a.contrastUse < 0.78) contrast = (0.78 - a.contrastUse) * 55 * gain;
  else if (a.contrastUse > 0.99 && a.clippedShadows + a.clippedHighlights > 0.08) {
    contrast = -8 * gain; // already clipping at both ends; more contrast only destroys
  }

  // Midtone placement. 118 is a touch under mid-grey, which is where most
  // pleasing photographs sit; the gain is deliberately low because exposure is
  // the adjustment people notice being wrong.
  let exposure = 0;
  const medianGap = 118 - a.median;
  if (Math.abs(medianGap) > 10) exposure = medianGap * 0.3 * gain;

  return {
    exposure: fit("exposure", clamp(exposure, -30, 30)),
    contrast: fit("contrast", clamp(contrast, -25, 40)),
    whites: fit("whites", clamp(whites, -35, 45)),
    blacks: fit("blacks", clamp(blacks, -45, 35)),
  };
}

/** Just levels, for "auto contrast". */
export function autoLevels(
  image: ImageData,
  opts: { strength?: AutoStrength } = {},
): Pick<Adjustments, "exposure" | "contrast" | "whites" | "blacks"> {
  return levelsFrom(analyse(image), gainOf(opts.strength));
}

/** The whole point: look at a photo, return the sliders it needs. */
export function autoEnhance(image: ImageData, opts: AutoOptions = {}): Partial<Adjustments> {
  const a = analyse(image);
  const gain = gainOf(opts.strength);
  const out: Partial<Adjustments> = {};

  const lv = levelsFrom(a, gain);
  put(out, "contrast", lv.contrast, 3);
  put(out, "whites", lv.whites, 3);
  put(out, "blacks", lv.blacks, 3);

  /* Backlight. When the middle of the frame is far darker than its
     surroundings — someone photographed against a window or a bright sky —
     raising exposure is the wrong move: it opens the face a little and blows
     the background out completely. Lifting shadows opens the subject and
     leaves the highlights where they are. */
  if (!opts.keepExposure) {
    if (a.backlit) {
      put(out, "shadows", clamp(34 * gain, 0, 55), 3);
      put(out, "highlights", clamp(-16 * gain, -40, 0), 3);
    } else {
      put(out, "exposure", lv.exposure, 3);
      // Open shadows a little when the dark end is genuinely crowded.
      if (a.clippedShadows > 0.03 || a.median < 85) {
        put(out, "shadows", clamp(16 * gain, 0, 30), 3);
      }
      // Pull highlights back when the bright end is clipping.
      if (a.clippedHighlights > 0.02) {
        put(out, "highlights", clamp(-18 * gain, -35, 0), 3);
      }
    }
  }

  if (!opts.keepColor) {
    const wb = whiteBalanceFrom(a); // reuse the analysis; a second pass buys nothing
    put(out, "warmth", wb.warmth * gain, 3);
    put(out, "tint", wb.tint * gain, 3);

    /* Colour, carefully. `vibrance` and never `saturation`: vibrance spares
       pixels that are already strongly coloured, so a red coat or a sunset
       does not clip, and skin — which is low-saturation and the first thing
       to look wrong — comes up gently. Blanket auto-saturation is precisely
       what makes an edited photo look cheap, so there is a ceiling, and an
       image that is already colourful gets nothing. */
    // The lower bound matters as much as the upper one: a photo with almost no
    // colour in it is usually meant that way (fog, snow, a black-and-white
    // scan), and vibrance has nothing to act on there anyway, so writing a
    // value would only be noise in the slider panel.
    if (a.saturationMean > 0.05 && a.saturationMean < 0.3) {
      const v = (0.3 - a.saturationMean) * 90 * gain;
      put(out, "vibrance", clamp(v, 0, 26), 4);
    }
  }

  /* Sharpening only when the photo is measurably soft, and never on a crisp
     one: oversharpening leaves halos that no slider can take back out, and
     "this photo looks over-processed" is a worse outcome than "this photo is
     slightly soft". The lower bound guards flat, near-gradientless images
     (scans of paper, screenshots, synthetic fills) where there is no detail to
     sharpen and the only thing a big radius would find is noise. */
  if (a.sharpness > 0.06 && a.sharpness < 0.34) {
    put(out, "sharpen", clamp((0.34 - a.sharpness) * 90 * gain, 0, 30), 4);
  }

  return out;
}

/* ---------------------------------------------------------------------------
   Explaining

   The UI can show these under the Auto button. A user who can read "opened up
   the shadows" is a user who knows which slider to reach for when they
   disagree, which is the entire argument for returning Adjustments.
--------------------------------------------------------------------------- */

type Phrase = { up: string; down: string };

const PHRASES: Partial<Record<keyof Adjustments, Phrase>> = {
  exposure: { up: "Brightened the photo overall.", down: "Brought the overall brightness down." },
  contrast: { up: "Added contrast; the photo was using little of its range.", down: "Eased the contrast back off clipped ends." },
  highlights: { up: "Lifted the highlights.", down: "Recovered detail in the brightest areas." },
  shadows: { up: "Opened up the dark areas.", down: "Deepened the dark areas." },
  whites: { up: "Stretched the brightest tones up to true white.", down: "Pulled the brightest tones back from white." },
  blacks: { up: "Lifted the blacks off pure black.", down: "Set a true black point." },
  clarity: { up: "Added local contrast.", down: "Softened local contrast." },
  sharpen: { up: "Sharpened a slightly soft image.", down: "Sharpened a slightly soft image." },
  saturation: { up: "Raised saturation.", down: "Lowered saturation." },
  vibrance: { up: "Lifted the muted colours, leaving strong ones alone.", down: "Calmed the colours down." },
  warmth: { up: "Warmed up a cold, blue cast.", down: "Took an orange cast off the photo." },
  tint: { up: "Corrected a green cast.", down: "Corrected a magenta cast." },
  hue: { up: "Shifted the hues.", down: "Shifted the hues." },
  blur: { up: "Added blur.", down: "Added blur." },
  vignette: { up: "Darkened the corners.", down: "Darkened the corners." },
  fade: { up: "Faded the image.", down: "Faded the image." },
  grain: { up: "Added grain.", down: "Added grain." },
  grayscale: { up: "Converted to black and white.", down: "Converted to black and white." },
  sepia: { up: "Applied a sepia tone.", down: "Applied a sepia tone." },
};

/** Stable reading order: tone, then colour, then detail. */
const EXPLAIN_ORDER: Array<keyof Adjustments> = [
  "exposure",
  "contrast",
  "highlights",
  "shadows",
  "whites",
  "blacks",
  "warmth",
  "tint",
  "vibrance",
  "saturation",
  "hue",
  "clarity",
  "sharpen",
  "blur",
  "vignette",
  "fade",
  "grain",
  "grayscale",
  "sepia",
];

/** One short sentence per change, so the UI can say what it did. */
export function explain(a: Partial<Adjustments>): string[] {
  const lines: string[] = [];
  for (const key of EXPLAIN_ORDER) {
    const v = a[key];
    if (v === undefined || v === 0) continue; // a key set to zero changed nothing
    const phrase = PHRASES[key];
    if (!phrase) continue;
    lines.push(v > 0 ? phrase.up : phrase.down);
  }
  return lines;
}
