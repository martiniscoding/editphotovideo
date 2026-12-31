/**
 * What this browser can do, and how many bits to spend.
 *
 * Feature detection lives next door in `quality-caps.ts` and is re-exported
 * from here, so callers have one import for "what can this browser do and
 * what should I ask it for".
 *
 * The job of this file is the bitrate model. An export looks good or bad almost
 * entirely because of the number that comes out of `bitrateFor`, and a
 * hand-waved "8 Mbps for 1080p" is wrong the moment somebody exports 4K60 or
 * picks AV1. So the model is written out with its constants and the reasoning
 * behind each one, below. It is a bits-per-pixel-per-frame model with three
 * corrections: codec efficiency, sub-linear frame rate, and a motion
 * allowance.
 *
 * The enhance recipes are the honest part of "export at better quality than
 * the source". There is no model inventing detail here. What there is: a
 * proper resampling kernel instead of bilinear, deblocking and denoise sized
 * to how compressed the source evidently was, unsharp masking sized to the
 * upscale factor, a little grain so denoised skin does not go waxy, and
 * dithering so the 8-bit output does not band. That genuinely makes a
 * low-bitrate phone clip look better. It does not make it 4K footage, and the
 * hints say so.
 */

import {
  NEUTRAL_ENHANCE,
  projectDuration,
  type AudioCodecId,
  type Capabilities,
  type Enhance,
  type ExportSettings,
  type Project,
  type VideoCodecId,
} from "./types";

export { capabilities, resetCapabilities } from "./quality-caps";

/* ---------------------------------------------------------------------------
   The bitrate model

   bitrate = pixels * fps^0.75/30^0.75 * bpp(quality) * codecFactor * motion

   BPP_REF = 0.13 bits per pixel per frame, at QUALITY_REF = 60, H.264.
     Anchored on the figure every streaming service converges on: 1080p30
     H.264 looks right at about 8 Mbps.  1920*1080*30 = 62.2 Mpx/s, and
     8e6 / 62.2e6 = 0.129 bits per pixel per frame.  Everything else in the
     model is a correction to that one measured point.

   QUALITY_OCTAVE = 18
     The quality slider is exponential, because perceived quality is roughly
     logarithmic in bitrate: every 18 points doubles the bits.  That puts
     q=20 at ~1.7 Mbps for 1080p30 (a small, obviously compressed web file),
     q=60 at 8 Mbps (the reference), and q=100 at ~38 Mbps (visually
     transparent for all but the most punishing content).  A linear slider
     would waste its whole top half on differences nobody can see.

   CODEC_FACTOR — bits needed relative to H.264 for the same look.
     avc 1.00, vp9 0.72, hevc 0.65, av1 0.58.
     These are deliberately more conservative than the headline "50% better
     than H.264" claims for HEVC and AV1.  Those numbers come from slow
     software encoders at high presets; what a browser actually reaches for
     is a hardware encoder or a realtime software one, and those give up a
     good chunk of the theoretical gain.  Under-claiming costs a few
     megabytes; over-claiming costs visible artefacts.

   FPS_EXPONENT = 0.75
     Doubling the frame rate does not double the bits needed: consecutive
     frames are more similar at 60 fps than at 30, so the residuals are
     smaller.  0.75 reproduces the usual recommendation of ~12 Mbps for
     1080p60 against 8 for 1080p30 (8 * 2^0.75 = 13.5, close enough given
     the 1.15 motion allowance sits on top of the 30 fps figure too).

   MOTION_ALLOWANCE = 1.15
     15% of headroom.  The model is tuned on average content; a handheld pan
     across foliage, or any source that still carries film grain, blows
     straight through an average-content budget and the failure mode is
     smeared, blocky motion.  Spending 15% more to avoid that is the right
     trade for an export you only make once.

   The result is clamped to [MIN_BITRATE, MAX_BITRATE].  The ceiling is not
   arithmetic: browser encoders become unstable, and some outright refuse to
   configure, somewhere above 200 Mbps.
--------------------------------------------------------------------------- */

