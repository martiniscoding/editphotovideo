/**
 * Keyframe interpolation.
 *
 * `valueAt` runs once per animated property per rendered frame, so it is a
 * flat scan over a short sorted array rather than anything clever: a clip
 * rarely has more than a handful of keys, and a binary search would cost more
 * in cache misses than it saves. The one non-obvious decision is that the
 * *left* key's easing governs the segment to its right, which is what every
 * timeline UI draws and what users expect when they set a key to "hold".
 *
 * Split out of `timeline.ts` only to keep that file readable; it is re-exported
 * from there and callers should import it from `timeline.ts`.
 */
import {
  FULL_CROP,
  NEUTRAL_COLOR,
  NEUTRAL_TRANSFORM,
  type AnimatableKey,
  type Clip,
  type ColorAdjust,
  type Crop,
  type Easing,
  type Keyframe,
  type KeyframeTrack,
  type Transform,
} from "./types";

/** Everything the renderer needs for one clip at one instant. */
export type ResolvedClip = {
  crop: Crop | null;
  transform: Transform;
  color: ColorAdjust;
  opacity: number;
  volume: number;
};

const COLOR_KEYS = Object.keys(NEUTRAL_COLOR) as (keyof ColorAdjust)[];

function ease(u: number, kind: Easing): number {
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

/** The clip's un-animated value for a key, used as the base and as the fallback. */
export function staticValue(clip: Clip, key: AnimatableKey): number {
  if (key === "opacity") return clip.opacity;
  if (key === "volume") return clip.volume;
  if (key.indexOf("transform.") === 0) {
    const k = key.slice(10) as "scale" | "offsetX" | "offsetY" | "straighten";
    return clip.transform[k];
  }
  if (key.indexOf("crop.") === 0) {
    const k = key.slice(5) as "x" | "y" | "w" | "h";
    return (clip.crop ?? FULL_CROP)[k];
  }
  if (key.indexOf("color.") === 0) {
    const k = key.slice(6) as keyof ColorAdjust;
    const v = clip.color[k];
    return typeof v === "number" ? v : 0;
  }
  return 0;
}

export function trackFor(clip: Clip, key: AnimatableKey): KeyframeTrack | null {
  for (const t of clip.keyframes) if (t.key === key) return t;
  return null;
}

/** True when anything on this clip is animated. */
export function isAnimated(clip: Clip): boolean {
  for (const t of clip.keyframes) if (t.keys.length > 0) return true;
  return false;
}

/**
 * The interpolator the renderer calls for every frame. `tLocal` is seconds
 * from the start of the clip. Before the first key and after the last the
 * nearest key is held.
 */
export function valueAt(clip: Clip, key: AnimatableKey, tLocal: number): number {
  const track = trackFor(clip, key);
  const keys = track ? track.keys : null;
  if (!keys || keys.length === 0) return staticValue(clip, key);
  if (keys.length === 1) return keys[0].value;

  const first = keys[0];
  if (tLocal <= first.t) return first.value;
  const last = keys[keys.length - 1];
  if (tLocal >= last.t) return last.value;

  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (tLocal < a.t || tLocal > b.t) continue;
    const span = b.t - a.t;
    if (span <= 1e-9) return b.value;
    return a.value + (b.value - a.value) * ease((tLocal - a.t) / span, a.ease);
  }
  return last.value;
}

/** Sorted insert / replace of one key. Returns a new track list. */
export function withKey(
  tracks: KeyframeTrack[],
  key: AnimatableKey,
  t: number,
  value: number,
  easing: Easing,
): KeyframeTrack[] {
  const at = Math.max(0, t);
  const kf: Keyframe = { t: at, value, ease: easing };
  let found = false;
  const next = tracks.map((tr) => {
    if (tr.key !== key) return tr;
    found = true;
    const keys = tr.keys.filter((k) => Math.abs(k.t - at) > 1e-4);
    keys.push(kf);
    keys.sort((a, b) => a.t - b.t);
    return { key, keys };
  });
  if (!found) next.push({ key, keys: [kf] });
  return next;
}

