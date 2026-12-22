/**
 * Snapping, tracks, queries, overlays, captions and keyframe editing.
 *
 * Split out of `timeline.ts` to keep each file readable; everything here is
 * re-exported from there, which is where callers should import it. Snapping
 * gets the most care of anything in this file: a timeline that does not snap
 * to the cuts, the playhead and the whole seconds feels broken no matter how
 * correct the arithmetic underneath it is.
 */
import {
  clipEnd,
  newClip,
  projectDuration,
  uid,
  type AnimatableKey,
  type Caption,
  type Clip,
  type Easing,
  type MediaAsset,
  type Overlay,
  type Project,
  type Track,
  type TrackKind,
} from "./types";
import { withKey, withoutKey } from "./timeline.keyframes";
import {
  EPS,
  clamp,
  clipById,
  normalize,
  trackClips,
  withClips,
} from "./timeline.core";

/* ---------------------------------------------------------------------------
   Snapping — most of what makes a timeline feel right
--------------------------------------------------------------------------- */

export type SnapKind =
  | "zero"
  | "clipStart"
  | "clipEnd"
  | "playhead"
  | "marker"
  | "second"
  | "end"
  | "custom";

export type SnapCandidate = { t: number; kind: SnapKind; id?: string; label?: string };

/** Everything worth snapping to, given where the playhead is. */
export function snapCandidates(
  p: Project,
  opts: { playhead?: number; excludeClipIds?: string[]; trackId?: string; seconds?: boolean } = {},
): SnapCandidate[] {
  const skip = new Set(opts.excludeClipIds ?? []);
  const out: SnapCandidate[] = [{ t: 0, kind: "zero" }];
  for (const c of p.clips) {
    if (skip.has(c.id)) continue;
    if (opts.trackId && c.trackId !== opts.trackId) continue;
    out.push({ t: c.start, kind: "clipStart", id: c.id, label: c.name });
    out.push({ t: clipEnd(c), kind: "clipEnd", id: c.id, label: c.name });
  }
  for (const o of p.overlays) {
    out.push({ t: o.start, kind: "marker", id: o.id, label: o.name });
    out.push({ t: o.end, kind: "marker", id: o.id, label: o.name });
  }
  for (const c of p.captions) {
    out.push({ t: c.start, kind: "marker", id: c.id });
    out.push({ t: c.end, kind: "marker", id: c.id });
  }
  if (typeof opts.playhead === "number") out.push({ t: opts.playhead, kind: "playhead" });
  out.push({ t: p.duration, kind: "end" });
  return out;
}

/**
 * Snaps `t` to the nearest candidate inside `tolerance`, falling back to whole
 * seconds. Returns what it snapped to so the UI can draw the guide line.
 */
export function snapTime(
  p: Project,
  t: number,
  candidates?: readonly SnapCandidate[],
  tolerance = 0.12,
): { t: number; snapped: SnapCandidate | null } {
  const list = candidates ?? snapCandidates(p);
  let best: SnapCandidate | null = null;
  let bestD = tolerance;
  for (const c of list) {
    const d = Math.abs(c.t - t);
    if (d < bestD - 1e-9) {
      bestD = d;
      best = c;
    }
  }
  if (best) return { t: Math.max(0, best.t), snapped: best };
  const sec = Math.round(t);
  if (sec >= 0 && Math.abs(sec - t) < tolerance / 2) {
    return { t: sec, snapped: { t: sec, kind: "second" } };
  }
  return { t: Math.max(0, t), snapped: null };
}

/** Rounds a time to the project's frame grid. */
export function quantize(p: Project, t: number): number {
  const fps = p.frameRate > 0 ? p.frameRate : 30;
  return Math.max(0, Math.round(t * fps) / fps);
}

/* ---------------------------------------------------------------------------
   Tracks
--------------------------------------------------------------------------- */

export function addTrack(p: Project, kind: TrackKind, name?: string): Project {
  const same = p.tracks.filter((t) => t.kind === kind).length + 1;
  const track: Track = {
    id: uid(kind === "video" ? "v" : "a"),
    kind,
    name: name ?? `${kind === "video" ? "Video" : "Audio"} ${same}`,
    muted: false,
    hidden: false,
    locked: false,
    volume: 1,
    height: kind === "video" ? 72 : 56,
  };
  // Video tracks stack upward; audio sits below. Keep each kind grouped.
  const videos = p.tracks.filter((t) => t.kind === "video");
  const audios = p.tracks.filter((t) => t.kind === "audio");
  const tracks = kind === "video" ? videos.concat([track], audios) : videos.concat(audios, [track]);
  return normalize({ ...p, tracks });
}

export function removeTrack(p: Project, trackId: string): Project {
  if (p.tracks.length <= 1) return p;
  return normalize({
    ...p,
    tracks: p.tracks.filter((t) => t.id !== trackId),
    clips: p.clips.filter((c) => c.trackId !== trackId),
  });
}

