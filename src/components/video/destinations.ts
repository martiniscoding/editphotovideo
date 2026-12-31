"use client";

/**
 * Export by destination.
 *
 * The old dialog's first question was "what quality, what resolution, what
 * bitrate". Those are three questions a beginner cannot answer, and the
 * research is blunt about it: Clipchamp's entire export vocabulary is
 * *destination*, *file size* and *upload speed*, and it has no bitrate control
 * at all. Premiere — a professional tool — still ships a named YouTube preset,
 * because even professionals would rather pick a destination than a number.
 *
 * So the question becomes "where is this going", and every number the old
 * dialog asked for is derived from the answer. Nothing is hidden: the derived
 * numbers are printed on the card, and the whole old dialog is one click away
 * behind "Set it myself".
 *
 * ## Why these bitrates
 *
 * Constant bitrate, deliberately. A card that says "≈ 24 MB" is a promise, and
 * the quality-targeted (variable) path the rest of the editor uses undershoots
 * by 20-50% on easy footage — which sounds harmless until you notice the
 * promise is the only thing the card is for. CBR also makes the "under 16 MB"
 * card a solvable equation rather than a hope. The expert panel still offers
 * the quality target for anyone who wants it.
 *
 * - **YouTube's numbers are YouTube's.** It publishes recommended upload
 *   bitrates for SDR at standard and high frame rates, and the table below is
 *   those figures.
 * - **TikTok's and Instagram's numbers are ours.** Neither platform publishes
 *   a recommended bitrate. 8 Mbps at 1080x1920 is roughly YouTube's 1080p
 *   figure applied to a frame of the same pixel count, which is the most
 *   defensible thing to do in the absence of a spec. It is our choice and the
 *   card does not pretend otherwise.
 * - **WhatsApp's 16 MB** is its documented attachment ceiling on most
 *   networks, and the reason `compress video for whatsapp` is a head term in
 *   this project's own demand research. We target 15 MB to leave room for the
 *   container, and we solve for the bitrate rather than asking for one.
 */

import {
  audioBitrateFor,
  bitrateFor,
  estimateSize,
  estimateTime,
} from "@/video/quality";
import {
  NEUTRAL_ENHANCE,
  type Capabilities,
  type ContainerId,
  type Enhance,
  type ExportSettings,
  type Project,
  type VideoCodecId,
} from "@/video/types";

export type DestinationId = "social" | "youtube" | "message" | "same" | "other";

/** The one knob that is not a number: what the user says is wrong with it. */
export type SymptomId = "none" | "soft" | "blocky" | "noisy";

/* ---------------------------------------------------------------------------
   Small geometry helpers

   `quality.ts` has these privately and they are four lines each; importing is
   not possible and re-deriving them here is cheaper than widening that file's
   public surface for two callers.
--------------------------------------------------------------------------- */

/** Codecs need even dimensions for 4:2:0 chroma; an odd width is refused. */
function even(n: number): number {
  const v = Math.max(2, Math.round(n));
  return v % 2 === 0 ? v : v + 1;
}

/** Fit (w,h) inside a box, keeping the shape. Never enlarges. */
function fitInside(w: number, h: number, boxW: number, boxH: number): { w: number; h: number } {
  const k = Math.min(boxW / Math.max(1, w), boxH / Math.max(1, h), 1);
  return { w: even(w * k), h: even(h * k) };
}

function frameOf(p: Project): { w: number; h: number } {
  return { w: even(p.width || 1920), h: even(p.height || 1080) };
}

/* ---------------------------------------------------------------------------
   Codec choice

   Every card wants H.264 in an MP4, because that is the file that plays
   everywhere without an argument. A browser that cannot encode it (Firefox on
   some platforms) gets the best thing it can, and the card says what that is
   rather than failing at the finish line.
--------------------------------------------------------------------------- */

type Codecs = { videoCodec: VideoCodecId; container: ContainerId; audio: "aac" | "opus" };

export function codecsFor(caps: Capabilities | null): Codecs {
  if (!caps || caps.encodeVideo.includes("avc")) {
    return { videoCodec: "avc", container: "mp4", audio: "aac" };
  }
  const videoCodec = (["vp9", "av1", "hevc"] as VideoCodecId[]).find((c) =>
    caps.encodeVideo.includes(c),
  );
  if (!videoCodec) return { videoCodec: "avc", container: "mp4", audio: "aac" };
  const container: ContainerId = videoCodec === "hevc" ? "mp4" : "webm";
  const audio = container === "webm" ? "opus" : caps.encodeAudio.includes("aac") ? "aac" : "opus";
  return { videoCodec, container, audio };
}

