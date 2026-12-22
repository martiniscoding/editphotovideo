/**
 * Reading a project back from whatever JSON was on disk.
 *
 * `migrateProject` takes anything at all — a file from an older build, a
 * hand-edited .epvproj, a half-written autosave, `null` — and returns a usable
 * Project. It never throws: the editor must open even when its saved state is
 * nonsense, so garbage is dropped field by field and the defaults in
 * `types.ts` fill the holes. Same spirit as `migrateDoc` in the photo editor.
 *
 * Re-exported from `project.ts`, which is where callers should import it.
 */
import {
  DEFAULT_CAPTION_STYLE,
  NEUTRAL_COLOR,
  NEUTRAL_TRANSFORM,
  emptyProject,
  newClip,
  uid,
  type Caption,
  type CaptionStyle,
  type Clip,
  type ClipAudioFx,
  type ColorAdjust,
  type Crop,
  type Easing,
  type Keyframe,
  type KeyframeTrack,
  type MediaAsset,
  type MediaKind,
  type Overlay,
  type Project,
  type Track,
  type Transform,
  type TransitionKind,
  type UserLut,
} from "./types";
import { normalize } from "./timeline";

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/* ---------------------------------------------------------------------------
   Migration

   Takes anything at all — a file from an older build, a hand-edited .epvproj,
   a half-written autosave — and returns a usable Project. It never throws;
   garbage is dropped, missing fields come from the defaults in types.ts.
--------------------------------------------------------------------------- */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null;

function num(v: unknown, fallback: number, lo = -Infinity, hi = Infinity): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return clamp(n, lo, hi);
}
const bool = (v: unknown, fallback = false) => (typeof v === "boolean" ? v : fallback);
const str = (v: unknown, fallback: string) => (typeof v === "string" ? v : fallback);

function oneOf<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return typeof v === "string" && (allowed as readonly string[]).indexOf(v) >= 0 ? (v as T) : fallback;
}

const KINDS: MediaKind[] = ["video", "audio", "image"];
const EASINGS: Easing[] = ["linear", "hold", "ease", "easeIn", "easeOut"];
const BLENDS = ["normal", "multiply", "screen", "overlay", "add", "difference"] as const;
const TRANSITIONS: TransitionKind[] = [
  "none", "crossfade", "dipToBlack", "dipToWhite", "wipeLeft", "wipeRight",
  "wipeUp", "wipeDown", "slideLeft", "slideRight", "circle", "blur", "whipPan",
];
const OVERLAY_ANIMS = ["none", "fade", "slideUp", "slideDown", "popIn", "typewriter"] as const;

function migrateAsset(raw: unknown): MediaAsset | null {
  if (!isObj(raw) || typeof raw.id !== "string") return null;
  const kind = oneOf(raw.kind, KINDS, "video");
  return {
    id: raw.id,
    kind,
    name: str(raw.name, "clip"),
    // Object URLs are session-scoped; a restored asset gets a fresh one.
    url: typeof raw.url === "string" && raw.url.indexOf("blob:") === 0 ? "" : str(raw.url, ""),
    size: num(raw.size, 0, 0),
    duration: num(raw.duration, 0, 0),
    width: Math.round(num(raw.width, 0, 0, 65536)),
    height: Math.round(num(raw.height, 0, 0, 65536)),
    frameRate: num(raw.frameRate, 0, 0, 1000),
    hasAudio: bool(raw.hasAudio, kind === "audio"),
    hasVideo: bool(raw.hasVideo, kind !== "audio"),
    sampleRate: num(raw.sampleRate, 0, 0),
    channels: Math.round(num(raw.channels, 0, 0, 32)),
    mime: str(raw.mime, ""),
    videoCodec: typeof raw.videoCodec === "string" ? raw.videoCodec : null,
    audioCodec: typeof raw.audioCodec === "string" ? raw.audioCodec : null,
    poster: null,
  };
}

