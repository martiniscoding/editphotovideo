/**
 * Animation helpers: presets, curve sampling, and speed ramps.
 *
 * Pure functions only — no React, no DOM, no canvas. The UI in
 * `components/video/CurveEditor.tsx`, `KeyframeEditor.tsx` and
 * `panels.motion.tsx` is a thin shell over everything in this file, which
 * means the maths can be reasoned about (and later tested) on its own.
 *
 * Two things here deserve care:
 *
 *  1. `easeAt` **must** stay identical to the private `ease` in
 *     `timeline.keyframes.ts`. That one drives the renderer; this one draws
 *     the curve the user is editing. If they drift, the graph lies about what
 *     will be exported. They are duplicated rather than shared only because
 *     `timeline.keyframes.ts` belongs to the engine and does not export it.
 *
 *  2. The speed ramp is an *integral*, not a lookup. See `rampedMediaTime`.
 */

import {
  FULL_CROP,
  clipDuration,
  type AnimatableKey,
  type Clip,
  type ColorAdjust,
  type Easing,
  type Keyframe,
  type KeyframeTrack,
} from "./types";

/* ---------------------------------------------------------------------------
   Easing
--------------------------------------------------------------------------- */

/** Mirror of the renderer's easing. Keep in step with `timeline.keyframes.ts`. */
export function easeAt(u: number, kind: Easing): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  switch (kind) {
    case "hold":
      return 0;
    case "ease":
      return u * u * (3 - 2 * u);
    case "easeIn":
      return u * u * u;
    case "easeOut": {
      const v = 1 - u;
      return 1 - v * v * v;
    }
    default:
      return u;
  }
}

export const EASINGS: ReadonlyArray<{ id: Easing; label: string; hint: string }> = [
  { id: "linear", label: "Linear", hint: "Constant pace" },
  { id: "ease", label: "Smooth", hint: "Slow in and out" },
  { id: "easeIn", label: "Ease in", hint: "Starts gently" },
  { id: "easeOut", label: "Ease out", hint: "Stops gently" },
  { id: "hold", label: "Hold", hint: "Jumps at the next key" },
];

/**
 * ∫₀ˣ easeAt(u) du, in closed form — no numeric integration anywhere in this
 * file. Used by the speed ramp, where the area under the speed curve *is* the
 * amount of source media consumed.
 */
export function easeIntegral(x: number, kind: Easing): number {
  const u = Math.max(0, Math.min(1, x));
  switch (kind) {
    case "hold":
      return 0; // the value is held at the left key, so it contributes nothing
    case "ease": {
      // ∫ 3u² - 2u³ = u³ - u⁴/2
      return u * u * u - (u * u * u * u) / 2;
    }
    case "easeIn":
      return (u * u * u * u) / 4; // ∫ u³ = u⁴/4
    case "easeOut": {
      // ∫ 1 - (1-u)³ = u - (1 - (1-u)⁴)/4
      const v = 1 - u;
      return u - (1 - v * v * v * v) / 4;
    }
    default:
      return (u * u) / 2; // ∫ u = u²/2
  }
}

/* ---------------------------------------------------------------------------
   The catalogue of animatable properties

   The UI needs a label, a group and a sane slider range for every key the
   model allows. Keeping it here means the keyframe editor and the curve
   editor cannot disagree about what "scale" means.
--------------------------------------------------------------------------- */

export type AnimSpec = {
  key: AnimatableKey;
  label: string;
  group: "Transform" | "Opacity" | "Crop" | "Colour" | "Audio";
  min: number;
  max: number;
  /** Rounding target when a drag snaps vertically. */
  step: number;
  suffix?: string;
};

const COLOR_SPECS: Array<[keyof ColorAdjust, string, number, number]> = [
  ["exposure", "Exposure", -100, 100],
  ["contrast", "Contrast", -100, 100],
  ["highlights", "Highlights", -100, 100],
  ["shadows", "Shadows", -100, 100],
  ["whites", "Whites", -100, 100],
  ["blacks", "Blacks", -100, 100],
  ["saturation", "Saturation", -100, 100],
  ["vibrance", "Vibrance", -100, 100],
  ["warmth", "Warmth", -100, 100],
  ["tint", "Tint", -100, 100],
  ["hue", "Hue", -180, 180],
  ["sharpen", "Sharpen", 0, 100],
  ["denoise", "Denoise", 0, 100],
  ["blur", "Blur", 0, 100],
  ["vignette", "Vignette", -100, 100],
  ["grain", "Grain", 0, 100],
  ["fade", "Fade", 0, 100],
  ["grayscale", "Black & white", 0, 100],
  ["sepia", "Sepia", 0, 100],
];

