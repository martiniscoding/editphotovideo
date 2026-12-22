/**
 * The video project model.
 *
 * Nothing here holds pixels or samples. A Project is a recipe: which assets,
 * laid out on which tracks, cropped and graded how. `gl/renderer.ts` turns a
 * Project plus decoded frames into pixels at any scale, so the preview you
 * scrub and the file you export come out of the same code path — the preview
 * is simply rendered at a smaller size.
 *
 * Every number that describes a rectangle on the frame is normalised (0..1 of
 * the source frame), so a crop survives a change of export resolution. Every
 * number that describes time is in seconds, as a float, on the project
 * timeline unless the field says otherwise.
 */

/* ---------------------------------------------------------------------------
   Media
--------------------------------------------------------------------------- */

export type MediaKind = "video" | "audio" | "image";

/**
 * A file the user opened. The bytes stay in a Blob on the device; `url` is an
 * object URL valid for the lifetime of the session only, so it is never
 * persisted.
 */
export type MediaAsset = {
  id: string;
  kind: MediaKind;
  name: string;
  /** Object URL over the underlying Blob. Session-scoped; never persisted. */
  url: string;
  /** Bytes, for the media panel. */
  size: number;
  /** Seconds. 0 for a still image until the user gives it one. */
  duration: number;
  /** Coded size in pixels, after any display-matrix rotation. 0 for audio. */
  width: number;
  height: number;
  /** Frames per second. 0 when it could not be determined. */
  frameRate: number;
  hasAudio: boolean;
  hasVideo: boolean;
  /** Audio sample rate in Hz, 0 when there is no audio. */
  sampleRate: number;
  channels: number;
  /** MIME of the original file, e.g. "video/mp4". */
  mime: string;
  /** WebCodecs codec strings, when known: "avc1.640028", "mp4a.40.2". */
  videoCodec: string | null;
  audioCodec: string | null;
  /** A small still, as an object URL, for the media bin and timeline. */
  poster: string | null;
};

/* ---------------------------------------------------------------------------
   Per-clip looks
--------------------------------------------------------------------------- */

/** Normalised crop rectangle in source-frame space: 0..1, origin top-left. */
export type Crop = { x: number; y: number; w: number; h: number };

export const FULL_CROP: Crop = { x: 0, y: 0, w: 1, h: 1 };

export type Transform = {
  /** Quarter turns clockwise. */
  rotate90: 0 | 1 | 2 | 3;
  flipH: boolean;
  flipV: boolean;
  /** Free rotation in degrees, -45..45, applied after the quarter turns. */
  straighten: number;
  /** Scale about the frame centre. 1 = fit. */
  scale: number;
  /** Pan, as a fraction of the output frame. */
  offsetX: number;
  offsetY: number;
};

export const NEUTRAL_TRANSFORM: Transform = {
  rotate90: 0,
  flipH: false,
  flipV: false,
  straighten: 0,
  scale: 1,
  offsetX: 0,
  offsetY: 0,
};

/**
 * Colour and detail. Every field is -100..100 and neutral at 0, except where
 * noted, so a reset is `{ ...NEUTRAL_COLOR }` and a slider's default is always
 * the centre of its track.
 */
export type ColorAdjust = {
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  saturation: number;
  vibrance: number;
  warmth: number;
  tint: number;
  hue: number; // -180..180
  /** 0..100. Unsharp mask, applied after any resample. */
  sharpen: number;
  /** 0..100. Spatial denoise; costs a lot at full resolution. */
  denoise: number;
  /** 0..100 */
  blur: number;
  vignette: number;
  grain: number;
  fade: number;
  grayscale: number;
  sepia: number;
};

export const NEUTRAL_COLOR: ColorAdjust = {
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  saturation: 0,
  vibrance: 0,
  warmth: 0,
  tint: 0,
  hue: 0,
  sharpen: 0,
  denoise: 0,
  blur: 0,
  vignette: 0,
  grain: 0,
  fade: 0,
  grayscale: 0,
  sepia: 0,
};

