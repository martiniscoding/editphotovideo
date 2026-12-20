/**
 * The one-click filter library.
 *
 * A filter is nothing but a named bundle of `Adjustments` values, so a filter
 * never does anything the sliders could not do by hand. That is deliberate:
 * applying a filter leaves the user with an editable starting point rather
 * than a black box, and `render.ts` needs no new code path.
 *
 * Filters supersede `presets.ts`. Every preset that shipped there is carried
 * over under the same name and (unless noted) the same numbers, so work people
 * already saved keeps meaning what it meant.
 *
 * The extra thing filters have is strength: `applyFilter` blends the look
 * toward neutral, which is what the intensity slider scrubs.
 */

import { NEUTRAL, clamp, type Adjustments } from "./types";

export type FilterCategory = "basic" | "film" | "mood" | "portrait" | "bw" | "vintage";

export type Filter = {
  id: string;
  name: string;
  category: FilterCategory;
  blurb: string;
  adjust: Partial<Adjustments>;
};

/* ---------------------------------------------------------------------------
   Key bookkeeping

   `lerpAdjustments` has to touch every field of `Adjustments`; a field it
   forgets would silently refuse to animate. Driving the loop off an explicit
   `Record<keyof Adjustments, ...>` turns "someone added a field" into a
   compile error here instead of a bug nobody notices.
--------------------------------------------------------------------------- */

/** Documented min/max for each field, copied from the comments in types.ts. */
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

const ADJUST_KEYS = Object.keys(RANGES) as Array<keyof Adjustments>;

/* ---------------------------------------------------------------------------
   The library

   Each entry is meant to be a look somebody would actually reach for, not the
   previous look with the saturation nudged. Where two filters are close in
   spirit they differ in the part that matters: film looks lift their blacks
   and carry grain, portrait looks trade clarity for vibrance so skin stays
   smooth, mood looks lean on white balance and vignette.
--------------------------------------------------------------------------- */