/** Moves one track to a new index. Video and audio stay in their own blocks. */
export function reorderTracks(p: Project, trackId: string, toIndex: number): Project {
  const from = p.tracks.findIndex((t) => t.id === trackId);
  if (from < 0) return p;
  const tracks = p.tracks.slice();
  const [moved] = tracks.splice(from, 1);
  tracks.splice(clamp(Math.round(toIndex), 0, tracks.length), 0, moved);
  const videos = tracks.filter((t) => t.kind === "video");
  const audios = tracks.filter((t) => t.kind === "audio");
  return { ...p, tracks: videos.concat(audios) };
}

function patchTrack(p: Project, trackId: string, patch: Partial<Track>): Project {
  let hit = false;
  const tracks = p.tracks.map((t) => {
    if (t.id !== trackId) return t;
    hit = true;
    return { ...t, ...patch, id: t.id, kind: t.kind };
  });
  return hit ? { ...p, tracks } : p;
}

export const setTrackMuted = (p: Project, id: string, muted: boolean) =>
  patchTrack(p, id, { muted });
export const setTrackHidden = (p: Project, id: string, hidden: boolean) =>
  patchTrack(p, id, { hidden });
export const setTrackLocked = (p: Project, id: string, locked: boolean) =>
  patchTrack(p, id, { locked });
export const setTrackVolume = (p: Project, id: string, volume: number) =>
  patchTrack(p, id, { volume: clamp(volume, 0, 4) });
export const setTrackHeight = (p: Project, id: string, height: number) =>
  patchTrack(p, id, { height: clamp(Math.round(height), 32, 220) });
export const renameTrack = (p: Project, id: string, name: string) => patchTrack(p, id, { name });

/* ---------------------------------------------------------------------------
   Queries
--------------------------------------------------------------------------- */

/**
 * Every visible clip covering `t`, **topmost track first**.
 *
 * Painters want the opposite order, so both the preview and the exporter
 * re-sort ascending by track index before compositing. Read that as the
 * contract: this returns hit-test order, not draw order.
 */
export function clipsAt(p: Project, t: number): Clip[] {
  const order = new Map<string, number>();
  p.tracks.forEach((tr, i) => order.set(tr.id, i));
  return p.clips
    .filter((c) => t >= c.start - EPS && t < clipEnd(c) - EPS)
    .sort((a, b) => (order.get(b.trackId) ?? 0) - (order.get(a.trackId) ?? 0) || a.start - b.start);
}

/** The clip under `t` on one track, if any. */
export function clipAtOnTrack(p: Project, trackId: string, t: number): Clip | null {
  for (const c of trackClips(p, trackId)) {
    if (t >= c.start - EPS && t < clipEnd(c) - EPS) return c;
  }
  return null;
}

export function neighbours(p: Project, clipId: string): { prev: Clip | null; next: Clip | null } {
  const c = clipById(p, clipId);
  if (!c) return { prev: null, next: null };
  const list = trackClips(p, c.trackId);
  const i = list.findIndex((o) => o.id === clipId);
  return {
    prev: i > 0 ? list[i - 1] : null,
    next: i >= 0 && i < list.length - 1 ? list[i + 1] : null,
  };
}

export function timelineBounds(p: Project): { start: number; end: number } {
  if (!p.clips.length && !p.overlays.length && !p.captions.length) return { start: 0, end: 0 };
  let start = Number.POSITIVE_INFINITY;
  for (const c of p.clips) start = Math.min(start, c.start);
  for (const o of p.overlays) start = Math.min(start, o.start);
  for (const c of p.captions) start = Math.min(start, c.start);
  return { start: Number.isFinite(start) ? start : 0, end: projectDuration(p) };
}

/** Every cut point on a track, for "jump to next edit". */
export function editPoints(p: Project, trackId?: string): number[] {
  const seen = new Set<number>();
  for (const c of p.clips) {
    if (trackId && c.trackId !== trackId) continue;
    seen.add(Math.round(c.start * 1000) / 1000);
    seen.add(Math.round(clipEnd(c) * 1000) / 1000);
  }
  return Array.from(seen).sort((a, b) => a - b);
}

/* ---------------------------------------------------------------------------
   Overlays and captions
--------------------------------------------------------------------------- */

export function addOverlay(p: Project, overlay: Overlay): Project {
  return normalize({ ...p, overlays: p.overlays.concat([overlay]) });
}

export function removeOverlay(p: Project, id: string): Project {
  return normalize({ ...p, overlays: p.overlays.filter((o) => o.id !== id) });
}