function migrateTransform(raw: unknown): Transform {
  if (!isObj(raw)) return { ...NEUTRAL_TRANSFORM };
  const r = Math.round(num(raw.rotate90, 0, 0, 3));
  return {
    rotate90: (r === 1 || r === 2 || r === 3 ? r : 0) as 0 | 1 | 2 | 3,
    flipH: bool(raw.flipH),
    flipV: bool(raw.flipV),
    straighten: num(raw.straighten, 0, -45, 45),
    scale: num(raw.scale, 1, 0.01, 64),
    offsetX: num(raw.offsetX, 0, -8, 8),
    offsetY: num(raw.offsetY, 0, -8, 8),
  };
}

function migrateColor(raw: unknown): ColorAdjust {
  const out: ColorAdjust = { ...NEUTRAL_COLOR };
  if (!isObj(raw)) return out;
  const keys = Object.keys(NEUTRAL_COLOR) as (keyof ColorAdjust)[];
  for (const k of keys) {
    const lo = k === "hue" ? -180 : -100;
    out[k] = num(raw[k], NEUTRAL_COLOR[k], lo, k === "hue" ? 180 : 100);
  }
  return out;
}

function migrateCrop(raw: unknown): Crop | null {
  if (!isObj(raw)) return null;
  const w = num(raw.w, 1, 0.001, 1);
  const h = num(raw.h, 1, 0.001, 1);
  return {
    x: num(raw.x, 0, 0, 1 - w),
    y: num(raw.y, 0, 0, 1 - h),
    w,
    h,
  };
}

function migrateKeyframes(raw: unknown): KeyframeTrack[] {
  if (!Array.isArray(raw)) return [];
  const out: KeyframeTrack[] = [];
  for (const t of raw) {
    if (!isObj(t) || typeof t.key !== "string" || !Array.isArray(t.keys)) continue;
    const keys: Keyframe[] = [];
    for (const k of t.keys) {
      if (!isObj(k)) continue;
      const time = num(k.t, NaN);
      const value = num(k.value, NaN);
      if (!Number.isFinite(time) || !Number.isFinite(value)) continue;
      keys.push({ t: Math.max(0, time), value, ease: oneOf(k.ease, EASINGS, "linear") });
    }
    if (!keys.length) continue;
    keys.sort((a, b) => a.t - b.t);
    out.push({ key: t.key as KeyframeTrack["key"], keys });
  }
  return out;
}

function migrateClip(raw: unknown, trackIds: string[], assetIds: string[]): Clip | null {
  if (!isObj(raw) || typeof raw.assetId !== "string") return null;
  if (assetIds.indexOf(raw.assetId) < 0) return null;
  const trackId = typeof raw.trackId === "string" && trackIds.indexOf(raw.trackId) >= 0
    ? raw.trackId
    : trackIds[0];
  if (!trackId) return null;
  const base = newClip(raw.assetId, trackId);
  const inPoint = num(raw.inPoint, 0, 0);
  const outPoint = num(raw.outPoint, inPoint + 1, 0);
  if (outPoint <= inPoint) return null;
  const transitionRaw = isObj(raw.transition) ? raw.transition : null;
  return {
    ...base,
    id: typeof raw.id === "string" ? raw.id : base.id,
    name: str(raw.name, base.name),
    start: num(raw.start, 0, 0),
    inPoint,
    outPoint,
    speed: num(raw.speed, 1, 0.1, 8),
    reversed: bool(raw.reversed),
    crop: migrateCrop(raw.crop),
    transform: migrateTransform(raw.transform),
    color: migrateColor(raw.color),
    lutId: typeof raw.lutId === "string" ? raw.lutId : null,
    lutStrength: num(raw.lutStrength, 1, 0, 1),
    opacity: num(raw.opacity, 1, 0, 1),
    blend: oneOf(raw.blend, BLENDS, "normal"),
    volume: num(raw.volume, 1, 0, 4),
    muted: bool(raw.muted),
    fadeIn: num(raw.fadeIn, 0, 0),
    fadeOut: num(raw.fadeOut, 0, 0),
    audioFadeIn: num(raw.audioFadeIn, 0, 0),
    audioFadeOut: num(raw.audioFadeOut, 0, 0),
    transition: transitionRaw
      ? { kind: oneOf(transitionRaw.kind, TRANSITIONS, "crossfade"), duration: num(transitionRaw.duration, 0, 0, 30) }
      : null,
    fx: migrateClipFx(raw.fx),
    ramp: migrateRamp(raw.ramp),
    stabilise: migrateStabilisation(raw.stabilise),
    key: migrateKey(raw.key),
    backdrop: migrateBackdrop(raw.backdrop),
    keyframes: migrateKeyframes(raw.keyframes),
    locked: bool(raw.locked),
    hidden: bool(raw.hidden),
  };
}