/**
 * YouTube's published recommended upload bitrates for SDR, by frame height.
 * High frame rate means above 30 fps. Numbers in bits per second.
 */
const YOUTUBE_SDR: Array<{ height: number; standard: number; high: number }> = [
  { height: 480, standard: 2_500_000, high: 4_000_000 },
  { height: 720, standard: 5_000_000, high: 7_500_000 },
  { height: 1080, standard: 8_000_000, high: 12_000_000 },
  { height: 1440, standard: 16_000_000, high: 24_000_000 },
  { height: 2160, standard: 40_000_000, high: 60_000_000 },
];

function youtubeBitrate(height: number, fps: number): number {
  const row =
    YOUTUBE_SDR.find((r) => height <= r.height + 1) ?? YOUTUBE_SDR[YOUTUBE_SDR.length - 1];
  return fps > 30.5 ? row.high : row.standard;
}

/* ---------------------------------------------------------------------------
   The symptom chips

   Seven named filters ("Sharpen, Denoise, Deblock, Clarity, Saturation, Grain,
   Dither") are seven unknown words to someone who just wants their clip to
   stop looking bad. Three symptoms are three things anyone can look at their
   own footage and answer. The values are the same machinery underneath — see
   `enhanceFor` in quality.ts for how the automatic version derives them.
--------------------------------------------------------------------------- */

export const SYMPTOMS: Array<{ id: SymptomId; label: string; hint: string; value: Enhance }> = [
  {
    id: "none",
    label: "It looks fine",
    hint: "Scale and encode, nothing else. The fastest export.",
    value: { ...NEUTRAL_ENHANCE },
  },
  {
    id: "soft",
    label: "It's soft",
    hint: "Out of focus, or stretched up from something smaller. Adds acutance and local contrast.",
    value: { sharpen: 46, denoise: 8, deblock: 14, clarity: 24, saturation: 0, grain: 0, dither: true },
  },
  {
    id: "blocky",
    label: "It's blocky",
    hint: "Squares in the dark areas and smearing around edges — the mark of a clip that has already been compressed hard.",
    value: { sharpen: 26, denoise: 30, deblock: 72, clarity: 18, saturation: 6, grain: 6, dither: true },
  },
  {
    id: "noisy",
    label: "It's noisy",
    hint: "Speckle from a dark room or a phone at night. Grain is put back afterwards so faces do not go waxy.",
    value: { sharpen: 18, denoise: 62, deblock: 24, clarity: 12, saturation: 2, grain: 14, dither: true },
  },
];

export function symptomOf(e: Enhance): SymptomId | null {
  const match = SYMPTOMS.find(
    (s) =>
      s.value.sharpen === e.sharpen &&
      s.value.denoise === e.denoise &&
      s.value.deblock === e.deblock &&
      s.value.clarity === e.clarity &&
      s.value.saturation === e.saturation &&
      s.value.grain === e.grain,
  );
  return match ? match.id : null;
}

/* ---------------------------------------------------------------------------
   The destinations
--------------------------------------------------------------------------- */

export type Destination = {
  id: DestinationId;
  label: string;
  /** What this is for, in the words someone would use to describe their need. */
  hint: string;
};

export const DESTINATIONS: Destination[] = [
  { id: "social", label: "TikTok, Reels or Shorts", hint: "Upright and full-screen on a phone" },
  { id: "youtube", label: "YouTube", hint: "The shape it is now, at the size YouTube asks for" },
  { id: "message", label: "WhatsApp or email", hint: "Small enough to send as an attachment" },
  { id: "same", label: "Keep it exactly as it is", hint: "Same shape, same size, best quality" },
  { id: "other", label: "Just the audio, a frame, or a GIF", hint: "Not a video file" },
];

/** WhatsApp refuses above 16 MB; 15 leaves room for the container and index. */
export const MESSAGE_TARGET_BYTES = 15 * 1000 * 1000;

/**
 * The settings a destination produces, for this project on this browser.
 *
 * `duration` is passed in rather than read off the project because the
 * "WhatsApp or email" card solves for a bitrate from it, and a stale duration
 * there is the difference between a file that sends and one that does not.
 */
