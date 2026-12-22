/**
 * Project-level operations: assets, frame format, validation.
 *
 * `timeline.ts` moves clips about; this file decides what the project *is* —
 * how big a frame is, what media it knows about, and how to read a project
 * back from whatever JSON was on disk.
 *
 * The one non-obvious decision is in `importAssetAsClip`: when the first clip
 * lands in an empty project, the project adopts that clip's resolution and
 * frame rate. Everything downstream is normalised to the frame, so a 4K source
 * dropped into a 1080p default would be quietly thrown away before the user
 * ever reached the export dialog. Adopting the source is what makes "open a 4K
 * clip, crop it, export" come out at 4K.
 */
import {
  clipDuration,
  clipEnd,
  projectDuration,
  type CaptionStyle,
  type Clip,
  type MediaAsset,
  type Project,
  type Track,
  type TrackKind,
} from "./types";
import { addTrack, clipFromAsset, normalize, trackClips } from "./timeline";

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/* ---------------------------------------------------------------------------
   Assets
--------------------------------------------------------------------------- */

export function assetById(p: Project, id: string): MediaAsset | null {
  for (const a of p.assets) if (a.id === id) return a;
  return null;
}

export function addAsset(p: Project, asset: MediaAsset): Project {
  if (assetById(p, asset.id)) {
    return { ...p, assets: p.assets.map((a) => (a.id === asset.id ? asset : a)) };
  }
  return { ...p, assets: p.assets.concat([asset]) };
}

/** Drops an asset and everything that referred to it. */
export function removeAsset(p: Project, id: string): Project {
  return normalize({
    ...p,
    assets: p.assets.filter((a) => a.id !== id),
    clips: p.clips.filter((c) => c.assetId !== id),
    overlays: p.overlays.filter((o) => o.kind !== "image" || o.assetId !== id),
  });
}

/** Assets that no clip and no overlay uses any more. */
export function unusedAssets(p: Project): MediaAsset[] {
  const used = new Set<string>();
  for (const c of p.clips) used.add(c.assetId);
  for (const o of p.overlays) if (o.kind === "image") used.add(o.assetId);
  return p.assets.filter((a) => !used.has(a.id));
}

/* ---------------------------------------------------------------------------
   Importing
--------------------------------------------------------------------------- */

export type ImportOptions = {
  /** Where to drop it. Omitted, it goes at the end of the track. */
  at?: number;
  /** Force a particular video track. */
  trackId?: string;
  /** Force a particular audio track. */
  audioTrackId?: string;
  /** Seconds to give a still image. */
  stillDuration?: number;
  /** Put the soundtrack on its own audio track. Default true. */
  detachAudio?: boolean;
  /** Let an empty project take its format from the file. Default true. */
  adoptFormat?: boolean;
};

/** First track of a kind with nothing in the way at [t, t+len). */
function freeTrack(p: Project, kind: TrackKind, t: number, len: number): Track | null {
  for (const track of p.tracks) {
    if (track.kind !== kind || track.locked) continue;
    let clear = true;
    for (const c of trackClips(p, track.id)) {
      if (clipEnd(c) > t + 1e-4 && c.start < t + len - 1e-4) {
        clear = false;
        break;
      }
    }
    if (clear) return track;
  }
  return null;
}

function endOfTracks(p: Project, kind: TrackKind): number {
  let end = 0;
  for (const track of p.tracks) {
    if (track.kind !== kind) continue;
    const list = trackClips(p, track.id);
    if (list.length) end = Math.max(end, clipEnd(list[list.length - 1]));
  }
  return end;
}

/**
 * The "drop a file in and it just works" path. Returns the new project and the
 * ids of the clips it created, so the UI can select them.
 */