/**
 * The mixer extras. Rebuilt field by field like everything else, and left
 * `undefined` when nothing was set, so a clip that never touched the audio
 * panel does not grow a bag of defaults on every save.
 */
/**
 * A speed ramp. Mirrors `speedRamp()` in `anim.ts`: sorted by time, speeds
 * clamped away from zero (a true zero never terminates the duration solve),
 * and fewer than two surviving points is not a ramp at all.
 */
function migrateRamp(v: unknown): Clip["ramp"] | undefined {
  if (!isObj(v) || !Array.isArray(v.points)) return undefined;
  const points = v.points
    .filter(isObj)
    .map((p) => ({
      t: num(p.t, 0, 0),
      speed: num(p.speed, 1, 0.02, 8),
      ease: oneOf(p.ease, EASINGS, "ease") as Easing,
    }))
    .sort((a, b) => a.t - b.t);
  return points.length >= 2 ? { points } : undefined;
}

/**
 * Stabilisation. The baked result is ~97 KB for a 30 s clip and costs 8-12
 * seconds of decoding to recompute, so it is persisted rather than thrown
 * away; `path` is kept too, because it is what lets the smoothness slider
 * re-derive corrections in a millisecond instead of re-analysing.
 */
/** The blurred/colour bed behind a reframed shot. */
function migrateBackdrop(v: unknown): Clip["backdrop"] {
  if (!isObj(v)) return undefined;
  const mode = v.mode === "blur" || v.mode === "colour" ? v.mode : "none";
  return {
    mode,
    blur: num(v.blur, 60, 0, 100),
    scale: num(v.scale, 1.08, 1, 3),
    dim: num(v.dim, 18, 0, 100),
    colour: typeof v.colour === "string" ? v.colour : "#000000",
  };
}

/** The chroma keyer's settings. Absent on a clip that never opened the panel. */
function migrateKey(v: unknown): Clip["key"] {
  if (!isObj(v)) return undefined;
  return {
    enabled: bool(v.enabled),
    color: typeof v.color === "string" ? v.color : "#00b000",
    similarity: num(v.similarity, 40, 0, 100),
    smoothness: num(v.smoothness, 20, 0, 100),
    spill: num(v.spill, 60, 0, 100),
    choke: num(v.choke, 0, -100, 100),
    softness: num(v.softness, 0, 0, 100),
    view: v.view === "matte" ? "matte" : "normal",
  };
}

