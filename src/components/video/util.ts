/**
 * Small helpers shared by the timeline, the media bin, the inspector and the
 * export dialog.
 *
 * The one non-obvious decision: the pure project edits at the bottom of this
 * file (duplicate, detach audio, add track, append an asset) live here rather
 * than in `src/video/timeline.ts`. That module owns the edits the engine needs
 * for export; these are the ones only a context menu asks for, and keeping
 * them out of the engine keeps its surface to what the renderer actually
 * depends on.
 */

import type {
  Clip,
  ColorAdjust,
  Project,
  Track,
  TransitionKind,
  MediaAsset,
} from "@/video/types";
import { clipDuration, clipEnd, newClip, uid } from "@/video/types";

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/* ---------------------------------------------------------------------------
   Timecode

   Frames are the unit an editor thinks in, so every readout ends in a frame
   number. Hours are dropped below an hour because `00:00:04:12` reads like a
   bug report and `00:04:12` reads like a cut.
--------------------------------------------------------------------------- */

export function fmtTimecode(seconds: number, fps: number): string {
  const rate = fps > 0 ? fps : 30;
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const total = Math.round(safe * rate);
  const f = total % Math.round(rate);
  const whole = Math.floor(total / rate);
  const s = whole % 60;
  const m = Math.floor(whole / 60) % 60;
  const h = Math.floor(whole / 3600);
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}:${pad(f)}` : `${pad(m)}:${pad(s)}:${pad(f)}`;
}

/** A looser readout for durations in lists: `1:04`, `12:03:40`. */
export function fmtDuration(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const whole = Math.floor(safe);
  const s = whole % 60;
  const m = Math.floor(whole / 60) % 60;
  const h = Math.floor(whole / 3600);
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/**
 * Accepts `12`, `12.5`, `1:04`, `1:04:12` (m:s:f) and `1:02:03:04`
 * (h:m:s:f). Returns null when it cannot make sense of the text, so a field
 * can leave the user's keystrokes alone instead of snapping to zero.
 */
export function parseTimecode(text: string, fps: number): number | null {
  const rate = fps > 0 ? fps : 30;
  const t = text.trim();
  if (!t) return null;
  if (!/^[0-9:.\s]+$/.test(t)) return null;
  const parts = t.split(":");
  if (parts.length === 1) {
    const n = Number(parts[0]);
    return Number.isFinite(n) ? Math.max(0, n) : null;
  }
  const nums = parts.map((p) => Number(p));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  if (parts.length === 2) {
    const [m, s] = nums;
    return Math.max(0, m * 60 + s);
  }
  if (parts.length === 3) {
    const [m, s, f] = nums;
    return Math.max(0, m * 60 + s + f / rate);
  }
  const [h, m, s, f] = nums;
  return Math.max(0, h * 3600 + m * 60 + s + f / rate);
}

export function fmtBitrate(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return "—";
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(bps >= 10_000_000 ? 0 : 1)} Mbps`;
  return `${Math.round(bps / 1000)} kbps`;
}

/* ---------------------------------------------------------------------------
   Project lookups
--------------------------------------------------------------------------- */

export function assetOf(p: Project, assetId: string): MediaAsset | null {
  return p.assets.find((a) => a.id === assetId) ?? null;
}

export function trackOf(p: Project, trackId: string): Track | null {
  return p.tracks.find((t) => t.id === trackId) ?? null;
}

export function clipOf(p: Project, clipId: string): Clip | null {
  return p.clips.find((c) => c.id === clipId) ?? null;
}

/** Clips on a track, left to right. */
export function clipsOnTrack(p: Project, trackId: string): Clip[] {
  return p.clips.filter((c) => c.trackId === trackId).sort((a, b) => a.start - b.start);
}

export function totalDuration(p: Project): number {
  let end = 0;
  for (const c of p.clips) end = Math.max(end, clipEnd(c));
  for (const o of p.overlays) end = Math.max(end, o.end);
  for (const c of p.captions) end = Math.max(end, c.end);
  return end;
}

/** Does any clip still reference this asset? */
export function usesAsset(p: Project, assetId: string): number {
  let n = 0;
  for (const c of p.clips) if (c.assetId === assetId) n++;
  for (const o of p.overlays) if (o.kind === "image" && o.assetId === assetId) n++;
  return n;
}