export type BlendMode =
  | "normal"
  | "multiply"
  | "screen"
  | "overlay"
  | "add"
  | "difference";

/* ---------------------------------------------------------------------------
   Keyframes

   A property is animated by giving it a list of keyframes sorted by `t`,
   measured in seconds from the start of the clip (not the timeline), so moving
   a clip never disturbs its animation. An empty list means "use the static
   value on the clip".
--------------------------------------------------------------------------- */

export type Easing = "linear" | "hold" | "ease" | "easeIn" | "easeOut";

export type Keyframe = { t: number; value: number; ease: Easing };

/** Keys of ColorAdjust and Transform that may be animated, plus opacity. */
export type AnimatableKey =
  | "opacity"
  | "volume"
  | `transform.${"scale" | "offsetX" | "offsetY" | "straighten"}`
  | `color.${keyof ColorAdjust}`
  | `crop.${"x" | "y" | "w" | "h"}`;

export type KeyframeTrack = { key: AnimatableKey; keys: Keyframe[] };

/* ---------------------------------------------------------------------------
   Transitions
--------------------------------------------------------------------------- */

export type TransitionKind =
  | "none"
  | "crossfade"
  | "dipToBlack"
  | "dipToWhite"
  | "wipeLeft"
  | "wipeRight"
  | "wipeUp"
  | "wipeDown"
  | "slideLeft"
  | "slideRight"
  | "circle"
  | "blur"
  | "whipPan";

/**
 * A transition sits at the head of a clip and overlaps the clip before it on
 * the same track by `duration` seconds.
 */
export type Transition = { kind: TransitionKind; duration: number };

/* ---------------------------------------------------------------------------
   Clips and tracks
--------------------------------------------------------------------------- */

/**
 * Mixer settings a clip carries beyond plain volume and fades.
 *
 * Structural rather than imported from `audio/graph.ts`, so the document model
 * stays free of the audio engine; `fxForClip` merges this over its defaults,
 * which is what makes the panel, the preview and the export agree.
 */
export type ClipAudioFx = {
  /** -1 hard left .. 1 hard right. */
  pan?: number;
  /** Shelf/peak gains in dB, -24..24, neutral at 0. */
  eq?: { low: number; mid: number; high: number };
  /** 0..1 spectral denoise strength. */
  denoise?: number;
  /** Normalise this clip to the project target before scheduling it. */
  normalize?: boolean;
  /** When speed != 1, keep the pitch instead of resampling. */
  pitchPreserved?: boolean;
};

export type Clip = {
  id: string;
  trackId: string;
  assetId: string;
  /** Shown in the timeline; defaults to the asset name. */
  name: string;

  /** Where the clip starts on the timeline, seconds. */
  start: number;
  /** In and out points inside the asset's own media time, seconds. */
  inPoint: number;
  outPoint: number;
  /** Playback rate. 0.1..8. The timeline length is (out-in)/speed. */
  speed: number;
  reversed: boolean;

  crop: Crop | null;
  transform: Transform;
  color: ColorAdjust;
  /** Id into Project.luts, or a built-in look id. */
  lutId: string | null;
  /** 0..1 */
  lutStrength: number;

  opacity: number; // 0..1
  blend: BlendMode;

  /** Linear gain, 0..4. 1 = unchanged. */
  volume: number;
  muted: boolean;
  /** Seconds. Video fade from/to black at the clip edges. */
  fadeIn: number;
  fadeOut: number;
  audioFadeIn: number;
  audioFadeOut: number;

  /** Overlaps the previous clip on this track. */
  transition: Transition | null;

  /** Optional mixer extras; absent means "the defaults". */
  fx?: ClipAudioFx;

  /**
   * The blurred bed drawn behind a shot that does not fill the frame — the
   * signature vertical-video treatment. Structural, like the fields below.
   */
  backdrop?: {
    mode: "none" | "blur" | "colour";
    blur: number;
    scale: number;
    dim: number;
    colour: string;
  };

  /**
   * Chroma key (green screen). Written structurally for the same reason as
   * the fields below: `gl/keyer.ts` sits above this file.
   */
  key?: {
    enabled: boolean;
    color: string;
    similarity: number;
    smoothness: number;
    spill: number;
    choke: number;
    softness: number;
    view: "normal" | "matte";
  };

  /**
   * Stabilisation settings and the baked analysis. Absent means never
   * analysed. Written out structurally because `stabilise.ts` imports this
   * file, so importing its types back here would be a cycle.
   */
  stabilise?: {
    enabled: boolean;
    smoothness: number;
    maxZoom: number;
    capZoom?: boolean;
    result: {
      frames: { t: number; dx: number; dy: number; rotation: number; scale: number }[];
      zoom: number;
      confidence: number;
      path: { t: number; tx: number; ty: number; rot: number; log: number }[];
      aspect: number;
      fps: number;
    } | null;
  } | null;

  /**
   * An optional speed curve over the clip, in clip-local output seconds.
   * `speed` above stays the clip's base rate; each point multiplies it.
   * The maths lives in `anim.ts`, which cannot be imported here without a
   * cycle, so the shape is written out structurally.
   */
  ramp?: { points: { t: number; speed: number; ease: Easing }[] };

  keyframes: KeyframeTrack[];
  locked: boolean;
  hidden: boolean;
};