export const ANIM_SPECS: readonly AnimSpec[] = [
  { key: "opacity", label: "Opacity", group: "Opacity", min: 0, max: 1, step: 0.01 },
  // "volume" is animatable in the model and `resolveClipAt` resolves it, but
  // `audio/mix.ts` and `audio/preview.ts` still read the static `clip.volume`,
  // so a volume curve would be visible in the graph and inaudible in the file.
  // Offering it would be a control that does nothing; re-add this line the day
  // the mixer schedules a gain envelope from `valueAt(clip, "volume", t)`.
  // { key: "volume", label: "Volume", group: "Audio", min: 0, max: 4, step: 0.05 },
  { key: "transform.scale", label: "Scale", group: "Transform", min: 0.1, max: 4, step: 0.01, suffix: "×" },
  { key: "transform.offsetX", label: "Pan X", group: "Transform", min: -1, max: 1, step: 0.005 },
  { key: "transform.offsetY", label: "Pan Y", group: "Transform", min: -1, max: 1, step: 0.005 },
  { key: "transform.straighten", label: "Rotate", group: "Transform", min: -45, max: 45, step: 0.5, suffix: "°" },
  { key: "crop.x", label: "Crop X", group: "Crop", min: 0, max: 1, step: 0.005 },
  { key: "crop.y", label: "Crop Y", group: "Crop", min: 0, max: 1, step: 0.005 },
  { key: "crop.w", label: "Crop W", group: "Crop", min: 0.01, max: 1, step: 0.005 },
  { key: "crop.h", label: "Crop H", group: "Crop", min: 0.01, max: 1, step: 0.005 },
  ...COLOR_SPECS.map(
    ([k, label, min, max]): AnimSpec => ({
      key: `color.${k}` as AnimatableKey,
      label,
      group: "Colour",
      min,
      max,
      step: 1,
    }),
  ),
];

const SPEC_BY_KEY = new Map<string, AnimSpec>(ANIM_SPECS.map((s) => [s.key, s]));

export function specFor(key: AnimatableKey): AnimSpec {
  return (
    SPEC_BY_KEY.get(key) ?? { key, label: String(key), group: "Transform", min: -1, max: 1, step: 0.01 }
  );
}

/** A short, human label — "Scale" rather than "transform.scale". */
export function labelFor(key: AnimatableKey): string {
  return specFor(key).label;
}

/** How a value of this key should read in a panel. */
export function formatValue(key: AnimatableKey, v: number): string {
  const spec = specFor(key);
  const digits = spec.step >= 1 ? 0 : spec.step >= 0.05 ? 2 : 3;
  return `${v.toFixed(digits)}${spec.suffix ?? ""}`;
}

/* ---------------------------------------------------------------------------
   Track evaluation and sampling
--------------------------------------------------------------------------- */

/**
 * Interpolate a bare track, with no clip to fall back on. Matches `valueAt`
 * in `timeline.keyframes.ts` exactly for a track that has at least one key.
 */
export function trackValueAt(track: KeyframeTrack, t: number, fallback = 0): number {
  const keys = track.keys;
  if (keys.length === 0) return fallback;
  if (keys.length === 1) return keys[0].value;
  if (t <= keys[0].t) return keys[0].value;
  const last = keys[keys.length - 1];
  if (t >= last.t) return last.value;
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (t < a.t || t > b.t) continue;
    const span = b.t - a.t;
    if (span <= 1e-9) return b.value;
    return a.value + (b.value - a.value) * easeAt((t - a.t) / span, a.ease);
  }
  return last.value;
}

/**
 * Sample a track into a Float32Array for drawing. `steps` is the number of
 * samples, so the returned array has exactly `steps` entries covering
 * [from, to] inclusive at both ends.
 */
export function sampleTrack(
  track: KeyframeTrack,
  from: number,
  to: number,
  steps: number,
): Float32Array {
  const n = Math.max(2, Math.floor(steps));
  const out = new Float32Array(n);
  const span = to - from;
  for (let i = 0; i < n; i++) {
    out[i] = trackValueAt(track, from + (span * i) / (n - 1));
  }
  return out;
}