function migrateStabilisation(v: unknown): Clip["stabilise"] {
  if (!isObj(v)) return undefined;
  const raw = isObj(v.result) ? v.result : null;
  let result: NonNullable<Clip["stabilise"]>["result"] = null;
  if (raw && Array.isArray(raw.frames) && Array.isArray(raw.path)) {
    const frames = raw.frames.filter(isObj).map((f) => ({
      t: num(f.t, 0, 0),
      dx: num(f.dx, 0),
      dy: num(f.dy, 0),
      rotation: num(f.rotation, 0),
      scale: num(f.scale, 1, 0.01, 100),
    }));
    const path = raw.path.filter(isObj).map((p) => ({
      t: num(p.t, 0, 0),
      tx: num(p.tx, 0),
      ty: num(p.ty, 0),
      rot: num(p.rot, 0),
      log: num(p.log, 0),
    }));
    // A result with no measured frames cannot correct anything; drop it so
    // the panel offers a fresh analysis rather than a dead "already done".
    if (frames.length > 0) {
      result = {
        frames,
        path,
        zoom: num(raw.zoom, 1, 1, 4),
        confidence: num(raw.confidence, 0, 0, 1),
        aspect: num(raw.aspect, 16 / 9, 0.01, 100),
        fps: num(raw.fps, 30, 1, 480),
      };
    }
  }
  return {
    enabled: bool(v.enabled),
    smoothness: num(v.smoothness, 50, 0, 100),
    maxZoom: num(v.maxZoom, 1.1, 1, 1.5),
    capZoom: typeof v.capZoom === "boolean" ? v.capZoom : true,
    result,
  };
}

function migrateClipFx(v: unknown): ClipAudioFx | undefined {
  if (!isObj(v)) return undefined;
  const fx: ClipAudioFx = {};
  if (typeof v.pan === "number") fx.pan = num(v.pan, 0, -1, 1);
  if (isObj(v.eq)) {
    fx.eq = {
      low: num(v.eq.low, 0, -24, 24),
      mid: num(v.eq.mid, 0, -24, 24),
      high: num(v.eq.high, 0, -24, 24),
    };
  }
  if (typeof v.denoise === "number") fx.denoise = num(v.denoise, 0, 0, 1);
  if (typeof v.normalize === "boolean") fx.normalize = v.normalize;
  if (typeof v.pitchPreserved === "boolean") fx.pitchPreserved = v.pitchPreserved;
  return Object.keys(fx).length > 0 ? fx : undefined;
}

function migrateTrack(raw: unknown, index: number): Track | null {
  if (!isObj(raw)) return null;
  const kind = oneOf(raw.kind, ["video", "audio"] as const, "video");
  return {
    id: typeof raw.id === "string" ? raw.id : `${kind[0]}${index + 1}`,
    kind,
    name: str(raw.name, `${kind === "video" ? "Video" : "Audio"} ${index + 1}`),
    muted: bool(raw.muted),
    hidden: bool(raw.hidden),
    locked: bool(raw.locked),
    volume: num(raw.volume, 1, 0, 4),
    height: Math.round(num(raw.height, kind === "video" ? 72 : 56, 32, 220)),
  };
}

/**
 * A motion-tracked path baked onto an overlay by `track.ts`. Dropping it here
 * would mean a mask that follows a face until the tab is reloaded and then
 * silently stops, which is worse than never offering the feature.
 */
function migrateOverlayPath(v: unknown): { t: number; x: number; y: number; scale: number }[] | undefined {
  if (!Array.isArray(v) || v.length === 0) return undefined;
  const out: { t: number; x: number; y: number; scale: number }[] = [];
  for (const p of v) {
    if (!isObj(p)) continue;
    if (typeof p.t !== "number" || !Number.isFinite(p.t)) continue;
    out.push({
      t: Math.max(0, p.t),
      x: num(p.x, 0.5, -4, 4),
      y: num(p.y, 0.5, -4, 4),
      scale: num(p.scale, 1, 0.01, 100),
    });
  }
  if (out.length === 0) return undefined;
  out.sort((a, b) => a.t - b.t);
  return out;
}