export type TrackKind = "video" | "audio";

export type Track = {
  id: string;
  kind: TrackKind;
  name: string;
  /** Higher index = drawn on top, for video tracks. */
  muted: boolean;
  hidden: boolean;
  locked: boolean;
  /** 0..4, multiplies every clip on the track. */
  volume: number;
  /** Pixel height in the timeline UI. */
  height: number;
};

/* ---------------------------------------------------------------------------
   Overlays: text, shapes, images, captions

   Overlays live on the project rather than on a clip, so they can span a cut.
   Their geometry is normalised to the output frame.
--------------------------------------------------------------------------- */

export type OverlayAnimation =
  | "none"
  | "fade"
  | "slideUp"
  | "slideDown"
  | "popIn"
  | "typewriter";

type OverlayBase = {
  id: string;
  name: string;
  hidden: boolean;
  locked: boolean;
  /** Timeline seconds. */
  start: number;
  end: number;
  /** Centre, normalised to the output frame. */
  x: number;
  y: number;
  rotation: number; // degrees
  opacity: number; // 0..1
  animateIn: OverlayAnimation;
  animateOut: OverlayAnimation;
  /** Seconds each animation runs for. */
  animateDuration: number;
};

export type TextOverlay = OverlayBase & {
  kind: "text";
  text: string;
  /** Height of one line as a fraction of the output frame height. */
  size: number;
  family: string;
  weight: number;
  italic: boolean;
  color: string;
  align: "left" | "center" | "right";
  lineHeight: number;
  letterSpacing: number; // em
  background: string | null;
  padding: number; // fraction of frame height
  radius: number; // fraction of frame height
  shadow: boolean;
  outline: string | null;
  outlineWidth: number; // fraction of frame height
};

export type ShapeOverlay = OverlayBase & {
  kind: "shape";
  shape: "rect" | "ellipse" | "line" | "arrow";
  /** Size as a fraction of the output frame. */
  w: number;
  h: number;
  fill: string | null;
  stroke: string | null;
  strokeWidth: number; // fraction of frame height
  radius: number;
};

export type ImageOverlay = OverlayBase & {
  kind: "image";
  assetId: string;
  w: number;
  h: number;
};

/** A blur or pixelate patch that follows nothing — useful for a plate or a face. */
export type MaskOverlay = OverlayBase & {
  kind: "mask";
  mode: "blur" | "pixelate" | "black";
  shape: "rect" | "ellipse";
  w: number;
  h: number;
  /** 0..100 */
  strength: number;
};

export type Overlay = TextOverlay | ShapeOverlay | ImageOverlay | MaskOverlay;

/** One subtitle line. Burned in at export, or saved as .srt/.vtt. */
export type Caption = { id: string; start: number; end: number; text: string };