export const BPP_REF = 0.13;
export const QUALITY_REF = 60;
export const QUALITY_OCTAVE = 18;
export const FPS_EXPONENT = 0.75;
export const MOTION_ALLOWANCE = 1.15;
export const MIN_BITRATE = 150_000;
export const MAX_BITRATE = 200_000_000;

export const CODEC_FACTOR: Record<VideoCodecId, number> = {
  avc: 1.0,
  vp9: 0.72,
  hevc: 0.65,
  av1: 0.58,
};

export function bitrateFor(
  width: number,
  height: number,
  fps: number,
  quality: number,
  codec: VideoCodecId,
): number {
  const px = Math.max(1, Math.round(width) * Math.round(height));
  const rate = Math.max(1, fps);
  const q = Math.min(100, Math.max(1, quality));

  const bpp = BPP_REF * Math.pow(2, (q - QUALITY_REF) / QUALITY_OCTAVE);
  const fpsFactor = Math.pow(rate / 30, FPS_EXPONENT);
  const bits = px * 30 * fpsFactor * bpp * CODEC_FACTOR[codec] * MOTION_ALLOWANCE;

  return Math.round(Math.min(MAX_BITRATE, Math.max(MIN_BITRATE, bits)));
}

/**
 * Audio is cheap enough that there is no model, only a table. AAC-LC needs
 * more bits than Opus for the same result at every rate anybody uses.
 */
export function audioBitrateFor(codec: AudioCodecId, channels: 1 | 2, quality: number): number {
  const stereo = channels === 2;
  const base = codec === "opus" ? (stereo ? 128_000 : 80_000) : (stereo ? 192_000 : 112_000);
  if (quality >= 85) return Math.round(base * 1.35);
  if (quality <= 30) return Math.round(base * 0.55);
  return base;
}

/* ---------------------------------------------------------------------------
   The enhance recipes
--------------------------------------------------------------------------- */

function clamp(n: number, lo: number, hi: number): number {
  return n < lo ? lo : n > hi ? hi : n;
}

/** Linear map with clamping, written out because it appears six times below. */
function ramp(x: number, x0: number, x1: number, y0: number, y1: number): number {
  if (x1 === x0) return y0;
  const t = clamp((x - x0) / (x1 - x0), 0, 1);
  return y0 + (y1 - y0) * t;
}

/**
 * Work out a clean-up recipe from the evidence we have: how many bits per
 * pixel the source was given, and how far we are stretching it.
 *
 * `sourceBitrate` is bits per second of the source's *video* track; pass 0
 * when it is unknown and we assume a middling 0.08 bpp rather than guessing
 * that the source was terrible.
 */
export function enhanceFor(
  sourceW: number,
  sourceH: number,
  targetW: number,
  targetH: number,
  sourceBitrate: number,
): Enhance {
  const srcPx = Math.max(1, sourceW * sourceH);
  const dstPx = Math.max(1, targetW * targetH);
  // Assume 30 fps for the bpp estimate; the point is the order of magnitude,
  // and nothing downstream changes if the source was 24 or 25.
  const bpp = sourceBitrate > 0 ? sourceBitrate / (srcPx * 30) : 0.08;
  /** Linear scale factor, 2 when going 1080p -> 4K. */
  const upscale = Math.sqrt(dstPx / srcPx);

  // 0.09 bpp is a well-encoded source; 0.02 bpp is a heavily re-compressed
  // social-media re-upload, where blocking is the dominant artefact.
  const deblock = Math.round(ramp(bpp, 0.09, 0.02, 0, 85));
  // Denoise trails deblock: mosquito noise and blocking come from the same
  // place, but denoise costs real detail so it is held back.
  const denoise = Math.round(deblock * 0.65);
  // Sharpening scales with the upscale factor, because a resampler always
  // costs some acutance and the bigger the stretch the more it costs. A
  // same-size export still gets a touch, to undo the encoder's own softening.
  const sharpen = Math.round(clamp(12 + 34 * Math.log2(Math.max(1, upscale)), 0, 72));
  // Local contrast reads as "detail" far more cheaply than sharpening does,
  // and unlike sharpening it does not ring on edges.
  const clarity = Math.round(clamp(8 + 18 * (upscale - 1) + ramp(bpp, 0.09, 0.03, 0, 10), 0, 36));
  // Heavy denoise leaves skin looking like plastic. Putting a little fine
  // grain back is what every restoration workflow does, and it is also what
  // makes the encoder's own dithering of flat areas less visible.
  const grain = denoise > 28 ? Math.round(clamp(denoise * 0.22, 0, 16)) : 0;
  // Low-bitrate encodes desaturate as chroma gets thrown away first.
  const saturation = Math.round(ramp(bpp, 0.09, 0.03, 0, 9));

  return {
    sharpen,
    denoise,
    deblock,
    clarity,
    saturation,
    grain,
    // Always on. The pipeline is float; the output is 8-bit; without dither
    // every sky and every fade to black bands, and it costs nothing.
    dither: true,
  };
}