export function settingsForDestination(
  id: DestinationId,
  base: ExportSettings,
  project: Project,
  caps: Capabilities | null,
  duration: number,
): ExportSettings {
  const { videoCodec, container, audio } = codecsFor(caps);
  const frame = frameOf(project);
  const projectFps = project.frameRate > 0 ? project.frameRate : 30;
  const hasAudio = project.assets.some((a) => a.hasAudio);
  const common = {
    ...base,
    container,
    videoCodec,
    audioCodec: audio,
    // Everything a card promises is a number, so the encoder is told the
    // number rather than a quality target it may undershoot.
    rateControl: "bitrate" as const,
    includeAudio: base.includeAudio && hasAudio,
    scaleKernel: "lanczos" as const,
    keyframeInterval: 2,
  };

  switch (id) {
    case "social": {
      // 1080x1920 is what all three of TikTok, Reels and Shorts display at.
      // 30 fps because the platforms re-encode to it anyway and the extra
      // frames only cost the user upload time.
      const fps = Math.min(30, projectFps);
      return {
        ...common,
        width: 1080,
        height: 1920,
        frameRate: fps,
        bitrate: 8_000_000,
        audioBitrate: audioBitrateFor(audio, 2, 60),
      };
    }
    case "youtube": {
      // Keep the shape; go no larger than 4K and no smaller than the source.
      const big = frame.w * frame.h > 1920 * 1080;
      const fit = big ? fitInside(frame.w, frame.h, 3840, 2160) : fitInside(frame.w, frame.h, 1920, 1080);
      return {
        ...common,
        width: fit.w,
        height: fit.h,
        frameRate: projectFps,
        bitrate: youtubeBitrate(Math.min(fit.w, fit.h), projectFps),
        audioBitrate: audioBitrateFor(audio, 2, 75),
      };
    }
    case "message": {
      // Longest side 1280, then solve the size equation for the video rate.
      // estimateSize is ((video + audio) / 8) * duration * overhead, so this
      // is that, rearranged — the card's number and the encoder's target are
      // the same arithmetic read in two directions.
      // A 1280 box on both axes caps the long edge at 1280 whichever way up
      // the clip is, which is the whole requirement.
      const fit = fitInside(frame.w, frame.h, 1280, 1280);
      const audioBitrate = 96_000;
      const secs = Math.max(0.5, duration);
      // Aim at 96% of the target. A browser encoder treats a bitrate as a
      // suggestion and lands roughly half a per cent over on real footage, so
      // budgeting the whole 15 MB missed it every single time. The headroom
      // costs nothing a viewer can see and makes the promise true.
      const budget = (MESSAGE_TARGET_BYTES * 0.96 * 8) / (secs * 1.02);
      const video = Math.round(budget - (common.includeAudio ? audioBitrate : 0));
      return {
        ...common,
        width: fit.w,
        height: fit.h,
        frameRate: Math.min(30, projectFps),
        // Never below 300 kbps — past that the picture is worse than useless
        // and the honest answer is "this clip is too long to send whole".
        // Never above 6 Mbps either: a three-second clip does not need it.
        bitrate: Math.max(300_000, Math.min(6_000_000, video)),
        audioBitrate,
      };
    }
    case "same":
    case "other":
    default: {
      return {
        ...common,
        width: frame.w,
        height: frame.h,
        frameRate: projectFps,
        // A generous constant-rate equivalent of the editor's own "high
        // quality" preset, so "keep it as it is" does not quietly cost a
        // generation of quality.
        bitrate: bitrateFor(frame.w, frame.h, projectFps, 72, videoCodec),
        audioBitrate: audioBitrateFor(audio, 2, 80),
      };
    }
  }
}

export type DestinationFacts = {
  width: number;
  height: number;
  bytes: number;
  seconds: number;
  /** True when this card will not hit its own promise and says so instead. */
  overBudget: boolean;
};

/** The three numbers printed on a card, derived from the settings it produces. */
export function factsFor(
  settings: ExportSettings,
  project: Project,
  caps: Capabilities | null,
  duration: number,
  id?: DestinationId,
): DestinationFacts {
  const bytes = estimateSize(settings, duration);
  return {
    width: settings.width,
    height: settings.height,
    bytes,
    seconds: caps ? estimateTime(settings, project, caps) : 0,
    // Only the attachment card promises a ceiling, so only it can exceed one.
    // Measured against every card, this read `true` for YouTube and "keep it
    // as it is" on any clip over ~40 s — a trap for the next person to use it.
    overBudget: id === "message" && bytes > MESSAGE_TARGET_BYTES * 1.05,
  };
}

/** "1080 × 1920 · ≈ 24 MB · about 50s" — the whole card in one line. */
export function factsLine(f: DestinationFacts, formatBytes: (n: number) => string): string {
  const size = `≈ ${formatBytes(f.bytes)}`;
  const time = f.seconds > 0 ? ` · about ${shortTime(f.seconds)}` : "";
  return `${f.width} × ${f.height} · ${size}${time}`;
}

function shortTime(seconds: number): string {
  const s = Math.max(1, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}