/** The min and max of the keys on a track. Empty tracks give an empty range. */
export function bounds(track: KeyframeTrack): { min: number; max: number } {
  if (!track.keys.length) return { min: 0, max: 0 };
  let min = Infinity;
  let max = -Infinity;
  for (const k of track.keys) {
    if (k.value < min) min = k.value;
    if (k.value > max) max = k.value;
  }
  return { min, max };
}

/**
 * The vertical range a curve should be drawn against: wide enough to show the
 * keys with headroom, but anchored to what the property actually means, so an
 * opacity curve does not rescale itself every time a key moves.
 */
export function niceRange(min: number, max: number, key: AnimatableKey): { min: number; max: number } {
  const spec = specFor(key);
  // Bounded 0..1 properties always draw against their whole domain: that is
  // the only way "half opacity" looks like half way up.
  if (spec.min === 0 && spec.max === 1) return { min: 0, max: 1 };

  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi - lo < 1e-9) {
    // A flat or empty curve: show a slab around it rather than a zero-height
    // box, otherwise every key sits on the same pixel row.
    const centre = Number.isFinite(lo) ? lo : 0;
    const pad = Math.max((spec.max - spec.min) * 0.1, spec.step * 10);
    return {
      min: Math.max(spec.min, centre - pad),
      max: Math.min(spec.max, centre + pad),
    };
  }
  const pad = (hi - lo) * 0.2;
  return { min: Math.max(spec.min, lo - pad), max: Math.min(spec.max, hi + pad) };
}

/* ---------------------------------------------------------------------------
   Auto easing
--------------------------------------------------------------------------- */

/**
 * Re-ease the keys of one property so motion starts and stops gently instead
 * of hitting a wall.
 *
 * Remember the convention: the *left* key's easing governs the segment to its
 * right. So to make a two-key push-in decelerate we set the easing on key 0.
 *
 *  - two keys            → "ease" (slow in, slow out) — the common case
 *  - three or more       → "easeIn" out of the first key, "easeOut" into the
 *                          last, "linear" in between, so a long move keeps a
 *                          steady pace through its middle
 *  - a key where the direction reverses gets "ease" on the segment arriving
 *    at it, so the move decelerates into the turn rather than bouncing
 *
 * "hold" keys are left alone: the user asked for a cut, not a curve.
 * Returns a new key array; the input is not modified. An empty or single-key
 * track comes back unchanged.
 */
export function autoFit(clip: Clip, key: AnimatableKey): Keyframe[] {
  const track = clip.keyframes.find((t) => t.key === key);
  if (!track || track.keys.length < 2) return track ? track.keys.slice() : [];
  const keys = track.keys;
  const n = keys.length;
  if (n === 2) {
    return [
      { ...keys[0], ease: keys[0].ease === "hold" ? "hold" : "ease" },
      { ...keys[1] },
    ];
  }
  const out: Keyframe[] = keys.map((k) => ({ ...k }));
  for (let i = 0; i < n - 1; i++) {
    if (out[i].ease === "hold") continue;
    const dir = Math.sign(keys[i + 1].value - keys[i].value);
    const prevDir = i > 0 ? Math.sign(keys[i].value - keys[i - 1].value) : dir;
    const reverses = dir !== 0 && prevDir !== 0 && dir !== prevDir;
    if (i === 0) out[i].ease = "easeIn";
    else if (i === n - 2) out[i].ease = "easeOut";
    else out[i].ease = reverses ? "ease" : "linear";
  }
  return out;
}

/* ---------------------------------------------------------------------------
   Presets
--------------------------------------------------------------------------- */

export type AnimPreset = {
  id: string;
  name: string;
  hint: string;
  /** Returns the clip's full new keyframe list — existing untouched tracks included. */
  apply(clip: Clip, duration: number): KeyframeTrack[];
};

/**
 * How far the picture may be panned at a given scale before an edge shows.
 *
 * `transform.offsetX/Y` is a fraction of the *output* frame and the picture is
 * fitted to that frame before scaling, so at scale s the image overhangs by
 * (s-1)/2 on each side. Crop does not change this: cropping happens first and
 * the cropped rectangle is what gets fitted. Staying inside this bound is what
 * stops a Ken Burns move from sliding black bars into shot.
 */
export function maxPan(scale: number): number {
  return Math.max(0, (scale - 1) / 2);
}