function migrateOverlayBase(raw: Obj) {
  const start = num(raw.start, 0, 0);
  const path = migrateOverlayPath(raw.path);
  return {
    ...(path ? { path } : {}),
    id: typeof raw.id === "string" ? raw.id : uid("o"),
    name: str(raw.name, "Overlay"),
    hidden: bool(raw.hidden),
    locked: bool(raw.locked),
    start,
    end: Math.max(start + 0.04, num(raw.end, start + 3, 0)),
    x: num(raw.x, 0.5, -4, 4),
    y: num(raw.y, 0.5, -4, 4),
    rotation: num(raw.rotation, 0, -360, 360),
    opacity: num(raw.opacity, 1, 0, 1),
    animateIn: oneOf(raw.animateIn, OVERLAY_ANIMS, "none"),
    animateOut: oneOf(raw.animateOut, OVERLAY_ANIMS, "none"),
    animateDuration: num(raw.animateDuration, 0.3, 0, 30),
  };
}

function migrateOverlay(raw: unknown, assetIds: string[]): Overlay | null {
  if (!isObj(raw)) return null;
  const base = migrateOverlayBase(raw);
  const kind = str(raw.kind, "text");
  if (kind === "shape") {
    return {
      ...base,
      kind: "shape",
      shape: oneOf(raw.shape, ["rect", "ellipse", "line", "arrow"] as const, "rect"),
      w: num(raw.w, 0.3, 0, 8),
      h: num(raw.h, 0.2, 0, 8),
      fill: typeof raw.fill === "string" ? raw.fill : null,
      stroke: typeof raw.stroke === "string" ? raw.stroke : null,
      strokeWidth: num(raw.strokeWidth, 0.004, 0, 1),
      radius: num(raw.radius, 0, 0, 1),
    };
  }
  if (kind === "image") {
    if (typeof raw.assetId !== "string" || assetIds.indexOf(raw.assetId) < 0) return null;
    return {
      ...base,
      kind: "image",
      assetId: raw.assetId,
      w: num(raw.w, 0.3, 0, 8),
      h: num(raw.h, 0.3, 0, 8),
    };
  }
  if (kind === "mask") {
    return {
      ...base,
      kind: "mask",
      mode: oneOf(raw.mode, ["blur", "pixelate", "black"] as const, "blur"),
      shape: oneOf(raw.shape, ["rect", "ellipse"] as const, "rect"),
      w: num(raw.w, 0.2, 0, 8),
      h: num(raw.h, 0.2, 0, 8),
      strength: num(raw.strength, 50, 0, 100),
    };
  }
  return {
    ...base,
    kind: "text",
    text: str(raw.text, ""),
    size: num(raw.size, 0.08, 0.001, 2),
    family: str(raw.family, "system-ui, sans-serif"),
    weight: Math.round(num(raw.weight, 700, 100, 900)),
    italic: bool(raw.italic),
    color: str(raw.color, "#ffffff"),
    align: oneOf(raw.align, ["left", "center", "right"] as const, "center"),
    lineHeight: num(raw.lineHeight, 1.2, 0.5, 4),
    letterSpacing: num(raw.letterSpacing, 0, -1, 2),
    background: typeof raw.background === "string" ? raw.background : null,
    padding: num(raw.padding, 0.02, 0, 1),
    radius: num(raw.radius, 0.01, 0, 1),
    shadow: bool(raw.shadow),
    outline: typeof raw.outline === "string" ? raw.outline : null,
    outlineWidth: num(raw.outlineWidth, 0.004, 0, 1),
  };
}

function migrateCaption(raw: unknown): Caption | null {
  if (!isObj(raw) || typeof raw.text !== "string") return null;
  const start = num(raw.start, 0, 0);
  return {
    id: typeof raw.id === "string" ? raw.id : uid("cap"),
    start,
    end: Math.max(start + 0.1, num(raw.end, start + 2, 0)),
    text: raw.text,
  };
}

function migrateLut(raw: unknown): UserLut | null {
  if (!isObj(raw) || typeof raw.id !== "string") return null;
  const size = Math.round(num(raw.size, 0, 2, 129));
  if (size < 2) return null;
  const want = size * size * size * 3;
  const src = raw.data;
  let data: Float32Array | null = null;
  if (src instanceof Float32Array) data = src;
  else if (Array.isArray(src)) data = Float32Array.from(src.map((v) => num(v, 0, 0, 1)));
  if (!data || data.length !== want) return null;
  return { id: raw.id, name: str(raw.name, "LUT"), size, data };
}

