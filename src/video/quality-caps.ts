/**
 * What this browser can really do.
 *
 * WebCodecs, WebGL2, OffscreenCanvas, MediaRecorder and every codec in the
 * project's vocabulary are probed with real `isConfigSupported` calls at a
 * representative resolution — not sniffed from the user agent, and not
 * assumed from the presence of a global. Browsers ship the `VideoEncoder`
 * constructor without the codec behind it often enough that the distinction
 * decides whether an export works.
 *
 * Nothing here throws. A missing feature produces a `false`, because the one
 * thing worse than an export path that is unavailable is an exception thrown
 * out of a capability check in the middle of a React render.
 */

import { audioCodecString, codecStringFor } from "./encode";
import type { AudioCodecId, Capabilities, VideoCodecId } from "./types";

/* ---------------------------------------------------------------------------
   Capability probing
--------------------------------------------------------------------------- */

const VIDEO_CODECS: VideoCodecId[] = ["avc", "hevc", "vp9", "av1"];
const AUDIO_CODECS: AudioCodecId[] = ["aac", "opus"];

/** Probe size. Big enough that a decoder which only does SD says no. */
const PROBE_W = 1920;
const PROBE_H = 1080;
const PROBE_FPS = 30;

const NO_CAPS: Capabilities = {
  webCodecs: false,
  webgl2: false,
  mediaRecorder: false,
  offscreenCanvas: false,
  encodeVideo: [],
  encodeAudio: [],
  decodeVideo: [],
  fallbackOnly: true,
};

let cached: Promise<Capabilities> | null = null;

function hasWebgl2(): boolean {
  if (typeof document === "undefined") return false;
  try {
    const c = document.createElement("canvas");
    c.width = 1;
    c.height = 1;
    const gl = c.getContext("webgl2");
    if (!gl) return false;
    // Freeing it immediately matters: Chrome caps live WebGL contexts at 16
    // and a probe that leaks one costs the renderer a slot for the session.
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}

async function probeEncodeVideo(): Promise<VideoCodecId[]> {
  if (typeof VideoEncoder === "undefined") return [];
  const out: VideoCodecId[] = [];
  for (const id of VIDEO_CODECS) {
    try {
      const res = await VideoEncoder.isConfigSupported({
        codec: codecStringFor(id, PROBE_W, PROBE_H, PROBE_FPS),
        width: PROBE_W,
        height: PROBE_H,
        framerate: PROBE_FPS,
        bitrate: 8_000_000,
        ...(id === "avc" ? { avc: { format: "avc" as const } } : {}),
      });
      if (res.supported === true) out.push(id);
    } catch {
      /* unsupported codecs reject rather than resolve in some builds */
    }
  }
  return out;
}

async function probeDecodeVideo(): Promise<VideoCodecId[]> {
  if (typeof VideoDecoder === "undefined") return [];
  const out: VideoCodecId[] = [];
  for (const id of VIDEO_CODECS) {
    try {
      const res = await VideoDecoder.isConfigSupported({
        codec: codecStringFor(id, PROBE_W, PROBE_H, PROBE_FPS),
        codedWidth: PROBE_W,
        codedHeight: PROBE_H,
      });
      if (res.supported === true) out.push(id);
    } catch {
      /* same */
    }
  }
  return out;
}

async function probeEncodeAudio(): Promise<AudioCodecId[]> {
  if (typeof AudioEncoder === "undefined") return [];
  const out: AudioCodecId[] = [];
  for (const id of AUDIO_CODECS) {
    try {
      const res = await AudioEncoder.isConfigSupported({
        codec: audioCodecString(id),
        sampleRate: 48000,
        numberOfChannels: 2,
        bitrate: 192_000,
      });
      if (res.supported === true) out.push(id);
    } catch {
      /* same */
    }
  }
  return out;
}

/**
 * Everything the export path needs to know about this browser. Memoised for
 * the session: the probes cost a few milliseconds each and the answer cannot
 * change while the page is open.
 */
export async function capabilities(): Promise<Capabilities> {
  if (cached) return cached;
  cached = (async (): Promise<Capabilities> => {
    try {
      if (typeof window === "undefined") return NO_CAPS;
      const webCodecs =
        typeof VideoEncoder !== "undefined" && typeof VideoFrame !== "undefined";
      const [encodeVideo, decodeVideo, encodeAudio] = await Promise.all([
        probeEncodeVideo(),
        probeDecodeVideo(),
        probeEncodeAudio(),
      ]);
      const mediaRecorder = typeof MediaRecorder !== "undefined";
      return {
        webCodecs,
        webgl2: hasWebgl2(),
        mediaRecorder,
        offscreenCanvas: typeof OffscreenCanvas !== "undefined",
        encodeVideo,
        encodeAudio,
        decodeVideo,
        fallbackOnly: encodeVideo.length === 0 && mediaRecorder,
      };
    } catch {
      return NO_CAPS;
    }
  })();
  return cached;
}

/** Test seam: forget the memoised probe. */
export function resetCapabilities(): void {
  cached = null;
}