export type EnhancePreset = {
  id: string;
  label: string;
  hint: string;
  value: Enhance;
};

export const ENHANCE_PRESETS: EnhancePreset[] = [
  {
    id: "off",
    label: "Off",
    hint: "Scale and encode, nothing else. Fastest, and the right choice when the source is already clean.",
    value: { ...NEUTRAL_ENHANCE },
  },
  {
    id: "light",
    label: "Light clean-up",
    hint: "A little sharpening and dithering. Safe on anything; you will notice it most on gradients and text.",
    value: { sharpen: 18, denoise: 0, deblock: 10, clarity: 10, saturation: 0, grain: 0, dither: true },
  },
  {
    id: "rescue",
    label: "Rescue a low-quality video",
    hint: "Strong deblock and denoise for a re-compressed clip, with grain added back so faces do not go waxy. Hides compression; it cannot recover detail that was thrown away.",
    value: { sharpen: 34, denoise: 45, deblock: 70, clarity: 22, saturation: 7, grain: 10, dither: true },
  },
  {
    id: "upscale4k",
    label: "Upscale to 4K",
    hint: "Lanczos resampling plus sharpening sized to the stretch. A good resampler, not an AI model — it will look sharper than a plain stretch, not like it was shot in 4K.",
    value: { sharpen: 46, denoise: 12, deblock: 18, clarity: 24, saturation: 2, grain: 4, dither: true },
  },
  {
    id: "restore",
    label: "Restore an old clip",
    hint: "Heavy noise reduction, lifted local contrast and colour, with grain retained. Slow, and worth it on camcorder or VHS transfers.",
    value: { sharpen: 30, denoise: 60, deblock: 55, clarity: 30, saturation: 12, grain: 14, dither: true },
  },
];

/* ---------------------------------------------------------------------------
   Settings
--------------------------------------------------------------------------- */

function evenDim(n: number): number {
  // Every codec here wants even dimensions for 4:2:0 chroma; an odd width is
  // either rejected or silently cropped.
  const v = Math.max(2, Math.round(n));
  return v % 2 === 0 ? v : v + 1;
}

function sanitizeFileName(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|]+/g, " ").trim();
  return cleaned.length > 0 ? cleaned.slice(0, 80) : "export";
}

/**
 * A sensible starting point: the project's own size and rate, the best codec
 * this browser will encode, and a quality that is visibly good without being
 * silly. Nothing here is a guess the user cannot see and change.
 */