export type CaptionStyle = {
  size: number; // fraction of frame height
  family: string;
  weight: number;
  color: string;
  background: string | null;
  outline: string | null;
  /** Distance of the baseline from the bottom, as a fraction of frame height. */
  bottom: number;
  align: "left" | "center" | "right";
  maxWidth: number; // fraction of frame width
};

/* ---------------------------------------------------------------------------
   The project
--------------------------------------------------------------------------- */

export type UserLut = {
  id: string;
  name: string;
  /** Cube edge length. */
  size: number;
  /** size^3 * 3 floats, 0..1, in r-fastest order. */
  data: Float32Array;
};

export type Project = {
  version: 1;
  name: string;
  /** Output frame size in pixels. */
  width: number;
  height: number;
  /** Output frame rate. */
  frameRate: number;
  /** Colour painted where no clip covers the frame. */
  background: string;
  assets: MediaAsset[];
  tracks: Track[];
  clips: Clip[];
  overlays: Overlay[];
  captions: Caption[];
  captionStyle: CaptionStyle;
  luts: UserLut[];
  /** Seconds. Derived from the clips, cached here for the ruler. */
  duration: number;
};

/* ---------------------------------------------------------------------------
   Export
--------------------------------------------------------------------------- */

export type VideoCodecId = "avc" | "hevc" | "vp9" | "av1";
export type AudioCodecId = "aac" | "opus";
export type ContainerId = "mp4" | "webm";

/**
 * How the exporter should spend bits. "quality" lets the encoder pick a
 * bitrate to hit a visual target; "bitrate" pins it.
 */
export type RateControl = "quality" | "bitrate";

/**
 * Resampling kernel used when the output is a different size from the source.
 * "lanczos" is the quality default; "bicubic" is cheaper; "none" lets the GPU
 * do a plain bilinear stretch.
 */
export type ScaleKernel = "none" | "bicubic" | "lanczos";

/**
 * The "make it look better" pass. Everything here is optional polish applied
 * after scaling and before encoding.
 */
export type Enhance = {
  /** 0..100. Unsharp mask tuned for the scale factor. */
  sharpen: number;
  /** 0..100. Edge-preserving spatial denoise. */
  denoise: number;
  /** 0..100. Lifts blocking left by a low-bitrate source. */
  deblock: number;
  /** 0..100. Local contrast / clarity. */
  clarity: number;
  /** 0..100. Pulls colour back after a soft source. */
  saturation: number;
  /** Add fine grain back after denoise so the result does not look plastic. */
  grain: number;
  /** Dither to 8-bit after the float pipeline; kills banding in gradients. */
  dither: boolean;
};

export const NEUTRAL_ENHANCE: Enhance = {
  sharpen: 0,
  denoise: 0,
  deblock: 0,
  clarity: 0,
  saturation: 0,
  grain: 0,
  dither: true,
};

export type ExportSettings = {
  container: ContainerId;
  videoCodec: VideoCodecId;
  audioCodec: AudioCodecId;
  width: number;
  height: number;
  frameRate: number;
  rateControl: RateControl;
  /** 1..100, used when rateControl is "quality". */
  quality: number;
  /** Bits per second, used when rateControl is "bitrate". */
  bitrate: number;
  /** Seconds between keyframes. */
  keyframeInterval: number;
  audioBitrate: number;
  sampleRate: number;
  channels: 1 | 2;
  includeAudio: boolean;
  scaleKernel: ScaleKernel;
  enhance: Enhance;
  /** Burn the project's captions into the picture. */
  burnCaptions: boolean;
  /** Name of the downloaded file, without the extension. */
  fileName: string;
};

export type ExportStage =
  | "preparing"
  | "video"
  | "audio"
  | "muxing"
  | "done"
  | "cancelled"
  | "failed";