/** Replace one track in a clip's list, dropping it when it has no keys. */
function withTrack(clip: Clip, key: AnimatableKey, keys: Keyframe[]): KeyframeTrack[] {
  const rest = clip.keyframes.filter((t) => t.key !== key);
  if (!keys.length) return rest;
  return [...rest, { key, keys: keys.slice().sort((a, b) => a.t - b.t) }];
}

/** Merge several tracks at once. */
function withTracks(clip: Clip, pairs: Array<[AnimatableKey, Keyframe[]]>): KeyframeTrack[] {
  let out = clip.keyframes;
  for (const [key, keys] of pairs) {
    out = withTrack({ ...clip, keyframes: out }, key, keys);
  }
  return out;
}

function kf(t: number, value: number, ease: Easing = "ease"): Keyframe {
  return { t, value, ease };
}

/**
 * A Ken Burns move, built so it cannot reveal an edge: the pan at each end is
 * clamped to `maxPan` of the scale *at that end*, which is the tighter of the
 * two for a push-in and for a pull-out alike.
 */
function kenBurns(
  clip: Clip,
  duration: number,
  from: number,
  to: number,
  dirX: number,
  dirY: number,
): KeyframeTrack[] {
  const d = Math.max(0.1, duration);
  const safe = Math.min(maxPan(from), maxPan(to));
  const px = dirX * safe;
  const py = dirY * safe;
  return withTracks(clip, [
    ["transform.scale", [kf(0, from, "ease"), kf(d, to)]],
    ["transform.offsetX", [kf(0, -px, "ease"), kf(d, px)]],
    ["transform.offsetY", [kf(0, -py, "ease"), kf(d, py)]],
  ]);
}

export const presets: readonly AnimPreset[] = [
  {
    id: "push",
    name: "Push in",
    hint: "Slow zoom towards the centre",
    apply: (clip, d) => kenBurns(clip, d, 1.0, 1.18, 0, 0),
  },
  {
    id: "pull",
    name: "Pull out",
    hint: "Starts tight, settles wide",
    apply: (clip, d) => kenBurns(clip, d, 1.18, 1.0, 0, 0),
  },
  {
    id: "panRight",
    name: "Pan across",
    hint: "Drifts left to right at a slight zoom",
    apply: (clip, d) => kenBurns(clip, d, 1.16, 1.16, 1, 0),
  },
  {
    id: "driftUp",
    name: "Drift up",
    hint: "Rises slowly while zoomed in",
    apply: (clip, d) => kenBurns(clip, d, 1.16, 1.16, 0, -1),
  },
  {
    id: "fadeIn",
    name: "Fade in",
    hint: "Comes up from black over half a second",
    apply: (clip, d) =>
      withTrack(clip, "opacity", [kf(0, 0, "easeOut"), kf(Math.min(0.5, d * 0.3), clip.opacity || 1)]),
  },
  {
    id: "fadeOut",
    name: "Fade out",
    hint: "Falls away at the tail",
    apply: (clip, d) => {
      const len = Math.max(0.1, d);
      return withTrack(clip, "opacity", [
        kf(Math.max(0, len - Math.min(0.5, len * 0.3)), clip.opacity || 1, "easeIn"),
        kf(len, 0),
      ]);
    },
  },
  {
    id: "punch",
    name: "Zoom punch",
    hint: "A sharp hit on the beat at the playhead",
    apply: (clip, d) => {
      const at = Math.min(Math.max(0, d * 0.5), Math.max(0, d - 0.3));
      return withTrack(clip, "transform.scale", [
        kf(at, 1, "easeOut"),
        kf(at + 0.09, 1.14, "easeIn"),
        kf(at + 0.32, 1, "linear"),
      ]);
    },
  },
  {
    id: "shake",
    name: "Shake",
    hint: "Handheld jitter for a quarter second",
    apply: (clip, d) => {
      // A fixed, deterministic wobble: random would mean the preview and a
      // re-render of the same project disagreed.
      const at = Math.min(Math.max(0, d * 0.5), Math.max(0, d - 0.4));
      const amp = maxPan(1.1);
      const steps = 7;
      const xs: Keyframe[] = [];
      const ys: Keyframe[] = [];
      for (let i = 0; i <= steps; i++) {
        const t = at + (i * 0.35) / steps;
        const decay = 1 - i / steps;
        xs.push(kf(t, i === 0 || i === steps ? 0 : amp * decay * (i % 2 ? 1 : -1), "linear"));
        ys.push(kf(t, i === 0 || i === steps ? 0 : amp * decay * 0.6 * (i % 3 ? -1 : 1), "linear"));
      }
      return withTracks(clip, [
        ["transform.scale", [kf(at, 1.1, "hold"), kf(at + 0.35, 1.1, "linear")]],
        ["transform.offsetX", xs],
        ["transform.offsetY", ys],
      ]);
    },
  },
  {
    id: "reveal",
    name: "Slow reveal",
    hint: "Opens from a tight crop and brightens",
    apply: (clip, d) => {
      const len = Math.max(0.3, Math.min(d, 1.6));
      const base = clip.crop ?? FULL_CROP;
      const cx = base.x + base.w / 2;
      const cy = base.y + base.h / 2;
      const w0 = base.w * 0.55;
      const h0 = base.h * 0.55;
      return withTracks(clip, [
        ["crop.w", [kf(0, w0, "easeOut"), kf(len, base.w)]],
        ["crop.h", [kf(0, h0, "easeOut"), kf(len, base.h)]],
        ["crop.x", [kf(0, Math.max(0, cx - w0 / 2), "easeOut"), kf(len, base.x)]],
        ["crop.y", [kf(0, Math.max(0, cy - h0 / 2), "easeOut"), kf(len, base.y)]],
        ["opacity", [kf(0, 0, "easeOut"), kf(Math.min(0.45, len), clip.opacity || 1)]],
      ]);
    },
  },
];