/* ---------------------------------------------------------------------------
   Pure project edits the timeline module does not promise

   `timeline.ts` owns splitAt / trimClip / moveClip / removeClip / snapTime /
   setSpeed / addTransition / rippleDelete. Everything the context menu offers
   beyond those lives here so the menu is never half-wired.
--------------------------------------------------------------------------- */

export function duplicateClips(p: Project, ids: string[]): Project {
  const copies: Clip[] = [];
  for (const id of ids) {
    const c = clipOf(p, id);
    if (!c) continue;
    copies.push({ ...c, id: uid("c"), start: clipEnd(c), keyframes: c.keyframes.map((k) => ({ ...k, keys: [...k.keys] })) });
  }
  if (!copies.length) return p;
  return { ...p, clips: [...p.clips, ...copies] };
}

/**
 * Splits a clip's audio onto an audio track, muting the video copy. A new
 * track is made only when every existing audio track is occupied at that time,
 * which is what keeps "detach audio" from littering the project with tracks.
 */
export function detachAudio(p: Project, clipId: string): Project {
  const c = clipOf(p, clipId);
  if (!c) return p;
  const asset = assetOf(p, c.assetId);
  if (asset && !asset.hasAudio) return p;

  const span = { start: c.start, end: clipEnd(c) };
  const audioTracks = p.tracks.filter((t) => t.kind === "audio");
  let target = audioTracks.find((t) =>
    clipsOnTrack(p, t.id).every((o) => clipEnd(o) <= span.start + 1e-4 || o.start >= span.end - 1e-4),
  );
  let tracks = p.tracks;
  if (!target) {
    target = {
      id: uid("t"),
      kind: "audio",
      name: `Audio ${audioTracks.length + 1}`,
      muted: false,
      hidden: false,
      locked: false,
      volume: 1,
      height: 56,
    };
    tracks = [...p.tracks, target];
  }
  const detached: Clip = {
    ...c,
    id: uid("c"),
    trackId: target.id,
    name: `${c.name} audio`,
    crop: null,
    keyframes: [],
  };
  return {
    ...p,
    tracks,
    clips: [...p.clips.map((o) => (o.id === clipId ? { ...o, muted: true, volume: 1 } : o)), detached],
  };
}

export function patchClips(p: Project, ids: string[], patch: Partial<Clip>): Project {
  const set = new Set(ids);
  return { ...p, clips: p.clips.map((c) => (set.has(c.id) ? { ...c, ...patch } : c)) };
}

export function patchTrack(p: Project, trackId: string, patch: Partial<Track>): Project {
  return { ...p, tracks: p.tracks.map((t) => (t.id === trackId ? { ...t, ...patch } : t)) };
}

export function addTrack(p: Project, kind: Track["kind"]): Project {
  const n = p.tracks.filter((t) => t.kind === kind).length + 1;
  const track: Track = {
    id: uid("t"),
    kind,
    name: `${kind === "video" ? "Video" : "Audio"} ${n}`,
    muted: false,
    hidden: false,
    locked: false,
    volume: 1,
    height: kind === "video" ? 72 : 56,
  };
  // Video tracks stack upward, so a new video track goes above the others and
  // a new audio track below them.
  const tracks = kind === "video" ? [track, ...p.tracks] : [...p.tracks, track];
  return { ...p, tracks };
}

export function removeTrack(p: Project, trackId: string): Project {
  if (p.tracks.length <= 1) return p;
  return {
    ...p,
    tracks: p.tracks.filter((t) => t.id !== trackId),
    clips: p.clips.filter((c) => c.trackId !== trackId),
  };
}

/** Appends a clip for an asset at `at` on the first track that will take it. */
export function appendAsset(p: Project, assetId: string, at: number): Project {
  const asset = assetOf(p, assetId);
  if (!asset) return p;
  const wantAudio = !asset.hasVideo && asset.kind === "audio";
  const track =
    p.tracks.find((t) => (wantAudio ? t.kind === "audio" : t.kind === "video") && !t.locked) ??
    p.tracks.find((t) => !t.locked);
  if (!track) return p;
  const duration = asset.duration > 0 ? asset.duration : 5;
  const existing = clipsOnTrack(p, track.id);
  let start = Math.max(0, at);
  for (const c of existing) {
    if (start < clipEnd(c) && start + duration > c.start) start = clipEnd(c);
  }
  const clip = newClip(assetId, track.id, {
    name: asset.name,
    start,
    inPoint: 0,
    outPoint: duration,
  });
  return { ...p, clips: [...p.clips, clip] };
}

