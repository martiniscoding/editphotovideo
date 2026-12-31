/**
 * The timeline's invariants, and the primitives every edit is built from.
 *
 * `normalize()` is the one function in the video editor that decides what a
 * legal document is: no negative times, no clip longer than the media behind
 * it, and — the rule everything else bends around — two clips on one track may
 * only overlap where the later one carries a `transition`, and then by exactly
 * its duration. Everywhere else the *effective* intervals
 * `[start + transitionDuration, end)` are disjoint.
 *
 * Every public operation in `timeline.ts` funnels its result through here, so
 * a caller can never land the project in a state the renderer or the exporter
 * has to defend against. Import from `timeline.ts`, not from this file.
 */
import {
  clipDuration,
  clipEnd,
  clipOutputFor,
  clipRamp,
  projectDuration,
  rampAfter,
  rampMedia,
  type Clip,
  type MediaAsset,
  type Project,
  type Track,
} from "./types";
import { shiftKeys } from "./timeline.keyframes";


export const EPS = 1e-6;
/** Shortest clip we will leave behind: one frame at 240 fps. */
export const MIN_CLIP = 1 / 240;

/* ---------------------------------------------------------------------------
   Small helpers
--------------------------------------------------------------------------- */

export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

export function clipById(p: Project, id: string): Clip | null {
  for (const c of p.clips) if (c.id === id) return c;
  return null;
}

export function trackById(p: Project, id: string): Track | null {
  for (const t of p.tracks) if (t.id === id) return t;
  return null;
}

/** Clips on one track, sorted by start. Always a fresh array. */
export function trackClips(p: Project, trackId: string): Clip[] {
  return p.clips.filter((c) => c.trackId === trackId).sort((a, b) => a.start - b.start);
}

function assetFor(p: Project, clip: Clip): MediaAsset | null {
  for (const a of p.assets) if (a.id === clip.assetId) return a;
  return null;
}

/**
 * How much media the clip can draw on. A still image has no natural length, so
 * it may be stretched as far as the user likes.
 */
export function mediaLimit(p: Project, clip: Clip): number {
  const a = assetFor(p, clip);
  if (!a) return Math.max(clip.outPoint, MIN_CLIP);
  if (a.kind === "image" || a.duration <= 0) return Number.POSITIVE_INFINITY;
  return a.duration;
}

/** Start of the clip's exclusive span: the head transition overlaps the clip before. */
export function effectiveStart(c: Clip): number {
  return c.start + (c.transition ? Math.max(0, c.transition.duration) : 0);
}

/* ---------------------------------------------------------------------------
   The invariant enforcer

   Everything that returns a Project goes through here. It is deliberately
   cheap enough to run on every keystroke of a drag.
--------------------------------------------------------------------------- */

export function clampClip(p: Project, c: Clip): Clip | null {
  const limit = mediaLimit(p, c);
  const speed = clamp(Number.isFinite(c.speed) ? c.speed : 1, 0.1, 8);
  let inPoint = Math.max(0, Number.isFinite(c.inPoint) ? c.inPoint : 0);
  let outPoint = Number.isFinite(c.outPoint) ? c.outPoint : 0;
  if (Number.isFinite(limit)) {
    inPoint = Math.min(inPoint, Math.max(0, limit - MIN_CLIP));
    outPoint = Math.min(outPoint, limit);
  }
  if (outPoint - inPoint < MIN_CLIP) return null;

  const start = Math.max(0, Number.isFinite(c.start) ? c.start : 0);
  // Read through the ramp. `shiftKeys` *drops* keys past `len`, so measuring
  // a slow-motion clip at its un-ramped length would silently delete the back
  // half of the user's animation the moment the stretch was applied.
  const len = clipDuration({ ...c, inPoint, outPoint, speed });
  const transition =
    c.transition && c.transition.kind !== "none" && c.transition.duration > EPS
      ? { kind: c.transition.kind, duration: Math.min(c.transition.duration, len / 2) }
      : null;

  return {
    ...c,
    start,
    inPoint,
    outPoint,
    speed,
    transition,
    opacity: clamp(c.opacity, 0, 1),
    volume: clamp(c.volume, 0, 4),
    lutStrength: clamp(c.lutStrength, 0, 1),
    fadeIn: clamp(c.fadeIn, 0, len),
    fadeOut: clamp(c.fadeOut, 0, len),
    audioFadeIn: clamp(c.audioFadeIn, 0, len),
    audioFadeOut: clamp(c.audioFadeOut, 0, len),
    keyframes: shiftKeys(c.keyframes, 0, len),
  };
}

/**
 * Clamps every clip, then walks each track in order fixing any overlap that is
 * not covered by a transition. This is the safety net, not the main path:
 * the edit operations below already place clips legally.
 */