/* ---------------------------------------------------------------------------
   Speed ramps

   *** MODEL EXTENSION — see the report. `SpeedRamp` is not in types.ts. ***

   A ramp is a list of points in *clip-local output seconds* — time as the
   viewer experiences it — each carrying the playback speed at that instant.
   Speed is a multiplier on the clip's own `speed` field: 1 means "as `speed`
   says", 0.25 is quarter-speed slow motion.

   Why an integral. Media time is not `tLocal * speed` once speed varies: the
   source position at output time T is however much source has been consumed
   up to T, which is the *area under the speed curve*:

       mediaTime(T) = inPoint + clip.speed · ∫₀ᵀ ramp(u) du

   Doing it any other way — sampling the speed at T and multiplying — makes
   the picture run at the right rate but land at the wrong frame, and the
   error accumulates, so sound recorded alongside drifts away from it. Every
   segment is integrated in closed form via `easeIntegral`, so the result is
   exact rather than a Riemann sum whose error depends on the frame rate.
--------------------------------------------------------------------------- */

export type SpeedRamp = { points: { t: number; speed: number; ease: Easing }[] };

/** Clip carrying the (not-yet-official) ramp field. */
export type RampedClip = Clip & { ramp?: SpeedRamp };

/**
 * A freeze is a near-zero speed, not zero: a true zero makes output time
 * advance with no source consumed, so the clip would never end and the
 * duration solve would not terminate.
 */
export const MIN_RAMP_SPEED = 0.02;
export const MAX_RAMP_SPEED = 8;

function clampSpeed(v: number): number {
  if (!Number.isFinite(v)) return 1;
  return Math.max(MIN_RAMP_SPEED, Math.min(MAX_RAMP_SPEED, v));
}

/** Read a ramp off a clip, structurally. Returns null when there is none. */
export function rampOf(clip: Clip): SpeedRamp | null {
  const r = (clip as RampedClip).ramp;
  if (!r || !Array.isArray(r.points) || r.points.length === 0) return null;
  return r;
}

/** Build a sorted, clamped ramp. Passing fewer than two points gives null. */
export function speedRamp(
  clip: Clip,
  points: Array<{ t: number; speed: number; ease?: Easing }>,
): SpeedRamp | null {
  const len = Math.max(0.01, clipDuration(clip));
  const pts = points
    .map((p) => ({
      t: Math.max(0, Math.min(len, Number.isFinite(p.t) ? p.t : 0)),
      speed: clampSpeed(p.speed),
      ease: p.ease ?? "ease",
    }))
    .sort((a, b) => a.t - b.t);
  // Collapse points that land on the same instant: two speeds at one time is
  // not a ramp, it is a cut, and the integral would divide by zero.
  const out: SpeedRamp["points"] = [];
  for (const p of pts) {
    if (out.length && p.t - out[out.length - 1].t < 1e-4) out[out.length - 1] = p;
    else out.push(p);
  }
  return out.length >= 2 ? { points: out } : null;
}