export const FILTERS: Filter[] = [
  /* ---- basic: everyday fixes, nothing stylised ---- */
  {
    id: "original",
    name: "Original",
    category: "basic",
    blurb: "The photo as it came off the camera, with nothing applied.",
    adjust: {},
  },
  {
    id: "vivid",
    name: "Vivid",
    category: "basic",
    blurb: "Wakes up a flat phone photo without making skin look fake.",
    // vibrance does the lifting, saturation only tops it up, so already-strong
    // colours (a red shirt, a sunset) do not clip.
    adjust: { vibrance: 38, saturation: 14, contrast: 12, clarity: 14 },
  },
  {
    id: "punch",
    name: "Punch",
    category: "basic",
    blurb: "For a picture that looks washed out and needs real contrast back.",
    adjust: { contrast: 26, blacks: -22, whites: 14, clarity: 26, vibrance: 18 },
  },
  {
    id: "warm",
    name: "Warm",
    category: "basic",
    blurb: "Fixes a photo shot under cold daylight or a grey sky.",
    adjust: { warmth: 34, exposure: 4, vibrance: 14, highlights: -10 },
  },
  {
    id: "cool",
    name: "Cool",
    category: "basic",
    blurb: "Takes the orange cast off a photo shot under indoor bulbs.",
    adjust: { warmth: -32, tint: -8, contrast: 8, shadows: 8 },
  },
  {
    id: "landscape",
    name: "Landscape",
    category: "basic",
    blurb: "Pulls detail out of hills, clouds and foliage in a wide shot.",
    adjust: { clarity: 24, vibrance: 28, shadows: 12, sharpen: 24, contrast: 10 },
  },

  /* ---- film: emulsion behaviour, so lifted blacks and grain ---- */
  {
    id: "film",
    name: "Film",
    category: "film",
    blurb: "A gentle colour-negative look for photos of people and places.",
    // Positive blacks lift the shadows off pure black: that milky toe is the
    // single thing that reads as "film" more than any colour shift.
    adjust: { fade: 24, contrast: 10, warmth: 12, vignette: 14, grain: 24, blacks: 12 },
  },
  {
    id: "super8",
    name: "Super 8",
    category: "film",
    blurb: "Heavy grain and a warm, soft frame, like a home movie still.",
    adjust: {
      fade: 34,
      warmth: 22,
      grain: 48,
      contrast: -6,
      blacks: 20,
      saturation: -10,
      vignette: 26,
      highlights: -8,
    },
  },
  {
    id: "bleach-bypass",
    name: "Bleach Bypass",
    category: "film",
    blurb: "Drains the colour and keeps the contrast hard, good for gritty street shots.",
    // Near-monochrome but not grayscale: a trace of colour survives, which is
    // what separates this from the black-and-white set.
    adjust: { saturation: -46, contrast: 34, clarity: 26, whites: 18, blacks: -18, sharpen: 14 },
  },
  {
    id: "cross-process",
    name: "Cross Process",
    category: "film",
    blurb: "The wrong-chemistry look: skewed colours and crushed, cyan-ish shadows.",
    adjust: {
      hue: -12,
      tint: 18,
      contrast: 22,
      shadows: -14,
      highlights: 12,
      saturation: 22,
      blacks: 14,
    },
  },
  {
    id: "slide-film",
    name: "Slide Film",
    category: "film",
    blurb: "Dense, saturated colour with deep blacks, best on travel and nature shots.",
    adjust: { contrast: 18, saturation: 16, blacks: -14, clarity: 10, vibrance: 10, warmth: 6 },
  },

  /* ---- mood: white balance and light shaping carry these ---- */
  {
    id: "cinematic",
    name: "Cinematic",
    category: "mood",
    blurb: "Warm skin against cool, lifted shadows, the way a film still is graded.",
    // There is no split-tone control, so the teal/orange feel is approximated:
    // warmth pushes the midtones and highlights orange, the green tint plus a
    // faded, lifted toe keeps the shadows from going warm with them.
    adjust: {
      contrast: 16,
      shadows: -10,
      warmth: 10,
      tint: -6,
      fade: 12,
      blacks: 8,
      vignette: 18,
      saturation: -8,
    },
  },
  {
    id: "golden-hour",
    name: "Golden Hour",
    category: "mood",
    blurb: "Puts late-afternoon sun back into a photo taken too early in the day.",
    adjust: {
      warmth: 44,
      exposure: 8,
      highlights: -14,
      shadows: 14,
      vibrance: 20,
      fade: 8,
      vignette: 10,
    },
  },
  {
    id: "blue-hour",
    name: "Blue Hour",
    category: "mood",
    blurb: "A cold dusk feel for cityscapes and anything shot just after sunset.",
    adjust: { warmth: -44, tint: 10, exposure: -6, shadows: 16, contrast: 12, vibrance: 12 },
  },
  {
    id: "moody",
    name: "Moody",
    category: "mood",
    blurb: "Darkens and desaturates for a heavy, overcast mood.",
    adjust: {
      exposure: -8,
      contrast: 22,
      highlights: -24,
      shadows: -16,
      saturation: -18,
      clarity: 18,
      vignette: 30,
      blacks: 10,
    },
  },
  {
    id: "neon-night",
    name: "Neon Night",
    category: "mood",
    blurb: "Makes signs and city lights glow against hard black streets.",
    adjust: {
      contrast: 28,
      blacks: -26,
      saturation: 30,
      warmth: -18,
      tint: 14,
      clarity: 16,
      vignette: 24,
      sharpen: 10,
    },
  },

  /* ---- portrait: restrained contrast, vibrance over saturation ---- */
  {
    id: "portrait",
    name: "Portrait",
    category: "portrait",
    blurb: "Opens up a face in shadow and keeps skin tones natural.",
    // Negative clarity is the point: it softens the local contrast that makes
    // pores and fine lines stand out, without blurring the whole frame.
    adjust: { shadows: 16, highlights: -18, clarity: -8, vibrance: 16, warmth: 8 },
  },
  {
    id: "soft-skin",
    name: "Soft Skin",
    category: "portrait",
    blurb: "Smooths skin texture for a close-up while leaving the eyes crisp.",
    adjust: { clarity: -26, blur: 6, highlights: -10, shadows: 14, vibrance: 12, warmth: 10, sharpen: 8 },
  },
  {
    id: "glow",
    name: "Glow",
    category: "portrait",
    blurb: "A bright, airy finish for wedding and newborn photos.",
    adjust: { exposure: 10, fade: 18, highlights: -12, clarity: -18, vibrance: 14, warmth: 12, blur: 4 },
  },
  {
    id: "studio",
    name: "Studio",
    category: "portrait",
    blurb: "Clean, sharp and neutral, for headshots and product shots on white.",
    adjust: { contrast: 14, whites: 12, blacks: -10, clarity: 6, vibrance: 10, sharpen: 18, highlights: -8 },
  },

  /* ---- bw ---- */
  {
    id: "mono",
    name: "Mono",
    category: "bw",
    blurb: "Straight black and white when colour is a distraction.",
    adjust: { grayscale: 100, contrast: 16, clarity: 14 },
  },
  {
    id: "noir",
    name: "Noir",
    category: "bw",
    blurb: "Hard, dark black and white with grain and a heavy vignette.",
    adjust: { grayscale: 100, contrast: 30, blacks: -26, whites: 16, grain: 22, vignette: 22 },
  },
  {
    id: "high-key-mono",
    name: "High Key Mono",
    category: "bw",
    blurb: "Bright, low-contrast black and white for portraits on a white backdrop.",
    adjust: {
      grayscale: 100,
      exposure: 14,
      contrast: -10,
      highlights: 10,
      whites: 22,
      blacks: 20,
      fade: 14,
    },
  },
  {
    id: "street-mono",
    name: "Street Mono",
    category: "bw",
    blurb: "Gritty, textured black and white for documentary and street frames.",
    adjust: { grayscale: 100, contrast: 22, clarity: 30, sharpen: 26, grain: 30, blacks: -12 },
  },

  /* ---- vintage: age, not accuracy ---- */
  {
    id: "fade",
    name: "Fade",
    category: "vintage",
    blurb: "A washed-out look for a soft, understated feed.",
    adjust: { fade: 40, saturation: -16, contrast: -6, blacks: 18 },
  },
  {
    id: "matte",
    name: "Matte",
    category: "vintage",
    blurb: "Flattens the blacks and highlights into a printed, paper-like finish.",
    adjust: { blacks: 26, highlights: -16, saturation: -8, clarity: -10 },
  },
  {
    id: "sepia",
    name: "Sepia",
    category: "vintage",
    blurb: "The old brown-photograph look for family archive pictures.",
    adjust: { sepia: 70, warmth: 14, contrast: 6, fade: 10 },
  },
  {
    id: "polaroid",
    name: "Polaroid",
    category: "vintage",
    blurb: "Soft, slightly warm and faded, like an instant print left in a drawer.",
    adjust: {
      fade: 30,
      warmth: 18,
      saturation: -12,
      contrast: -8,
      blacks: 22,
      highlights: -10,
      grain: 14,
      vignette: 12,
    },
  },
  {
    id: "retro-70s",
    name: "Retro 70s",
    category: "vintage",
    blurb: "A sun-bleached orange cast for a deliberately dated throwback.",
    // Partial sepia rather than full: colour still shows through, which is
    // what keeps this from collapsing into the Sepia filter.
    adjust: {
      sepia: 30,
      warmth: 26,
      fade: 22,
      saturation: -6,
      contrast: 8,
      grain: 18,
      vignette: 20,
      highlights: -12,
    },
  },
];