export function importAssetAsClipWithIds(
  p: Project,
  asset: MediaAsset,
  opts: ImportOptions = {},
): { project: Project; clipIds: string[] } {
  const detach = opts.detachAudio !== false;
  const adopt = opts.adoptFormat !== false;

  let next = addAsset(p, asset);
  const firstClip = p.clips.length === 0;

  // An empty project takes its shape from the first thing put in it.
  if (firstClip && adopt && asset.hasVideo && asset.width > 0 && asset.height > 0) {
    next = {
      ...next,
      width: Math.round(asset.width),
      height: Math.round(asset.height),
      frameRate: asset.frameRate > 0 ? Math.round(asset.frameRate * 1000) / 1000 : next.frameRate,
    };
  }

  const still = asset.kind === "image" || asset.duration <= 0;
  const len = still ? Math.max(0.1, opts.stillDuration ?? 5) : asset.duration;
  const clipIds: string[] = [];

  if (asset.hasVideo || asset.kind === "image") {
    const at = opts.at ?? endOfTracks(next, "video");
    let track = opts.trackId ? next.tracks.find((t) => t.id === opts.trackId) ?? null : null;
    if (!track) track = freeTrack(next, "video", at, len);
    if (!track) {
      next = addTrack(next, "video");
      track = next.tracks.filter((t) => t.kind === "video")[0];
    }
    const clip = clipFromAsset(asset, track.id, {
      start: Math.max(0, at),
      outPoint: still ? len : asset.duration,
      // The soundtrack lives on the audio track below, so this copy stays silent.
      muted: detach && asset.hasAudio,
    });
    clipIds.push(clip.id);
    next = normalize({ ...next, clips: next.clips.concat([clip]) });
  }

  const wantsAudioClip = asset.hasAudio && (detach || !asset.hasVideo);
  if (wantsAudioClip) {
    const at = opts.at ?? (asset.hasVideo ? clipIds.length ? startOf(next, clipIds[0]) : 0 : endOfTracks(next, "audio"));
    let track = opts.audioTrackId
      ? next.tracks.find((t) => t.id === opts.audioTrackId) ?? null
      : null;
    if (!track) track = freeTrack(next, "audio", at, len);
    if (!track) {
      next = addTrack(next, "audio");
      const audios = next.tracks.filter((t) => t.kind === "audio");
      track = audios[audios.length - 1];
    }
    const clip = clipFromAsset(asset, track.id, {
      start: Math.max(0, at),
      outPoint: still ? len : asset.duration,
    });
    clipIds.push(clip.id);
    next = normalize({ ...next, clips: next.clips.concat([clip]) });
  }

  return { project: next, clipIds };
}

function startOf(p: Project, clipId: string): number {
  for (const c of p.clips) if (c.id === clipId) return c.start;
  return 0;
}

/** Same as `importAssetAsClipWithIds`, for callers that only want the project. */
export function importAssetAsClip(
  p: Project,
  asset: MediaAsset,
  opts: ImportOptions = {},
): Project {
  return importAssetAsClipWithIds(p, asset, opts).project;
}

/* ---------------------------------------------------------------------------
   Frame format
--------------------------------------------------------------------------- */

export type AspectId = "16:9" | "9:16" | "1:1" | "4:5" | "4:3" | "21:9";
export type FrameHeight = 480 | 720 | 1080 | 1440 | 2160;

export const ASPECTS: { id: AspectId; label: string; hint: string; w: number; h: number }[] = [
  { id: "16:9", label: "16:9", hint: "Widescreen", w: 16, h: 9 },
  { id: "9:16", label: "9:16", hint: "Vertical", w: 9, h: 16 },
  { id: "1:1", label: "1:1", hint: "Square", w: 1, h: 1 },
  { id: "4:5", label: "4:5", hint: "Portrait", w: 4, h: 5 },
  { id: "4:3", label: "4:3", hint: "Classic", w: 4, h: 3 },
  { id: "21:9", label: "21:9", hint: "Cinema", w: 21, h: 9 },
];

export const FRAME_HEIGHTS: FrameHeight[] = [480, 720, 1080, 1440, 2160];

export type FramePreset = { aspect: AspectId; height: FrameHeight };

/** Even dimensions, because every hardware encoder wants them. */
export function frameSizeFor(aspect: AspectId, height: number): { width: number; height: number } {
  const a = ASPECTS.find((x) => x.id === aspect) ?? ASPECTS[0];
  const h = Math.max(2, Math.round(height / 2) * 2);
  const w = Math.max(2, Math.round((h * a.w) / a.h / 2) * 2);
  return { width: w, height: h };
}

export function aspectOf(p: Project): AspectId | null {
  const r = p.width / Math.max(1, p.height);
  let best: AspectId | null = null;
  let bestD = 0.02;
  for (const a of ASPECTS) {
    const d = Math.abs(a.w / a.h - r);
    if (d < bestD) {
      bestD = d;
      best = a.id;
    }
  }
  return best;
}

/** The scale at which a source of this shape exactly covers the frame. 1 = fit. */
function coverOverFit(srcW: number, srcH: number, frameW: number, frameH: number): number {
  if (srcW <= 0 || srcH <= 0 || frameW <= 0 || frameH <= 0) return 1;
  const sx = frameW / srcW;
  const sy = frameH / srcH;
  const fit = Math.min(sx, sy);
  const cover = Math.max(sx, sy);
  return fit > 0 ? cover / fit : 1;
}

function sourceSize(p: Project, clip: Clip): { w: number; h: number } {
  const a = assetById(p, clip.assetId);
  let w = a && a.width > 0 ? a.width : p.width;
  let h = a && a.height > 0 ? a.height : p.height;
  if (clip.crop) {
    w *= Math.max(0.001, clip.crop.w);
    h *= Math.max(0.001, clip.crop.h);
  }
  if (clip.transform.rotate90 % 2 === 1) {
    const t = w;
    w = h;
    h = t;
  }
  return { w, h };
}

