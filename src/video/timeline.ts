/**
 * Pure, immutable timeline edits.
 *
 * Every function here takes a `Project` and returns a new one. Nothing is
 * mutated, nothing touches React or the DOM, and every return value is run
 * through `normalize()` (see `timeline.core.ts`) before it leaves.
 *
 * The one non-obvious decision is that placement operations — move, add,
 * duplicate — *overwrite* whatever they land on, the way a real NLE does,
 * rather than silently pushing clips around behind the user's back. Only the
 * operations that take an explicit `ripple` flag shift the neighbours.
 *
 * This file is the single import surface for the document model: the track,
 * query, overlay, caption and keyframe operations live in sibling files and
 * are re-exported from here.
 */
import {
  clipConsumed,
  clipDuration,
  clipEnd,
  clipRampAfterSplit,
  uid,
  type Caption,
  type Clip,
  type Overlay,
  type Project,
  type Transition,
  type TransitionKind,
} from "./types";
import { sliceKeys } from "./timeline.keyframes";
import {
  EPS,
  MIN_CLIP,
  clamp,
  clipById,
  mediaLimit,
  effectiveStart,
  normalize,
  overwrite,
  replaceClips,
  setInAt,
  setOutAt,
  shiftAfter,
  trackById,
  trackClips,
  withClips,
} from "./timeline.core";

export {
  MIN_CLIP,
  clipById,
  effectiveStart,
  mediaLimit,
  normalize,
  trackById,
  trackClips,
} from "./timeline.core";

export {
  isAnimated,
  resolveClipAt,
  staticValue,
  trackFor,
  valueAt,
  type ResolvedClip,
} from "./timeline.keyframes";

export * from "./timeline.annotations";

/* ---------------------------------------------------------------------------
   Clip operations
--------------------------------------------------------------------------- */

export function addClip(p: Project, clip: Clip): Project {
  const track = trackById(p, clip.trackId) ?? p.tracks[0];
  if (!track) return p;
  const subject = clip.trackId === track.id ? clip : { ...clip, trackId: track.id };
  if (track.locked) return p;
  return replaceClips(p, track.id, overwrite(p, trackClips(p, track.id), subject));
}

/** Appends a clip to the end of its track, ignoring where `clip.start` says. */
export function appendClip(p: Project, clip: Clip): Project {
  const list = trackClips(p, clip.trackId);
  const end = list.length ? clipEnd(list[list.length - 1]) : 0;
  return addClip(p, { ...clip, start: end, transition: null });
}

export function removeClip(p: Project, id: string, ripple = false): Project {
  const c = clipById(p, id);
  if (!c) return p;
  const track = trackById(p, c.trackId);
  if (track?.locked || c.locked) return p;
  let list = trackClips(p, c.trackId).filter((o) => o.id !== id);
  if (ripple) list = shiftAfter(list, clipEnd(c) - EPS, -clipDuration(c));
  return replaceClips(p, c.trackId, list);
}

export function removeClips(p: Project, ids: string[], ripple = false): Project {
  let next = p;
  for (const id of ids) next = removeClip(next, id, ripple);
  return next;
}

export function moveClip(p: Project, id: string, trackId: string, start: number): Project {
  const c = clipById(p, id);
  if (!c || c.locked) return p;
  const target = trackById(p, trackId);
  if (!target || target.locked) return p;
  const from = trackById(p, c.trackId);
  if (from?.locked) return p;

  const moved: Clip = { ...c, trackId, start: Math.max(0, start), transition: null };
  if (trackId === c.trackId) {
    return replaceClips(p, trackId, overwrite(p, trackClips(p, trackId), moved));
  }
  const rest = p.clips.filter((o) => o.id !== id && o.trackId !== trackId);
  const placed = overwrite(p, trackClips(p, trackId), moved);
  return withClips(p, rest.concat(placed));
}