export function updateOverlay(p: Project, id: string, patch: Partial<Overlay>): Project {
  let hit = false;
  const overlays = p.overlays.map((o) => {
    if (o.id !== id) return o;
    hit = true;
    // `kind` is the discriminant; a patch may never change what an overlay is.
    return { ...o, ...patch, id: o.id, kind: o.kind } as Overlay;
  });
  return hit ? normalize({ ...p, overlays }) : p;
}

export function moveOverlay(p: Project, id: string, x: number, y: number): Project {
  return updateOverlay(p, id, { x, y } as Partial<Overlay>);
}

export function retimeOverlay(p: Project, id: string, start: number, end: number): Project {
  const s = Math.max(0, Math.min(start, end));
  const e = Math.max(s + 0.04, Math.max(start, end));
  return updateOverlay(p, id, { start: s, end: e } as Partial<Overlay>);
}

export function reorderOverlay(p: Project, id: string, toIndex: number): Project {
  const from = p.overlays.findIndex((o) => o.id === id);
  if (from < 0) return p;
  const overlays = p.overlays.slice();
  const [moved] = overlays.splice(from, 1);
  overlays.splice(clamp(Math.round(toIndex), 0, overlays.length), 0, moved);
  return { ...p, overlays };
}

/** Visible overlays at `t`, bottom-most first (draw order). */
export function overlaysAt(p: Project, t: number): Overlay[] {
  return p.overlays.filter((o) => !o.hidden && t >= o.start - EPS && t < o.end - EPS);
}

export function addCaption(p: Project, caption: Partial<Caption> & { text: string }): Project {
  const start = Math.max(0, caption.start ?? 0);
  const c: Caption = {
    id: caption.id ?? uid("cap"),
    start,
    end: Math.max(start + 0.4, caption.end ?? start + 2),
    text: caption.text,
  };
  return normalize({ ...p, captions: p.captions.concat([c]).sort((a, b) => a.start - b.start) });
}

export function removeCaption(p: Project, id: string): Project {
  return normalize({ ...p, captions: p.captions.filter((c) => c.id !== id) });
}

export function updateCaption(p: Project, id: string, patch: Partial<Caption>): Project {
  let hit = false;
  const captions = p.captions.map((c) => {
    if (c.id !== id) return c;
    hit = true;
    return { ...c, ...patch, id: c.id };
  });
  return hit ? normalize({ ...p, captions: captions.sort((a, b) => a.start - b.start) }) : p;
}

export function retimeCaption(p: Project, id: string, start: number, end: number): Project {
  const s = Math.max(0, Math.min(start, end));
  return updateCaption(p, id, { start: s, end: Math.max(s + 0.2, Math.max(start, end)) });
}

/** Nudges every caption, for when the subtitles land early or late as a block. */
export function shiftCaptions(p: Project, delta: number): Project {
  return normalize({
    ...p,
    captions: p.captions.map((c) => ({
      ...c,
      start: Math.max(0, c.start + delta),
      end: Math.max(0.2, c.end + delta),
    })),
  });
}

export function captionsAt(p: Project, t: number): Caption[] {
  return p.captions.filter((c) => t >= c.start - EPS && t < c.end - EPS);
}

/* ---------------------------------------------------------------------------
   Keyframes
--------------------------------------------------------------------------- */

export function setKeyframe(
  p: Project,
  clipId: string,
  key: AnimatableKey,
  t: number,
  value: number,
  ease: Easing = "linear",
): Project {
  const c = clipById(p, clipId);
  if (!c) return p;
  return withClips(
    p,
    p.clips.map((o) => (o.id === clipId ? { ...o, keyframes: withKey(o.keyframes, key, t, value, ease) } : o)),
  );
}

export function removeKeyframe(
  p: Project,
  clipId: string,
  key: AnimatableKey,
  t: number,
): Project {
  const c = clipById(p, clipId);
  if (!c) return p;
  return withClips(
    p,
    p.clips.map((o) => (o.id === clipId ? { ...o, keyframes: withoutKey(o.keyframes, key, t) } : o)),
  );
}

/** Drops every key on one property, returning the clip to its static value. */
export function clearKeyframes(p: Project, clipId: string, key?: AnimatableKey): Project {
  return withClips(
    p,
    p.clips.map((o) =>
      o.id === clipId
        ? { ...o, keyframes: key ? o.keyframes.filter((tr) => tr.key !== key) : [] }
        : o,
    ),
  );
}

/* ---------------------------------------------------------------------------
   Convenience used by the UI
--------------------------------------------------------------------------- */

/** A clip made from an asset, with sensible in/out points for its kind. */
export function clipFromAsset(
  asset: MediaAsset,
  trackId: string,
  patch: Partial<Clip> = {},
): Clip {
  const still = asset.kind === "image" || asset.duration <= 0;
  return newClip(asset.id, trackId, {
    name: asset.name,
    inPoint: 0,
    outPoint: still ? 5 : asset.duration,
    ...patch,
  });
}