function migrateCaptionStyle(raw: unknown): CaptionStyle {
  if (!isObj(raw)) return { ...DEFAULT_CAPTION_STYLE };
  return {
    size: num(raw.size, DEFAULT_CAPTION_STYLE.size, 0.005, 1),
    family: str(raw.family, DEFAULT_CAPTION_STYLE.family),
    weight: Math.round(num(raw.weight, DEFAULT_CAPTION_STYLE.weight, 100, 900)),
    color: str(raw.color, DEFAULT_CAPTION_STYLE.color),
    background: typeof raw.background === "string" ? raw.background : null,
    outline: typeof raw.outline === "string" ? raw.outline : null,
    bottom: num(raw.bottom, DEFAULT_CAPTION_STYLE.bottom, 0, 1),
    align: oneOf(raw.align, ["left", "center", "right"] as const, "center"),
    maxWidth: num(raw.maxWidth, DEFAULT_CAPTION_STYLE.maxWidth, 0.1, 1),
  };
}

/** Never throws. Anything unrecognisable comes back as an empty project. */
export function migrateProject(raw: unknown): Project {
  try {
    if (!isObj(raw)) return emptyProject();
    const base = emptyProject(str(raw.name, "Untitled"));

    const assets: MediaAsset[] = [];
    if (Array.isArray(raw.assets)) {
      for (const a of raw.assets) {
        const asset = migrateAsset(a);
        if (asset) assets.push(asset);
      }
    }

    const tracks: Track[] = [];
    if (Array.isArray(raw.tracks)) {
      raw.tracks.forEach((t, i) => {
        const track = migrateTrack(t, i);
        if (track && !tracks.some((x) => x.id === track.id)) tracks.push(track);
      });
    }
    if (!tracks.length) tracks.push(...base.tracks);
    if (!tracks.some((t) => t.kind === "video")) tracks.unshift(base.tracks[0]);
    if (!tracks.some((t) => t.kind === "audio")) tracks.push(base.tracks[1]);

    const trackIds = tracks.map((t) => t.id);
    const assetIds = assets.map((a) => a.id);

    const clips: Clip[] = [];
    if (Array.isArray(raw.clips)) {
      for (const c of raw.clips) {
        const clip = migrateClip(c, trackIds, assetIds);
        if (clip && !clips.some((x) => x.id === clip.id)) clips.push(clip);
      }
    }

    const overlays: Overlay[] = [];
    if (Array.isArray(raw.overlays)) {
      for (const o of raw.overlays) {
        const overlay = migrateOverlay(o, assetIds);
        if (overlay) overlays.push(overlay);
      }
    }

    const captions: Caption[] = [];
    if (Array.isArray(raw.captions)) {
      for (const c of raw.captions) {
        const caption = migrateCaption(c);
        if (caption) captions.push(caption);
      }
    }

    const luts: UserLut[] = [];
    if (Array.isArray(raw.luts)) {
      for (const l of raw.luts) {
        const lut = migrateLut(l);
        if (lut) luts.push(lut);
      }
    }

    const width = Math.max(2, Math.round(num(raw.width, base.width, 2, 16384) / 2) * 2);
    const height = Math.max(2, Math.round(num(raw.height, base.height, 2, 16384) / 2) * 2);

    return normalize({
      version: 1,
      name: base.name,
      width,
      height,
      frameRate: num(raw.frameRate, base.frameRate, 1, 240),
      background: str(raw.background, base.background),
      assets,
      tracks,
      clips,
      overlays,
      captions: captions.sort((a, b) => a.start - b.start),
      captionStyle: migrateCaptionStyle(raw.captionStyle),
      luts,
      duration: 0,
    });
  } catch {
    // Migration must never take the editor down with it.
    return emptyProject();
  }
}