export const CATEGORIES: { id: FilterCategory; label: string }[] = [
  { id: "basic", label: "Basic" },
  { id: "film", label: "Film" },
  { id: "mood", label: "Mood" },
  { id: "portrait", label: "Portrait" },
  { id: "bw", label: "B&W" },
  { id: "vintage", label: "Vintage" },
];

export function filtersIn(cat: FilterCategory): Filter[] {
  return FILTERS.filter((f) => f.category === cat);
}

export function getFilter(id: string): Filter | undefined {
  return FILTERS.find((f) => f.id === id);
}

/* ---------------------------------------------------------------------------
   Applying
--------------------------------------------------------------------------- */

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Round off float dust so the sliders show tidy numbers. */
function tidy(v: number): number {
  return Math.round(v * 1000) / 1000;
}

/**
 * Blend every field of `a` toward `b`.
 *
 * `t` outside 0..1 is clamped, and the endpoints are returned as plain copies
 * so a no-op blend is exactly equal to its input rather than almost equal.
 */
export function lerpAdjustments(a: Adjustments, b: Adjustments, t: number): Adjustments {
  const k = clamp(t, 0, 1);
  if (k === 0) return { ...a };
  if (k === 1) return { ...b };

  // Start from a copy so the result is a complete Adjustments even before the
  // loop runs; the loop then overwrites every key, enforced by ADJUST_KEYS.
  const out: Adjustments = { ...a };
  for (const key of ADJUST_KEYS) {
    const [lo, hi] = RANGES[key];
    out[key] = clamp(tidy(lerp(a[key], b[key], k)), lo, hi);
  }
  return out;
}

/**
 * Apply a filter on top of `base` at a given strength.
 *
 * The blend runs from NEUTRAL to the filter's own values, *not* from `base`,
 * and only the keys the filter names are written back. That makes stacking
 * predictable: if the user has already pushed exposure by hand, a filter that
 * says nothing about exposure leaves it alone, and one that does says exactly
 * what exposure it wants at full strength no matter where the user left it.
 * The alternative (blending from `base`) would make a filter's final look
 * depend on the edits that came before it, so the same filter at the same
 * intensity would land somewhere different every time.
 *
 * `amount` 0 is a true no-op and returns a copy of `base` unchanged.
 */
export function applyFilter(base: Adjustments, filter: Filter, amount = 1): Adjustments {
  const k = clamp(amount, 0, 1);
  const out: Adjustments = { ...base };
  if (k === 0) return out;

  for (const key of ADJUST_KEYS) {
    const target = filter.adjust[key];
    if (target === undefined) continue; // not this filter's business
    const [lo, hi] = RANGES[key];
    out[key] = clamp(tidy(lerp(NEUTRAL[key], target, k)), lo, hi);
  }
  return out;
}

/** Full-strength values for a filter on a clean slate; the `applyPreset` analogue. */
export function filterAdjustments(filter: Filter): Adjustments {
  return applyFilter({ ...NEUTRAL }, filter, 1);
}