/** Drops the key nearest `t` on `key`, within a small tolerance. */
export function withoutKey(
  tracks: KeyframeTrack[],
  key: AnimatableKey,
  t: number,
  tolerance = 1e-3,
): KeyframeTrack[] {
  const out: KeyframeTrack[] = [];
  for (const tr of tracks) {
    if (tr.key !== key) {
      out.push(tr);
      continue;
    }
    const keys = tr.keys.filter((k) => Math.abs(k.t - t) > tolerance);
    if (keys.length) out.push({ key: tr.key, keys });
  }
  return out;
}

/** Shifts every key by `delta` seconds and drops those that fall outside [0, len]. */
export function shiftKeys(
  tracks: KeyframeTrack[],
  delta: number,
  len: number,
): KeyframeTrack[] {
  const out: KeyframeTrack[] = [];
  for (const tr of tracks) {
    const keys: Keyframe[] = [];
    for (const k of tr.keys) {
      const t = k.t + delta;
      if (t < -1e-6 || t > len + 1e-6) continue;
      keys.push({ t: Math.max(0, Math.min(len, t)), value: k.value, ease: k.ease });
    }
    if (keys.length) out.push({ key: tr.key, keys });
  }
  return out;
}

/** Keeps only the keys inside [from, to], rebased so `from` becomes 0. */
export function sliceKeys(
  tracks: KeyframeTrack[],
  from: number,
  to: number,
): KeyframeTrack[] {
  const out: KeyframeTrack[] = [];
  for (const tr of tracks) {
    const keys: Keyframe[] = [];
    for (const k of tr.keys) {
      if (k.t < from - 1e-6 || k.t > to + 1e-6) continue;
      keys.push({ t: Math.max(0, k.t - from), value: k.value, ease: k.ease });
    }
    if (keys.length) out.push({ key: tr.key, keys });
  }
  return out;
}

/**
 * Applies every keyframe track over the clip's static values, so the renderer
 * has exactly one call to make per clip per frame.
 */
export function resolveClipAt(clip: Clip, tLocal: number): ResolvedClip {
  if (!isAnimated(clip)) {
    return {
      crop: clip.crop,
      transform: clip.transform,
      color: clip.color,
      opacity: clip.opacity,
      volume: clip.volume,
    };
  }

  const transform: Transform = { ...NEUTRAL_TRANSFORM, ...clip.transform };
  const color: ColorAdjust = { ...NEUTRAL_COLOR, ...clip.color };
  let crop: Crop | null = clip.crop ? { ...clip.crop } : null;
  let opacity = clip.opacity;
  let volume = clip.volume;

  for (const tr of clip.keyframes) {
    if (!tr.keys.length) continue;
    const v = valueAt(clip, tr.key, tLocal);
    if (tr.key === "opacity") opacity = v;
    else if (tr.key === "volume") volume = v;
    else if (tr.key.indexOf("transform.") === 0) {
      const k = tr.key.slice(10) as "scale" | "offsetX" | "offsetY" | "straighten";
      transform[k] = v;
    } else if (tr.key.indexOf("color.") === 0) {
      const k = tr.key.slice(6) as keyof ColorAdjust;
      if (COLOR_KEYS.indexOf(k) >= 0) color[k] = v;
    } else if (tr.key.indexOf("crop.") === 0) {
      const k = tr.key.slice(5) as "x" | "y" | "w" | "h";
      if (!crop) crop = { ...FULL_CROP };
      crop[k] = v;
    }
  }

  if (crop) {
    crop.w = Math.max(0.001, Math.min(1, crop.w));
    crop.h = Math.max(0.001, Math.min(1, crop.h));
    crop.x = Math.max(0, Math.min(1 - crop.w, crop.x));
    crop.y = Math.max(0, Math.min(1 - crop.h, crop.y));
  }

  return {
    crop,
    transform,
    color,
    opacity: Math.max(0, Math.min(1, opacity)),
    volume: Math.max(0, Math.min(4, volume)),
  };
}