/** The instantaneous speed multiplier at output time `t`. Held at both ends. */
export function rampSpeedAt(ramp: SpeedRamp, t: number): number {
  const p = ramp.points;
  if (!p.length) return 1;
  if (t <= p[0].t) return p[0].speed;
  const last = p[p.length - 1];
  if (t >= last.t) return last.speed;
  for (let i = 0; i < p.length - 1; i++) {
    const a = p[i];
    const b = p[i + 1];
    if (t < a.t || t > b.t) continue;
    const span = b.t - a.t;
    if (span <= 1e-9) return b.speed;
    return a.speed + (b.speed - a.speed) * easeAt((t - a.t) / span, a.ease);
  }
  return last.speed;
}

/**
 * ∫₀ᵀ ramp(u) du — source seconds consumed by output time T, before the clip's
 * own `speed` multiplier.
 *
 * Piecewise exact. On a segment [t0,t1] with speeds s0→s1 and easing e the
 * speed is s0 + (s1-s0)·e(x) with x = (u-t0)/span, so
 *
 *     ∫ over the whole segment = span · (s0 + (s1-s0) · E(1))
 *     ∫ up to a fraction x     = span · (s0·x + (s1-s0) · E(x))
 *
 * where E is `easeIntegral`. Before the first point and after the last the
 * speed is constant, so those stretches are a plain rectangle.
 */
export function rampArea(ramp: SpeedRamp, T: number): number {
  const p = ramp.points;
  if (!p.length || T <= 0) return 0;
  let area = 0;
  // Head: constant at the first point's speed from 0 to p[0].t.
  const head = Math.min(T, p[0].t);
  if (head > 0) area += head * p[0].speed;
  if (T <= p[0].t) return area;

  for (let i = 0; i < p.length - 1; i++) {
    const a = p[i];
    const b = p[i + 1];
    if (T <= a.t) break;
    const span = b.t - a.t;
    if (span <= 1e-9) continue;
    const x = Math.min(1, (T - a.t) / span);
    area += span * (a.speed * x + (b.speed - a.speed) * easeIntegral(x, a.ease));
    if (T <= b.t) return area;
  }
  // Tail: constant at the last point's speed.
  const last = p[p.length - 1];
  if (T > last.t) area += (T - last.t) * last.speed;
  return area;
}

/**
 * Clip-local output time → media time inside the asset, honouring the ramp.
 *
 * This is the function the frame fetcher would call in place of
 * `clipMediaTime` once the ramp lands in the model. Without a ramp it is
 * exactly `clipMediaTime` rebased to clip-local time, so swapping it in is
 * safe for every existing clip.
 */
export function rampedMediaTime(clip: Clip, tLocal: number): number {
  const ramp = rampOf(clip);
  const base = Math.max(0.01, clip.speed);
  const consumed = ramp ? base * rampArea(ramp, Math.max(0, tLocal)) : base * Math.max(0, tLocal);
  const span = Math.max(0, clip.outPoint - clip.inPoint);
  const used = Math.min(span, consumed);
  return clip.reversed ? clip.outPoint - used : clip.inPoint + used;
}

/**
 * How long the clip runs on the timeline once the ramp is applied: the output
 * time T at which the integral has consumed the whole in/out span.
 *
 * Solved rather than evaluated. `rampArea` is strictly increasing (speeds are
 * clamped to at least MIN_RAMP_SPEED) so a bisection converges; 48 halvings
 * over a bracket that doubles until it overshoots puts the answer well inside
 * a single frame at any sane frame rate.
 */