export function recommendedSettings(project: Project, caps: Capabilities): ExportSettings {
  const prefer: VideoCodecId[] = ["avc", "hevc", "vp9", "av1"];
  const videoCodec =
    prefer.find((c) => caps.encodeVideo.includes(c)) ?? caps.encodeVideo[0] ?? "avc";
  const container = videoCodec === "vp9" || videoCodec === "av1" ? "webm" : "mp4";
  const audioCodec: AudioCodecId =
    container === "webm"
      ? caps.encodeAudio.includes("opus")
        ? "opus"
        : "aac"
      : caps.encodeAudio.includes("aac")
        ? "aac"
        : "opus";

  const width = evenDim(project.width || 1920);
  const height = evenDim(project.height || 1080);
  const frameRate = project.frameRate > 0 ? project.frameRate : 30;
  const quality = 62;
  const hasAudio = project.assets.some((a) => a.hasAudio);

  return {
    container,
    videoCodec,
    audioCodec,
    width,
    height,
    frameRate,
    rateControl: "quality",
    quality,
    bitrate: bitrateFor(width, height, frameRate, quality, videoCodec),
    // Two seconds: short enough to scrub comfortably, long enough that
    // keyframes are not eating a tenth of the file.
    keyframeInterval: 2,
    audioBitrate: audioBitrateFor(audioCodec, 2, quality),
    sampleRate: 48000,
    channels: 2,
    includeAudio: hasAudio,
    scaleKernel: "lanczos",
    enhance: { ...NEUTRAL_ENHANCE },
    burnCaptions: project.captions.length > 0,
    fileName: sanitizeFileName(project.name || "export"),
  };
}

/** Recompute the derived bitrate after a size, rate, codec or quality change. */
export function withDerivedBitrate(s: ExportSettings): ExportSettings {
  if (s.rateControl === "bitrate") return s;
  return {
    ...s,
    bitrate: bitrateFor(s.width, s.height, s.frameRate, s.quality, s.videoCodec),
    audioBitrate: audioBitrateFor(s.audioCodec, s.channels, s.quality),
  };
}

/* ---------------------------------------------------------------------------
   Presets
--------------------------------------------------------------------------- */

export type ExportPreset = {
  id: string;
  label: string;
  hint: string;
  apply(s: ExportSettings, p: Project): ExportSettings;
};

/** Fit (w,h) inside a box without changing the aspect ratio. */
function fitInside(w: number, h: number, boxW: number, boxH: number): { w: number; h: number } {
  const k = Math.min(boxW / Math.max(1, w), boxH / Math.max(1, h));
  return { w: evenDim(w * k), h: evenDim(h * k) };
}

/** Fill a box, cropping is the renderer's problem — we only set the frame. */
function frameOf(p: Project): { w: number; h: number } {
  return { w: evenDim(p.width || 1920), h: evenDim(p.height || 1080) };
}