/* ---------------------------------------------------------------------------
   Catalogues the panels share
--------------------------------------------------------------------------- */

export const ASPECTS: Array<{ label: string; r: number | null }> = [
  { label: "Free", r: null },
  { label: "16:9", r: 16 / 9 },
  { label: "9:16", r: 9 / 16 },
  { label: "1:1", r: 1 },
  { label: "4:5", r: 4 / 5 },
  { label: "4:3", r: 4 / 3 },
  { label: "2.39:1", r: 2.39 },
];

export const BLEND_MODES: Array<{ id: Clip["blend"]; label: string }> = [
  { id: "normal", label: "Normal" },
  { id: "multiply", label: "Multiply" },
  { id: "screen", label: "Screen" },
  { id: "overlay", label: "Overlay" },
  { id: "add", label: "Add" },
  { id: "difference", label: "Difference" },
];

export const TRANSITIONS: Array<{ id: TransitionKind; label: string }> = [
  { id: "crossfade", label: "Crossfade" },
  { id: "dipToBlack", label: "Dip to black" },
  { id: "dipToWhite", label: "Dip to white" },
  { id: "wipeLeft", label: "Wipe left" },
  { id: "wipeRight", label: "Wipe right" },
  { id: "wipeUp", label: "Wipe up" },
  { id: "wipeDown", label: "Wipe down" },
  { id: "slideLeft", label: "Slide left" },
  { id: "slideRight", label: "Slide right" },
  { id: "circle", label: "Circle" },
  { id: "blur", label: "Blur" },
  { id: "whipPan", label: "Whip pan" },
];

export const RESOLUTIONS: Array<{ label: string; w: number; h: number }> = [
  { label: "3840 × 2160 — 4K UHD", w: 3840, h: 2160 },
  { label: "2560 × 1440 — 1440p", w: 2560, h: 1440 },
  { label: "1920 × 1080 — 1080p", w: 1920, h: 1080 },
  { label: "1280 × 720 — 720p", w: 1280, h: 720 },
  { label: "1080 × 1920 — vertical 1080p", w: 1080, h: 1920 },
  { label: "1080 × 1080 — square", w: 1080, h: 1080 },
  { label: "854 × 480 — 480p", w: 854, h: 480 },
];

export const FRAME_RATES = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60];

export const COLOR_GROUPS: Array<{
  title: string;
  fields: Array<{ key: keyof ColorAdjust; label: string; min: number; max: number }>;
}> = [
  {
    title: "Tone",
    fields: [
      { key: "exposure", label: "Exposure", min: -100, max: 100 },
      { key: "contrast", label: "Contrast", min: -100, max: 100 },
      { key: "highlights", label: "Highlights", min: -100, max: 100 },
      { key: "shadows", label: "Shadows", min: -100, max: 100 },
      { key: "whites", label: "Whites", min: -100, max: 100 },
      { key: "blacks", label: "Blacks", min: -100, max: 100 },
    ],
  },
  {
    title: "Colour",
    fields: [
      { key: "saturation", label: "Saturation", min: -100, max: 100 },
      { key: "vibrance", label: "Vibrance", min: -100, max: 100 },
      { key: "warmth", label: "Warmth", min: -100, max: 100 },
      { key: "tint", label: "Tint", min: -100, max: 100 },
      { key: "hue", label: "Hue shift", min: -180, max: 180 },
    ],
  },
  {
    title: "Effects",
    fields: [
      { key: "sharpen", label: "Sharpen", min: 0, max: 100 },
      { key: "denoise", label: "Denoise", min: 0, max: 100 },
      { key: "blur", label: "Blur", min: 0, max: 100 },
      { key: "vignette", label: "Vignette", min: -100, max: 100 },
      { key: "grain", label: "Grain", min: 0, max: 100 },
      { key: "fade", label: "Fade", min: 0, max: 100 },
      { key: "grayscale", label: "Black & white", min: 0, max: 100 },
      { key: "sepia", label: "Sepia", min: 0, max: 100 },
    ],
  },
];

/* ---------------------------------------------------------------------------
   Files
--------------------------------------------------------------------------- */

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Ten seconds is long enough for the browser to have started the write and
  // short enough that a few exports do not pin hundreds of megabytes.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function downloadText(text: string, fileName: string, mime: string): void {
  downloadBlob(new Blob([text], { type: mime }), fileName);
}

/** The length of a clip, guarded against a zero speed. */
export const lengthOf = clipDuration;
export const endOf = clipEnd;