export type ExportProgress = {
  stage: ExportStage;
  /** 0..1 across the whole job. */
  progress: number;
  /** Frames written so far, and the total expected. */
  frame: number;
  frames: number;
  /** Seconds of wall clock remaining, or null while it is still settling. */
  eta: number | null;
  /** Bytes written so far. */
  bytes: number;
  message: string;
};

export type ExportResult = {
  blob: Blob;
  fileName: string;
  width: number;
  height: number;
  duration: number;
  /** How long the export took, in seconds. */
  elapsed: number;
};

/* ---------------------------------------------------------------------------
   Editor state that is not part of the document
--------------------------------------------------------------------------- */

export type VideoTool =
  | "select"
  | "crop"
  | "text"
  | "shape"
  | "mask"
  | "captions";

/** What the engine found it can do in this browser. */
export type Capabilities = {
  webCodecs: boolean;
  webgl2: boolean;
  mediaRecorder: boolean;
  offscreenCanvas: boolean;
  /** Codec strings the VideoEncoder accepted. */
  encodeVideo: VideoCodecId[];
  encodeAudio: AudioCodecId[];
  decodeVideo: VideoCodecId[];
  /** True when the only export path is MediaRecorder (realtime, WebM). */
  fallbackOnly: boolean;
};

/* ---------------------------------------------------------------------------
   Defaults
--------------------------------------------------------------------------- */

export const DEFAULT_CAPTION_STYLE: CaptionStyle = {
  size: 0.055,
  family: "system-ui, sans-serif",
  weight: 700,
  color: "#ffffff",
  background: "rgba(0,0,0,0.55)",
  outline: null,
  bottom: 0.08,
  align: "center",
  maxWidth: 0.86,
};

export function uid(prefix = "x"): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}${Date.now().toString(36).slice(-4)}`;
}

export function emptyProject(name = "Untitled"): Project {
  const video: Track = {
    id: "v1",
    kind: "video",
    name: "Video 1",
    muted: false,
    hidden: false,
    locked: false,
    volume: 1,
    height: 72,
  };
  const audio: Track = {
    id: "a1",
    kind: "audio",
    name: "Audio 1",
    muted: false,
    hidden: false,
    locked: false,
    volume: 1,
    height: 56,
  };
  return {
    version: 1,
    name,
    width: 1920,
    height: 1080,
    frameRate: 30,
    background: "#000000",
    assets: [],
    tracks: [video, audio],
    clips: [],
    overlays: [],
    captions: [],
    captionStyle: { ...DEFAULT_CAPTION_STYLE },
    luts: [],
    duration: 0,
  };
}

export function newClip(assetId: string, trackId: string, patch: Partial<Clip> = {}): Clip {
  return {
    id: uid("c"),
    trackId,
    assetId,
    name: "Clip",
    start: 0,
    inPoint: 0,
    outPoint: 0,
    speed: 1,
    reversed: false,
    crop: null,
    transform: { ...NEUTRAL_TRANSFORM },
    color: { ...NEUTRAL_COLOR },
    lutId: null,
    lutStrength: 1,
    opacity: 1,
    blend: "normal",
    volume: 1,
    muted: false,
    fadeIn: 0,
    fadeOut: 0,
    audioFadeIn: 0,
    audioFadeOut: 0,
    transition: null,
    keyframes: [],
    locked: false,
    hidden: false,
    ...patch,
  };
}

/** Length of a clip on the timeline, in seconds. */
export function clipDuration(c: Clip): number {
  return Math.max(0, (c.outPoint - c.inPoint) / Math.max(0.01, c.speed));
}

/** Timeline second -> media second inside the clip's asset. */
export function clipMediaTime(c: Clip, t: number): number {
  const local = (t - c.start) * c.speed;
  return c.reversed ? c.outPoint - local : c.inPoint + local;
}

export function clipEnd(c: Clip): number {
  return c.start + clipDuration(c);
}

export function projectDuration(p: Project): number {
  let end = 0;
  for (const c of p.clips) end = Math.max(end, clipEnd(c));
  for (const o of p.overlays) end = Math.max(end, o.end);
  for (const c of p.captions) end = Math.max(end, c.end);
  return end;
}