export function duplicateClip(p: Project, id: string): Project {
  const c = clipById(p, id);
  if (!c) return p;
  const copy: Clip = { ...c, id: uid("c"), start: clipEnd(c), transition: null };
  return addClip(p, copy);
}

/** Changes anything on one clip, then re-validates. */
export function updateClip(p: Project, id: string, patch: Partial<Clip>): Project {
  let hit = false;
  const clips = p.clips.map((c) => {
    if (c.id !== id) return c;
    hit = true;
    return { ...c, ...patch, id: c.id };
  });
  return hit ? withClips(p, clips) : p;
}

export function updateClips(p: Project, ids: string[], patch: Partial<Clip>): Project {
  const set = new Set(ids);
  return withClips(
    p,
    p.clips.map((c) => (set.has(c.id) ? { ...c, ...patch, id: c.id } : c)),
  );
}

/* ---------------------------------------------------------------------------
   Razor
--------------------------------------------------------------------------- */

/**
 * Splits one clip at timeline time `t` into two that share its look. The media
 * offset goes through `speed`, and `reversed` flips which half keeps the head
 * of the source — getting that wrong is the classic razor bug.
 */
export function splitAt(p: Project, clipId: string, t: number): Project {
  const c = clipById(p, clipId);
  if (!c || c.locked) return p;
  const track = trackById(p, c.trackId);
  if (track?.locked) return p;

  const local = t - c.start;
  const len = clipDuration(c);
  if (local < MIN_CLIP || local > len - MIN_CLIP) return p;

  const media = clipConsumed(c, local);
  const cut = c.reversed ? c.outPoint - media : c.inPoint + media;
  // The right half starts where the left one stopped, so its speed curve has
  // to be rebased onto the cut. Without this it replays the head of the ramp
  // and comes out the wrong length — and `insertGap` and `rippleDelete` both
  // razor every clip they touch, so that would be an everyday edit.
  const tailRamp = clipRampAfterSplit(c, local);

  const left: Clip = c.reversed
    ? { ...c, inPoint: cut, keyframes: sliceKeys(c.keyframes, 0, local), fadeOut: 0 }
    : { ...c, outPoint: cut, keyframes: sliceKeys(c.keyframes, 0, local), fadeOut: 0 };
  const right: Clip = c.reversed
    ? {
        ...c,
        id: uid("c"),
        start: t,
        outPoint: cut,
        ramp: tailRamp,
        transition: null,
        fadeIn: 0,
        keyframes: sliceKeys(c.keyframes, local, len),
      }
    : {
        ...c,
        id: uid("c"),
        start: t,
        inPoint: cut,
        ramp: tailRamp,
        transition: null,
        fadeIn: 0,
        keyframes: sliceKeys(c.keyframes, local, len),
      };

  const list = trackClips(p, c.trackId).filter((o) => o.id !== c.id);
  list.push(left, right);
  return replaceClips(p, c.trackId, list);
}

/** Razor across every unlocked track. */
export function splitAllAt(p: Project, t: number): Project {
  let next = p;
  for (const track of p.tracks) {
    if (track.locked) continue;
    for (const c of trackClips(p, track.id)) {
      if (c.locked) continue;
      if (t > c.start + MIN_CLIP && t < clipEnd(c) - MIN_CLIP) next = splitAt(next, c.id, t);
    }
  }
  return next;
}

/* ---------------------------------------------------------------------------
   Trimming
--------------------------------------------------------------------------- */

/**
 * Drags one edge of a clip to timeline time `t`. Clamped to the media the
 * asset actually has (through `speed`) and, when `ripple` is off, to the
 * neighbours. With `ripple` on, everything after the clip on its track moves
 * by the same amount so no gap opens or closes by accident.
 */