export const EXPORT_PRESETS: ExportPreset[] = [
  {
    id: "source",
    label: "Same as source",
    hint: "The project's own size and frame rate at a good bitrate. Roughly the size of the files you put in.",
    apply: (s, p) => {
      const f = frameOf(p);
      return withDerivedBitrate({
        ...s,
        width: f.w,
        height: f.h,
        frameRate: p.frameRate > 0 ? p.frameRate : 30,
        quality: 62,
        rateControl: "quality",
        scaleKernel: "lanczos",
        enhance: { ...NEUTRAL_ENHANCE },
      });
    },
  },
  {
    id: "web",
    label: "Web — small file",
    hint: "1080p at a low bitrate. Small enough to email or post; soft on fast motion. Quickest export here.",
    apply: (s, p) => {
      const f = frameOf(p);
      const fit = fitInside(f.w, f.h, 1920, 1080);
      return withDerivedBitrate({
        ...s,
        width: fit.w,
        height: fit.h,
        frameRate: Math.min(30, p.frameRate > 0 ? p.frameRate : 30),
        quality: 34,
        rateControl: "quality",
        scaleKernel: "bicubic",
        enhance: { ...NEUTRAL_ENHANCE },
        audioBitrate: 128_000,
      });
    },
  },
  {
    id: "high",
    label: "High quality",
    hint: "The default for anything you care about. Maybe 3-4x the file size of the web preset, and it holds up on a big screen.",
    apply: (s, p) => {
      const f = frameOf(p);
      return withDerivedBitrate({
        ...s,
        width: f.w,
        height: f.h,
        frameRate: p.frameRate > 0 ? p.frameRate : 30,
        quality: 72,
        rateControl: "quality",
        scaleKernel: "lanczos",
        enhance: ENHANCE_PRESETS[1].value,
      });
    },
  },
  {
    id: "max",
    label: "Maximum quality",
    hint: "Near-lossless, keyframes every second. Very large files — think a gigabyte per five minutes of 1080p — and slow. For an archive or a re-edit, not for sharing.",
    apply: (s, p) => {
      const f = frameOf(p);
      return withDerivedBitrate({
        ...s,
        width: f.w,
        height: f.h,
        frameRate: p.frameRate > 0 ? p.frameRate : 30,
        quality: 100,
        rateControl: "quality",
        keyframeInterval: 1,
        scaleKernel: "lanczos",
        enhance: ENHANCE_PRESETS[1].value,
        audioBitrate: 256_000,
      });
    },
  },
  {
    id: "upscale4k",
    label: "4K upscale",
    hint: "3840x2160 with sharpening tuned to the stretch. Files get large and the export takes about four times as long as 1080p. Honest warning: this is high-quality resampling, not invented detail.",
    apply: (s, p) => {
      const f = frameOf(p);
      const fit = fitInside(f.w, f.h, 3840, 2160);
      return withDerivedBitrate({
        ...s,
        width: fit.w,
        height: fit.h,
        frameRate: p.frameRate > 0 ? p.frameRate : 30,
        quality: 70,
        rateControl: "quality",
        scaleKernel: "lanczos",
        enhance: enhanceFor(f.w, f.h, fit.w, fit.h, 0),
      });
    },
  },
  {
    id: "vertical",
    label: "Vertical 1080x1920 for social",
    hint: "Portrait frame for Reels, Shorts and TikTok. Landscape footage is pillarboxed unless you crop the clips first.",
    apply: (s) =>
      withDerivedBitrate({
        ...s,
        width: 1080,
        height: 1920,
        frameRate: 30,
        quality: 62,
        rateControl: "quality",
        scaleKernel: "lanczos",
      }),
  },
  {
    id: "square",
    label: "Square 1080",
    hint: "1080x1080 for a feed post. Same caveat about cropping as the vertical preset.",
    apply: (s) =>
      withDerivedBitrate({
        ...s,
        width: 1080,
        height: 1080,
        frameRate: 30,
        quality: 60,
        rateControl: "quality",
        scaleKernel: "lanczos",
      }),
  },
  {
    id: "gifish",
    label: "GIF-ish small MP4",
    hint: "480p, 15 fps, no audio — a few hundred kilobytes for a short clip, and it plays everywhere a GIF would while looking far better.",
    apply: (s, p) => {
      const f = frameOf(p);
      const fit = fitInside(f.w, f.h, 854, 480);
      return withDerivedBitrate({
        ...s,
        container: "mp4",
        videoCodec: "avc",
        width: fit.w,
        height: fit.h,
        frameRate: 15,
        quality: 38,
        rateControl: "quality",
        keyframeInterval: 2,
        includeAudio: false,
        scaleKernel: "bicubic",
      });
    },
  },
  {
    id: "audio",
    label: "Audio only (M4A)",
    hint: "Just the mixed soundtrack, no picture. Exports in seconds regardless of how long the video is.",
    apply: (s) => ({
      ...s,
      container: "mp4",
      audioCodec: "aac",
      includeAudio: true,
      audioBitrate: 192_000,
      sampleRate: 48000,
      channels: 2,
      // No picture, so no video bits. Without this `estimateSize` still
      // charged the full video rate and the card advertised the size of a
      // video — it read identically to "Same as source" and tracked whatever
      // preset had been clicked last.
      bitrate: 0,
    }),
  },
];

/* ---------------------------------------------------------------------------
   Estimates for the dialog
--------------------------------------------------------------------------- */

/** MP4/WebM headers, index tables and per-frame overhead. Measured, roughly. */
const CONTAINER_OVERHEAD = 1.02;

/** Bytes. Accurate to about 10% for constant-bitrate work; VBR varies more. */
export function estimateSize(settings: ExportSettings, duration: number): number {
  const d = Math.max(0, duration);
  const video = settings.bitrate;
  const audio = settings.includeAudio ? settings.audioBitrate : 0;
  return Math.round(((video + audio) / 8) * d * CONTAINER_OVERHEAD);
}