export function rampedDuration(clip: Clip): number {
  const ramp = rampOf(clip);
  const plain = clipDuration(clip);
  if (!ramp) return plain;
  const base = Math.max(0.01, clip.speed);
  const need = Math.max(0, clip.outPoint - clip.inPoint) / base;
  if (need <= 0) return 0;

  let hi = Math.max(plain, 1);
  let guard = 0;
  while (rampArea(ramp, hi) < need && guard++ < 40) hi *= 2;
  let lo = 0;
  for (let i = 0; i < 48; i++) {
    const mid = (lo + hi) / 2;
    if (rampArea(ramp, mid) < need) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export type RampPreset = {
  id: string;
  name: string;
  hint: string;
  build(clip: Clip, at: number): SpeedRamp | null;
};

export const rampPresets: readonly RampPreset[] = [
  {
    id: "rampIn",
    name: "Ramp in",
    hint: "Starts slow, settles at full speed",
    build: (clip) =>
      speedRamp(clip, [
        { t: 0, speed: 0.3, ease: "easeOut" },
        { t: Math.min(1.2, clipDuration(clip) * 0.4), speed: 1 },
      ]),
  },
  {
    id: "rampOut",
    name: "Ramp out",
    hint: "Glides into slow motion at the tail",
    build: (clip) => {
      const d = clipDuration(clip);
      return speedRamp(clip, [
        { t: Math.max(0, d - Math.min(1.2, d * 0.4)), speed: 1, ease: "easeIn" },
        { t: d, speed: 0.3 },
      ]);
    },
  },
  {
    id: "freezeGo",
    name: "Freeze & go",
    hint: "Holds at the playhead, then snaps back",
    build: (clip, at) => {
      const d = clipDuration(clip);
      const t = Math.max(0.05, Math.min(d - 0.05, at));
      return speedRamp(clip, [
        { t: Math.max(0, t - 0.15), speed: 1, ease: "easeIn" },
        { t, speed: MIN_RAMP_SPEED, ease: "hold" },
        { t: Math.min(d, t + 0.8), speed: MIN_RAMP_SPEED, ease: "easeOut" },
        { t: Math.min(d, t + 1.1), speed: 1 },
      ]);
    },
  },
  {
    id: "whip",
    name: "Whip",
    hint: "Races through the middle, normal at both ends",
    build: (clip) => {
      const d = clipDuration(clip);
      return speedRamp(clip, [
        { t: 0, speed: 1, ease: "easeIn" },
        { t: d * 0.4, speed: 3, ease: "linear" },
        { t: d * 0.6, speed: 3, ease: "easeOut" },
        { t: d, speed: 1 },
      ]);
    },
  },
];

/**
 * A held still at `at`: a short plateau of (almost) no playback, bracketed by
 * normal speed, so the picture stops dead for `hold` seconds and resumes on
 * the very next source frame.
 */
export function freezeAt(clip: Clip, at: number, hold = 1): SpeedRamp | null {
  const d = clipDuration(clip);
  const t = Math.max(0.02, Math.min(Math.max(0.04, d - 0.02), at));
  const existing = rampOf(clip);
  const points = existing ? existing.points.filter((p) => p.t < t - 0.02 || p.t > t + hold + 0.02) : [];
  return speedRamp(clip, [
    ...points,
    { t: Math.max(0, t - 0.01), speed: 1, ease: "hold" },
    { t, speed: MIN_RAMP_SPEED, ease: "hold" },
    { t: t + hold, speed: MIN_RAMP_SPEED, ease: "hold" },
    { t: t + hold + 0.01, speed: 1, ease: "linear" },
  ]);
}

/** Samples the speed curve for drawing, in output-time units. */
export function sampleRamp(ramp: SpeedRamp, from: number, to: number, steps: number): Float32Array {
  const n = Math.max(2, Math.floor(steps));
  const out = new Float32Array(n);
  const span = to - from;
  for (let i = 0; i < n; i++) out[i] = rampSpeedAt(ramp, from + (span * i) / (n - 1));
  return out;
}

/* ---------------------------------------------------------------------------
   Writing a value back to the clip's *static* fields

   Turning animation off for a property has to leave the picture where it was,
   which means writing the resolved value into the plain field the key was
   overriding. This builds that patch for any animatable key.
--------------------------------------------------------------------------- */

export function staticPatch(clip: Clip, key: AnimatableKey, value: number): Partial<Clip> {
  const spec = specFor(key);
  const v = Math.max(spec.min, Math.min(spec.max, value));
  if (key === "opacity") return { opacity: v };
  if (key === "volume") return { volume: v };
  if (key.indexOf("transform.") === 0) {
    const k = key.slice(10) as "scale" | "offsetX" | "offsetY" | "straighten";
    return { transform: { ...clip.transform, [k]: v } };
  }
  if (key.indexOf("color.") === 0) {
    const k = key.slice(6) as keyof ColorAdjust;
    return { color: { ...clip.color, [k]: v } };
  }
  if (key.indexOf("crop.") === 0) {
    const k = key.slice(5) as "x" | "y" | "w" | "h";
    return { crop: { ...(clip.crop ?? FULL_CROP), [k]: v } };
  }
  return {};
}