export function trimClip(
  p: Project,
  id: string,
  edge: "in" | "out",
  t: number,
  ripple = false,
): Project {
  const c = clipById(p, id);
  if (!c || c.locked) return p;
  const track = trackById(p, c.trackId);
  if (track?.locked) return p;

  const list = trackClips(p, c.trackId);
  const i = list.findIndex((o) => o.id === id);
  const prev = i > 0 ? list[i - 1] : null;
  const next = i >= 0 && i < list.length - 1 ? list[i + 1] : null;

  if (edge === "in") {
    const floor = ripple || !prev ? 0 : clipEnd(prev);
    const want = Math.max(floor, t);
    const trimmed = setInAt(p, c, want);
    if (!trimmed) return p;
    const delta = trimmed.start - c.start;
    if (Math.abs(delta) < EPS) return p;
    let out = list.map((o) => (o.id === id ? trimmed : o));
    if (ripple) {
      // The clip keeps its place; the gap it would leave is taken out of the track.
      out = out.map((o) => (o.id === id ? { ...trimmed, start: c.start } : o));
      out = shiftAfter(out, clipEnd(c) - EPS, -delta, id);
    }
    return replaceClips(p, c.trackId, out);
  }

  const ceiling = ripple ? Number.POSITIVE_INFINITY : next ? effectiveStart(next) : Number.POSITIVE_INFINITY;
  const want = Math.min(ceiling, t);
  const trimmed = setOutAt(p, c, want);
  if (!trimmed) return p;
  const delta = clipEnd(trimmed) - clipEnd(c);
  if (Math.abs(delta) < EPS) return p;
  let out = list.map((o) => (o.id === id ? trimmed : o));
  if (ripple) out = shiftAfter(out, clipEnd(c) - EPS, delta, id);
  return replaceClips(p, c.trackId, out);
}

/**
 * Moves the cut between two adjacent clips without changing the total length:
 * one grows by exactly what the other loses.
 */
export function rollEdit(p: Project, leftId: string, rightId: string, t: number): Project {
  const left = clipById(p, leftId);
  const right = clipById(p, rightId);
  if (!left || !right || left.trackId !== right.trackId) return p;
  if (left.locked || right.locked) return p;
  const track = trackById(p, left.trackId);
  if (track?.locked) return p;

  const lo = left.start + MIN_CLIP;
  const hi = clipEnd(right) - MIN_CLIP;
  if (hi <= lo) return p;
  const want = clamp(t, lo, hi);

  const nl = setOutAt(p, left, want);
  const nr = setInAt(p, right, want);
  if (!nl || !nr) return p;
  // Both edges must land on the same time or the cut would tear.
  if (Math.abs(clipEnd(nl) - nr.start) > 1e-4) return p;

  const list = trackClips(p, left.trackId).map((o) =>
    o.id === leftId ? nl : o.id === rightId ? nr : o,
  );
  return replaceClips(p, left.trackId, list);
}

/** Changes which part of the source plays, keeping the clip's place and length. */
export function slipClip(p: Project, id: string, delta: number): Project {
  const c = clipById(p, id);
  if (!c || c.locked) return p;
  const limit = mediaLimit(p, c);
  const media = delta * c.speed;
  let shift = media;
  if (Number.isFinite(limit)) shift = Math.min(shift, limit - c.outPoint);
  shift = Math.max(shift, -c.inPoint);
  if (Math.abs(shift) < EPS) return p;
  return withClips(
    p,
    p.clips.map((o) =>
      o.id === id ? { ...o, inPoint: o.inPoint + shift, outPoint: o.outPoint + shift } : o,
    ),
  );
}

/**
 * Moves the clip along the track, taking the length out of one neighbour and
 * giving it to the other, so the clips around it stay joined.
 */