/**
 * Seconds of wall clock, before anything has run.
 *
 * Throughput is expressed in megapixels per second end to end — decode, GL
 * composite, resample, encode. GPU_MPPS is what a mid-range laptop with a
 * hardware encoder manages; CPU_MPPS is the software path. They are
 * deliberately pessimistic, because a dialog that says "about 4 minutes" and
 * finishes in 3 is fine, and the reverse is not.
 */
const GPU_MPPS = 85;
const CPU_MPPS = 30;
const SETUP_SECONDS = 1.5;

export function estimateTime(
  settings: ExportSettings,
  project: Project,
  caps: Capabilities,
): number {
  const duration = Math.max(0, projectDuration(project));
  if (duration <= 0) return 0;

  // MediaRecorder renders in real time and there is nothing to be done about
  // it, so the estimate is simply the length of the video.
  if (caps.fallbackOnly || !caps.webCodecs) return duration * 1.05 + SETUP_SECONDS;

  const frames = Math.ceil(duration * settings.frameRate);
  const mp = (settings.width * settings.height) / 1e6;
  const base = caps.webgl2 ? GPU_MPPS : CPU_MPPS;

  const e = settings.enhance;
  // The enhance pass is extra shader work per pixel; denoise is by far the
  // most expensive because it is the only one with a wide kernel.
  const enhanceCost =
    1 + e.denoise / 90 + e.deblock / 150 + e.sharpen / 300 + e.clarity / 300;
  const kernelCost =
    settings.scaleKernel === "lanczos" ? 1.25 : settings.scaleKernel === "bicubic" ? 1.08 : 1;
  // More layers means more decoders running at once.
  const layers = Math.max(1, Math.min(6, project.clips.length > 0 ? 1 + Math.floor(project.clips.length / 8) : 1));

  const video = (frames * mp * enhanceCost * kernelCost * layers) / base;
  const audio = settings.includeAudio ? duration * 0.06 + 0.5 : 0;
  return Math.round(SETUP_SECONDS + video + audio);
}

/** "1.4 GB", "812 MB", "4.2 MB" — for hints, not for accounting. */
export function formatBytes(n: number): string {
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** "about 4 min", "about 40 s", "about 1 h 10 min". */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 90) return `about ${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `about ${m} min`;
  const h = Math.floor(m / 60);
  return `about ${h} h ${m % 60} min`;
}

/**
 * Validate before starting. Returns the problems, worst first; an empty array
 * means go. Anything recoverable is fixed by the caller through
 * `withDerivedBitrate` rather than reported here.
 */
export function validateSettings(
  s: ExportSettings,
  caps: Capabilities,
): { fatal: string[]; warnings: string[] } {
  const fatal: string[] = [];
  const warnings: string[] = [];

  if (!(s.width >= 16 && s.height >= 16)) fatal.push("The export frame is too small.");
  if (s.width > 7680 || s.height > 7680) fatal.push("The export frame is larger than any browser encoder will accept.");
  if (s.width % 2 !== 0 || s.height % 2 !== 0) warnings.push("Odd frame dimensions are rounded up to even numbers.");
  if (!(s.frameRate >= 1 && s.frameRate <= 240)) fatal.push("The frame rate must be between 1 and 240.");
  if (!caps.webCodecs && !caps.mediaRecorder) fatal.push("This browser cannot encode video at all.");

  if (caps.fallbackOnly) {
    warnings.push("This browser has no WebCodecs encoder, so the export runs in real time — a 2-minute video takes 2 minutes — and the file will be WebM.");
  }
  if (s.videoCodec === "hevc" && !caps.encodeVideo.includes("hevc")) {
    warnings.push("HEVC is not available here; the export will fall back to H.264.");
  }
  if (s.container === "webm" && s.videoCodec === "avc") {
    warnings.push("H.264 cannot go in a WebM file; the export will be an MP4.");
  }
  if (s.includeAudio && caps.encodeAudio.length === 0 && !caps.fallbackOnly) {
    warnings.push("No audio encoder is available, so the export will be silent.");
  }
  if (s.bitrate >= MAX_BITRATE) {
    warnings.push("The bitrate is at the ceiling browsers reliably accept; raising quality further will not change the file.");
  }
  return { fatal, warnings };
}