export function normalize(p: Project): Project {
  const byTrack = new Map<string, Clip[]>();
  const trackIds = new Set(p.tracks.map((t) => t.id));
  const fallback = p.tracks.length ? p.tracks[0].id : "v1";

  for (const raw of p.clips) {
    const c = clampClip(p, raw);
    if (!c) continue;
    const trackId = trackIds.has(c.trackId) ? c.trackId : fallback;
    const list = byTrack.get(trackId);
    const fixed = trackId === c.trackId ? c : { ...c, trackId };
    if (list) list.push(fixed);
    else byTrack.set(trackId, [fixed]);
  }

  const clips: Clip[] = [];
  byTrack.forEach((list) => {
    list.sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
    let prevEnd = 0;
    let prev: Clip | null = null;
    for (let i = 0; i < list.length; i++) {
      let c = list[i];
      if (prev) {
        const maxOverlap = Math.min(clipDuration(prev), clipDuration(c)) / 2;
        const overlap = prevEnd - c.start;
        if (overlap > EPS) {
          // Legal only as a transition, and only up to half the shorter clip.
          const allowed = c.transition && c.transition.kind !== "none"
            ? Math.min(overlap, maxOverlap)
            : 0;
          if (allowed <= EPS) {
            c = { ...c, start: prevEnd, transition: null };
          } else if (allowed < overlap - EPS) {
            c = { ...c, start: prevEnd - allowed, transition: { ...c.transition!, duration: allowed } };
          } else if (!c.transition || Math.abs(c.transition.duration - allowed) > EPS) {
            c = { ...c, transition: { kind: c.transition!.kind, duration: allowed } };
          }
        } else if (c.transition) {
          // No actual overlap left, so there is nothing to transition from.
          c = { ...c, transition: null };
        }
      } else if (c.transition) {
        c = { ...c, transition: null };
      }
      clips.push(c);
      prev = c;
      prevEnd = clipEnd(c);
    }
  });

  const overlays = p.overlays.map((o) => {
    const start = Math.max(0, o.start);
    const end = Math.max(start + 0.02, o.end);
    return start === o.start && end === o.end ? o : { ...o, start, end };
  });
  const captions = p.captions.map((c) => {
    const start = Math.max(0, c.start);
    const end = Math.max(start + 0.02, c.end);
    return start === c.start && end === c.end ? c : { ...c, start, end };
  });

  const next: Project = { ...p, clips, overlays, captions, duration: 0 };
  next.duration = projectDuration(next);
  return next;
}

export function withClips(p: Project, clips: Clip[]): Project {
  return normalize({ ...p, clips });
}

/* ---------------------------------------------------------------------------
   Edge setters — the primitives every trim is built from
--------------------------------------------------------------------------- */

/** Moves the clip's out edge to timeline time `tEnd`, keeping its start. */
export function setOutAt(p: Project, c: Clip, tEnd: number): Clip | null {
  const limit = mediaLimit(p, c);
  let len = tEnd - c.start;
  if (len < MIN_CLIP) return null;
  // Reachable media, turned into output seconds through the ramp.
  const maxLen = clipOutputFor(c, c.reversed ? c.outPoint : limit - c.inPoint);
  len = Math.min(len, maxLen);
  if (len < MIN_CLIP) return null;
  // The out edge leaves the clip's start where it is, so the ramp is unchanged
  // and the media this length consumes is just the integral up to it.
  const media = rampMedia(c.speed, clipRamp(c), len);
  const next: Clip = c.reversed
    ? { ...c, inPoint: c.outPoint - media }
    : { ...c, outPoint: c.inPoint + media };
  return { ...next, keyframes: shiftKeys(c.keyframes, 0, len) };
}

/** Moves the clip's in edge to timeline time `tStart`, keeping its end. */
export function setInAt(p: Project, c: Clip, tStart: number): Clip | null {
  const limit = mediaLimit(p, c);
  const end = clipEnd(c);
  let len = end - tStart;
  if (len < MIN_CLIP) return null;
  const maxLen = clipOutputFor(c, c.reversed ? limit - c.inPoint : c.outPoint);
  len = Math.min(len, maxLen);
  if (len < MIN_CLIP) return null;
  // This edge keeps the tail and moves the start, so the speed curve has to
  // move with it: the piece that survives must carry the part of the curve
  // that was actually over it, or the clip changes length as it is dragged.
  const ramp = clipRamp(c);
  const rebased = ramp ? rampAfter(ramp, clipDuration(c) - len) : undefined;
  const media = rampMedia(c.speed, rebased ?? null, len);
  const start = end - len;
  const delta = start - c.start;
  const next: Clip = c.reversed
    ? { ...c, start, ramp: rebased, outPoint: c.inPoint + media }
    : { ...c, start, ramp: rebased, inPoint: c.outPoint - media };
  return { ...next, keyframes: shiftKeys(c.keyframes, -delta, len) };
}

/* ---------------------------------------------------------------------------
   Placement
--------------------------------------------------------------------------- */

/**
 * Places `subject` on its track, trimming or dropping whatever it lands on.
 * `others` are the clips of that track; clips elsewhere are untouched.
 */
export function overwrite(p: Project, others: Clip[], subject: Clip): Clip[] {
  const sS = effectiveStart(subject);
  const sE = clipEnd(subject);
  const out: Clip[] = [];
  for (const o of others) {
    if (o.id === subject.id) continue;
    const oS = effectiveStart(o);
    const oE = clipEnd(o);
    if (oE <= sS + EPS || oS >= sE - EPS) {
      out.push(o);
      continue;
    }
    if (oS >= sS - EPS && oE <= sE + EPS) continue; // fully covered
    if (oS < sS) {
      const t = setOutAt(p, o, sS);
      if (t) out.push(t);
    } else {
      const t = setInAt(p, o, sE);
      if (t) out.push({ ...t, transition: null });
    }
  }
  out.push(subject);
  return out;
}

export function replaceClips(p: Project, trackId: string, next: Clip[]): Project {
  return withClips(p, p.clips.filter((c) => c.trackId !== trackId).concat(next));
}

/** Shifts every clip on `trackId` whose start is at or after `from` by `delta`. */
export function shiftAfter(clips: Clip[], from: number, delta: number, exceptId?: string): Clip[] {
  if (Math.abs(delta) < EPS) return clips;
  return clips.map((c) =>
    c.id !== exceptId && c.start >= from - EPS ? { ...c, start: Math.max(0, c.start + delta) } : c,
  );
}