export function slideClip(p: Project, id: string, delta: number): Project {
  const c = clipById(p, id);
  if (!c || c.locked) return p;
  const track = trackById(p, c.trackId);
  if (track?.locked) return p;
  const list = trackClips(p, c.trackId);
  const i = list.findIndex((o) => o.id === id);
  if (i < 0) return p;
  const prev = i > 0 ? list[i - 1] : null;
  const next = i < list.length - 1 ? list[i + 1] : null;

  let d = delta;
  if (prev) d = Math.max(d, prev.start + MIN_CLIP - c.start);
  else d = Math.max(d, -c.start);
  if (next) d = Math.min(d, clipEnd(next) - MIN_CLIP - clipEnd(c));
  if (Math.abs(d) < EPS) return p;

  const moved: Clip = { ...c, start: c.start + d };
  const out: Clip[] = [];
  for (const o of list) {
    if (o.id === id) {
      out.push(moved);
      continue;
    }
    if (prev && o.id === prev.id && Math.abs(clipEnd(prev) - c.start) < 0.01) {
      const t = setOutAt(p, o, moved.start);
      if (t) out.push(t);
      continue;
    }
    if (next && o.id === next.id && Math.abs(next.start - clipEnd(c)) < 0.01) {
      const t = setInAt(p, o, clipEnd(moved));
      if (t) out.push(t);
      continue;
    }
    out.push(o);
  }
  return replaceClips(p, c.trackId, out);
}

/** Lifts [from, to) out of every unlocked track and closes the gap. */
export function rippleDelete(p: Project, from: number, to: number): Project {
  const a = Math.max(0, Math.min(from, to));
  const b = Math.max(from, to);
  const span = b - a;
  if (span <= EPS) return p;

  let next = splitAllAt(p, a);
  next = splitAllAt(next, b);

  const keep: Clip[] = [];
  for (const c of next.clips) {
    const track = trackById(next, c.trackId);
    if (track?.locked || c.locked) {
      keep.push(c);
      continue;
    }
    const s = c.start;
    const e = clipEnd(c);
    if (s >= a - EPS && e <= b + EPS) continue; // inside the lifted range
    keep.push(s >= b - EPS ? { ...c, start: s - span } : c);
  }

  const overlays = next.overlays.map((o) => shiftRange(o, a, b, span));
  const captions = next.captions.map((c) => shiftRange(c, a, b, span));
  return normalize({
    ...next,
    clips: keep,
    overlays: overlays.filter((o): o is Overlay => o !== null),
    captions: captions.filter((c): c is Caption => c !== null),
  });
}

function shiftRange<T extends { start: number; end: number }>(
  item: T,
  a: number,
  b: number,
  span: number,
): T | null {
  if (item.start >= a - EPS && item.end <= b + EPS) return null;
  const start = item.start >= b ? item.start - span : item.start > a ? a : item.start;
  const end = item.end >= b ? item.end - span : item.end > a ? a : item.end;
  if (end - start < 0.02) return null;
  return { ...item, start, end };
}

/** Inserts empty time at `t` on every unlocked track. */
export function insertGap(p: Project, t: number, span: number): Project {
  if (span <= EPS) return p;
  let next = splitAllAt(p, t);
  const clips = next.clips.map((c) => {
    const track = trackById(next, c.trackId);
    if (track?.locked || c.locked) return c;
    return c.start >= t - EPS ? { ...c, start: c.start + span } : c;
  });
  next = { ...next, clips };
  return normalize(next);
}

/* ---------------------------------------------------------------------------
   Speed, direction, transitions
--------------------------------------------------------------------------- */

export function setSpeed(p: Project, id: string, speed: number, ripple = false): Project {
  const c = clipById(p, id);
  if (!c || c.locked) return p;
  const s = clamp(speed, 0.1, 8);
  if (Math.abs(s - c.speed) < 1e-9) return p;

  const before = clipDuration(c);
  // Scale by the *speed* ratio, not by a length ratio. For a clip with no ramp
  // this is the identical number; for a ramped one it is the factor that keeps
  // the curve's shape, because scaling every point's time by it makes the new
  // length come out at exactly `before * scaled`.
  const scaled = c.speed / s;
  const after = before * scaled;
  const updated: Clip = {
    ...c,
    speed: s,
    ramp: c.ramp
      ? { points: c.ramp.points.map((q) => ({ ...q, t: q.t * scaled })) }
      : c.ramp,
    keyframes: c.keyframes.map((tr) => ({
      key: tr.key,
      keys: tr.keys.map((k) => ({ ...k, t: k.t * scaled })),
    })),
  };
  const list = trackClips(p, c.trackId);
  if (ripple) {
    const shifted = shiftAfter(
      list.map((o) => (o.id === id ? updated : o)),
      clipEnd(c) - EPS,
      after - before,
      id,
    );
    return replaceClips(p, c.trackId, shifted);
  }
  return replaceClips(p, c.trackId, overwrite(p, list, updated));
}