/**
 * Changes the output frame. Existing clips are re-fitted: a clip that exactly
 * filled the old frame exactly fills the new one, and a clip that was fitted
 * inside it stays fitted, so a 16:9 edit turned vertical does not suddenly
 * lose its subject off the side.
 *
 * `mode` decides what happens to clips that were neither: "keep" preserves how
 * far between fit and fill they sat, "fill" pushes everything to cover the
 * frame, "fit" pulls everything back to scale 1.
 */
export function fitProjectTo(
  p: Project,
  preset: FramePreset | { width: number; height: number },
  mode: "keep" | "fill" | "fit" = "keep",
): Project {
  const size =
    "aspect" in preset ? frameSizeFor(preset.aspect, preset.height) : {
      width: Math.max(2, Math.round(preset.width / 2) * 2),
      height: Math.max(2, Math.round(preset.height / 2) * 2),
    };
  if (size.width === p.width && size.height === p.height && mode === "keep") return p;

  const clips = p.clips.map((c) => {
    const { w, h } = sourceSize(p, c);
    const oldNeed = coverOverFit(w, h, p.width, p.height);
    const newNeed = coverOverFit(w, h, size.width, size.height);
    let scale: number;
    if (mode === "fill") scale = newNeed;
    else if (mode === "fit") scale = 1;
    else if (oldNeed <= 1.0001) scale = c.transform.scale;
    else {
      const u = clamp((c.transform.scale - 1) / (oldNeed - 1), 0, 4);
      scale = 1 + u * (newNeed - 1);
    }
    if (Math.abs(scale - c.transform.scale) < 1e-6) return c;
    return { ...c, transform: { ...c.transform, scale: Math.max(0.01, scale) } };
  });

  return normalize({ ...p, width: size.width, height: size.height, clips });
}

export function setFrameRate(p: Project, fps: number): Project {
  return { ...p, frameRate: clamp(Math.round(fps * 1000) / 1000, 1, 240) };
}

export function renameProject(p: Project, name: string): Project {
  return { ...p, name: name.trim() || "Untitled" };
}

export function setBackground(p: Project, background: string): Project {
  return { ...p, background };
}

export function setCaptionStyle(p: Project, patch: Partial<CaptionStyle>): Project {
  return { ...p, captionStyle: { ...p.captionStyle, ...patch } };
}

/* ---------------------------------------------------------------------------
   Statistics
--------------------------------------------------------------------------- */

export type ProjectStats = {
  assets: number;
  clips: number;
  videoClips: number;
  audioClips: number;
  tracks: number;
  overlays: number;
  captions: number;
  /** Seconds. */
  duration: number;
  /** Seconds of source media referenced, before speed changes. */
  mediaUsed: number;
  width: number;
  height: number;
  frameRate: number;
  frames: number;
  /** Pixels the exporter will have to push. A rough cost signal for the UI. */
  exportPixels: number;
  /** Bytes of source media held in memory. */
  sourceBytes: number;
};

export function projectStats(p: Project): ProjectStats {
  const kinds = new Map<string, TrackKind>();
  for (const t of p.tracks) kinds.set(t.id, t.kind);
  let video = 0;
  let audio = 0;
  let mediaUsed = 0;
  for (const c of p.clips) {
    if (kinds.get(c.trackId) === "audio") audio++;
    else video++;
    mediaUsed += Math.max(0, c.outPoint - c.inPoint);
  }
  const duration = projectDuration(p);
  const frames = Math.ceil(duration * (p.frameRate > 0 ? p.frameRate : 30));
  let sourceBytes = 0;
  for (const a of p.assets) sourceBytes += a.size > 0 ? a.size : 0;
  return {
    assets: p.assets.length,
    clips: p.clips.length,
    videoClips: video,
    audioClips: audio,
    tracks: p.tracks.length,
    overlays: p.overlays.length,
    captions: p.captions.length,
    duration,
    mediaUsed,
    width: p.width,
    height: p.height,
    frameRate: p.frameRate,
    frames,
    exportPixels: frames * p.width * p.height,
    sourceBytes,
  };
}

/** Total length each track reaches, for the ruler. */
export function trackEnds(p: Project): { trackId: string; end: number }[] {
  return p.tracks.map((t) => {
    const list = trackClips(p, t.id);
    return { trackId: t.id, end: list.length ? clipEnd(list[list.length - 1]) : 0 };
  });
}

export { migrateProject } from "./project.migrate";

/** True when there is nothing worth saving. */
export function isEmptyProject(p: Project): boolean {
  return p.clips.length === 0 && p.overlays.length === 0 && p.captions.length === 0;
}

/** Longest clip duration, used by the UI to size the zoom-to-fit button. */
export function longestClip(p: Project): number {
  let max = 0;
  for (const c of p.clips) max = Math.max(max, clipDuration(c));
  return max;
}