export function setReversed(p: Project, id: string, reversed: boolean): Project {
  return updateClip(p, id, { reversed });
}

/**
 * Puts a transition on the head of a clip. The overlap is taken by pulling the
 * clip (and everything after it) left, which is what shortens the sequence by
 * the length of the dissolve, exactly as a real crossfade does.
 */
export function addTransition(
  p: Project,
  clipId: string,
  kind: TransitionKind,
  duration: number,
): Project {
  const c = clipById(p, clipId);
  if (!c) return p;
  const track = trackById(p, c.trackId);
  if (track?.locked || c.locked) return p;
  const list = trackClips(p, c.trackId);
  const i = list.findIndex((o) => o.id === clipId);
  if (i <= 0) return p;
  const prev = list[i - 1];

  const old = c.transition ? c.transition.duration : 0;
  if (kind === "none") {
    if (!c.transition) return p;
    const out = shiftAfter(
      list.map((o) => (o.id === clipId ? { ...o, transition: null, start: o.start + old } : o)),
      c.start + EPS,
      old,
      clipId,
    );
    return replaceClips(p, c.trackId, out);
  }

  const maxD = Math.min(clipDuration(prev), clipDuration(c)) / 2;
  // The previous clip must still reach us: the gap cannot be dissolved across.
  const gap = c.start + old - clipEnd(prev);
  if (gap > 0.01) return p;
  const d = clamp(duration, 0, maxD);
  if (d <= EPS) return addTransition(p, clipId, "none", 0);

  const shift = d - old;
  const transition: Transition = { kind, duration: d };
  let out = list.map((o) =>
    o.id === clipId ? { ...o, transition, start: Math.max(0, o.start - shift) } : o,
  );
  out = shiftAfter(out, c.start + EPS, -shift, clipId);
  return replaceClips(p, c.trackId, out);
}

/* ---------------------------------------------------------------------------
   Gaps
--------------------------------------------------------------------------- */

export type Gap = { trackId: string; from: number; to: number };

/** Every hole in every track, in timeline order. */
export function groupGap(p: Project, minimum = 0.001): Gap[] {
  const out: Gap[] = [];
  for (const track of p.tracks) {
    let cursor = 0;
    for (const c of trackClips(p, track.id)) {
      if (c.start - cursor > minimum) out.push({ trackId: track.id, from: cursor, to: c.start });
      cursor = Math.max(cursor, clipEnd(c));
    }
  }
  return out;
}

/** Pulls every clip on a track back so there is no empty time between them. */
export function closeGaps(p: Project, trackId?: string): Project {
  const ids = trackId ? [trackId] : p.tracks.map((t) => t.id);
  let clips = p.clips;
  for (const id of ids) {
    const track = trackById(p, id);
    if (track?.locked) continue;
    const list = trackClips({ ...p, clips }, id);
    let cursor = 0;
    const moved: Clip[] = [];
    for (const c of list) {
      const start = Math.max(0, cursor - (c.transition ? c.transition.duration : 0));
      moved.push({ ...c, start });
      cursor = start + clipDuration(c);
    }
    const movedIds = new Set(moved.map((m) => m.id));
    clips = clips.filter((c) => !movedIds.has(c.id)).concat(moved);
  }
  return withClips(p, clips);
}
