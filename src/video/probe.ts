/**
 * Asking a file what it actually is.
 *
 * Every other module in the video engine takes a `MediaAsset` on faith, so
 * this is the only place allowed to guess — and it guesses from two sources at
 * once. An `HTMLVideoElement` is asked for duration and display size because
 * it is the one thing every browser agrees on and it has already applied the
 * rotation matrix; the MP4 demuxer is asked for codec strings and the exact
 * frame rate because the element will not tell us either. Where they disagree
 * about geometry the element wins, because the element is what the renderer
 * and the decoder will hand us pixels through.
 *
 * The non-obvious decision: frame rate is *measured* from sample timestamps
 * rather than read from a nominal field. Phone video is routinely tagged 30
 * and shot at 29.97, and a half-frame drift over a three minute clip is enough
 * to desync burned-in captions. We measure, then snap to the nearest standard
 * rate if we are within 0.5% of it.
 */
import { uid, type MediaAsset, type MediaKind } from "./types";
import { demuxMp4, type Mp4File, type Mp4Track } from "./mp4/demux";

/** Rates worth snapping to. Anything else is reported as measured. */
const STANDARD_RATES = [
  23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 100, 119.88, 120,
];

const POSTER_WIDTH = 320;

/* ---------------------------------------------------------------------------
   Small promise helpers
--------------------------------------------------------------------------- */

/**
 * Importing is the one long job that used to run to completion whatever the
 * user did: twenty files dropped in meant twenty files probed. Every wait in
 * here now watches a signal, so a cancel lands within a frame rather than at
 * the end of the current file.
 */
export function abortError(): Error {
  return typeof DOMException === "function"
    ? new DOMException("Aborted", "AbortError")
    : Object.assign(new Error("Aborted"), { name: "AbortError" });
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

function once(
  target: EventTarget,
  events: string[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<string | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (name: string | null) => {
      if (done) return;
      done = true;
      for (const e of events) target.removeEventListener(e, handlers[e]);
      signal?.removeEventListener("abort", onAbort);
      window.clearTimeout(timer);
      resolve(name);
    };
    const handlers: Record<string, () => void> = {};
    for (const e of events) {
      handlers[e] = () => finish(e);
      target.addEventListener(e, handlers[e]);
    }
    // "abort" resolves rather than rejects: every caller already treats a
    // null as "gave up", and the next `throwIfAborted` turns it into the
    // AbortError the importer is watching for.
    const onAbort = () => finish(null);
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    if (signal?.aborted) finish(null);
  });
}

function kindOf(file: File): MediaKind {
  const mime = (file.type || "").toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("video/")) return "video";
  const ext = file.name.toLowerCase().split(".").pop() ?? "";
  if (["png", "jpg", "jpeg", "webp", "gif", "avif", "bmp", "heic"].includes(ext)) return "image";
  if (["mp3", "wav", "m4a", "aac", "flac", "ogg", "oga", "opus"].includes(ext)) return "audio";
  return "video";
}

/** True for things the MP4/MOV demuxer has any chance with. */
function looksLikeMp4(file: File): boolean {
  const mime = (file.type || "").toLowerCase();
  if (mime.includes("mp4") || mime.includes("quicktime") || mime.includes("m4a")) return true;
  const ext = file.name.toLowerCase().split(".").pop() ?? "";
  return ["mp4", "m4v", "mov", "m4a", "qt"].includes(ext);
}

/* ---------------------------------------------------------------------------
   Frame rate
--------------------------------------------------------------------------- */

/** Snap to a standard rate when within 0.5%, otherwise round to 3 decimals. */
export function snapFrameRate(fps: number): number {
  if (!Number.isFinite(fps) || fps <= 0) return 0;
  for (const r of STANDARD_RATES) {
    if (Math.abs(fps - r) / r <= 0.005) return r;
  }
  return Math.round(fps * 1000) / 1000;
}

/**
 * Measure from presentation timestamps. The median inter-frame delta is what
 * we want rather than the mean: a single long still at the head of a clip, or
 * one dropped sample in a phone recording, drags the mean badly.
 */
function measureFrameRate(track: Mp4Track): number {
  const samples = track.samples;
  if (!samples || samples.length < 2) return 0;
  const times = samples.map((s) => s.cts).sort((a, b) => a - b);
  const deltas: number[] = [];
  for (let i = 1; i < times.length; i++) {
    const d = times[i] - times[i - 1];
    if (d > 1e-6) deltas.push(d);
  }
  if (deltas.length === 0) return 0;
  deltas.sort((a, b) => a - b);
  const median = deltas[deltas.length >> 1];
  if (median <= 0) return 0;
  return snapFrameRate(1 / median);
}

/**
 * Last-resort frame rate for containers we cannot demux (WebM, Ogg). We let
 * the browser composite a handful of frames and time them. Capped hard so a
 * media bin never stalls on it; returns 0 rather than a bad guess.
 */
async function measureFrameRateByPlayback(
  el: HTMLVideoElement,
  signal?: AbortSignal,
): Promise<number> {
  if (typeof el.requestVideoFrameCallback !== "function") return 0;
  if (signal?.aborted) return 0;
  const stamps: number[] = [];
  const started = el.currentTime;
  try {
    el.muted = true;
    const playing = el.play();
    if (playing) await playing.catch(() => undefined);
  } catch {
    return 0;
  }
  await new Promise<void>((resolve) => {
    const stop = () => {
      window.clearTimeout(deadline);
      signal?.removeEventListener("abort", stop);
      resolve();
    };
    const deadline = window.setTimeout(stop, 1200);
    signal?.addEventListener("abort", stop, { once: true });
    const tick = (_now: number, meta: VideoFrameCallbackMetadata) => {
      if (signal?.aborted) return;
      stamps.push(meta.mediaTime);
      if (stamps.length >= 12) {
        stop();
        return;
      }
      el.requestVideoFrameCallback(tick);
    };
    el.requestVideoFrameCallback(tick);
  });
  try {
    el.pause();
    el.currentTime = started;
  } catch {
    /* the element is about to be thrown away anyway */
  }
  if (stamps.length < 4) return 0;
  const deltas: number[] = [];
  for (let i = 1; i < stamps.length; i++) {
    const d = stamps[i] - stamps[i - 1];
    if (d > 1e-6) deltas.push(d);
  }
  if (deltas.length === 0) return 0;
  deltas.sort((a, b) => a - b);
  return snapFrameRate(1 / deltas[deltas.length >> 1]);
}

/* ---------------------------------------------------------------------------
   The element probe
--------------------------------------------------------------------------- */

type ElementInfo = {
  duration: number;
  width: number;
  height: number;
  /** What the element thinks about audio; null when it will not say. */
  audioHint: boolean | null;
};

type SniffableVideo = HTMLVideoElement & {
  mozHasAudio?: boolean;
  webkitAudioDecodedByteCount?: number;
  audioTracks?: { length: number };
  captureStream?: () => MediaStream;
};

function readAudioHint(el: HTMLVideoElement | HTMLAudioElement): boolean | null {
  const v = el as SniffableVideo;
  if (v.audioTracks && typeof v.audioTracks.length === "number") {
    return v.audioTracks.length > 0;
  }
  // Chrome ships no `audioTracks`, so a WebM screen recording used to fall all
  // the way through to "assume yes" and earn a phantom, silent audio clip on
  // the timeline. `captureStream` knows the real track list as soon as the
  // metadata is in, and was right on all six of the files this was tested
  // against. Guarded because Firefox spells it `mozCaptureStream` and Safari
  // does not have it at all; those two still have the branches above.
  const capture = v.captureStream;
  if (typeof capture === "function") {
    try {
      const stream = capture.call(v);
      const tracks = stream.getAudioTracks();
      for (const t of stream.getTracks()) t.stop();
      return tracks.length > 0;
    } catch {
      /* a element in a bad state tells us nothing; fall through */
    }
  }
  if (typeof v.mozHasAudio === "boolean") return v.mozHasAudio;
  if (typeof v.webkitAudioDecodedByteCount === "number") {
    // Only meaningful once something has been decoded; zero before playback
    // starts means "don't know", not "silent".
    return v.webkitAudioDecodedByteCount > 0 ? true : null;
  }
  return null;
}

/**
 * MediaRecorder writes WebM with no duration in the header, so the element
 * reports `Infinity` (Chrome) or 0 (some builds) until it has seen the last
 * cluster. Seeking past the end forces it to go and find out.
 */
async function resolveDuration(el: HTMLVideoElement, signal?: AbortSignal): Promise<number> {
  if (Number.isFinite(el.duration) && el.duration > 0) return el.duration;
  try {
    el.currentTime = 1e101;
  } catch {
    return 0;
  }
  await once(el, ["durationchange", "seeked", "error"], 3000, signal);
  // Chrome lands currentTime on the true end even when duration stays bogus.
  const found = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : el.currentTime;
  try {
    el.currentTime = 0;
    await once(el, ["seeked", "error"], 1500, signal);
  } catch {
    /* non-fatal */
  }
  return Number.isFinite(found) && found > 0 ? found : 0;
}

async function probeElement(url: string, kind: MediaKind, signal?: AbortSignal): Promise<ElementInfo> {
  const el = document.createElement("video");
  el.preload = "metadata";
  el.muted = true;
  el.playsInline = true;
  el.crossOrigin = "anonymous";
  el.src = url;
  const settled = await once(el, ["loadedmetadata", "error"], 20000, signal);
  throwIfAborted(signal);
  if (settled !== "loadedmetadata") {
    el.removeAttribute("src");
    el.load();
    throw new Error(
      settled === "error"
        ? "This browser cannot open that file. Try an MP4 (H.264) or a WebM."
        : "Timed out reading that file. It may be damaged or still downloading.",
    );
  }
  const duration = await resolveDuration(el, signal);
  const info: ElementInfo = {
    duration,
    width: el.videoWidth,
    height: el.videoHeight,
    audioHint: readAudioHint(el),
  };
  if (kind === "video" && info.width === 0 && info.height === 0) {
    // A video container with no picture is an audio file in a funny hat.
    info.audioHint = true;
  }
  el.removeAttribute("src");
  el.load();
  return info;
}

/* ---------------------------------------------------------------------------
   Poster
--------------------------------------------------------------------------- */

function toBlobAsync(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((b) => resolve(b), "image/jpeg", 0.82);
    } catch {
      resolve(null);
    }
  });
}

/**
 * A still from ~10% in: far enough past the fade-up that most clips open with,
 * near enough the head that it still says what the clip is. Returns null on
 * any failure — a missing thumbnail is a cosmetic problem, not an error.
 */
async function makePoster(
  url: string,
  duration: number,
  w: number,
  h: number,
  signal?: AbortSignal,
): Promise<string | null> {
  if (w <= 0 || h <= 0 || signal?.aborted) return null;
  const el = document.createElement("video");
  el.preload = "auto";
  el.muted = true;
  el.playsInline = true;
  el.crossOrigin = "anonymous";
  el.src = url;
  try {
    if ((await once(el, ["loadedmetadata", "error"], 15000, signal)) !== "loadedmetadata") return null;
    const at = duration > 0 ? Math.min(duration * 0.1, Math.max(0, duration - 0.05)) : 0;
    el.currentTime = at;
    if ((await once(el, ["seeked", "error"], 8000, signal)) !== "seeked") return null;
    if (typeof el.requestVideoFrameCallback === "function") {
      await new Promise<void>((resolve) => {
        const stop = () => {
          window.clearTimeout(timer);
          signal?.removeEventListener("abort", stop);
          resolve();
        };
        const timer = window.setTimeout(stop, 400);
        signal?.addEventListener("abort", stop, { once: true });
        el.requestVideoFrameCallback(stop);
      });
      if (signal?.aborted) return null;
    }
    const scale = Math.min(1, POSTER_WIDTH / w);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(el, 0, 0, canvas.width, canvas.height);
    const blob = await toBlobAsync(canvas);
    return blob ? URL.createObjectURL(blob) : null;
  } catch {
    return null;
  } finally {
    el.removeAttribute("src");
    el.load();
  }
}

async function makeImagePoster(bitmap: ImageBitmap): Promise<string | null> {
  try {
    const scale = Math.min(1, POSTER_WIDTH / bitmap.width);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await toBlobAsync(canvas);
    return blob ? URL.createObjectURL(blob) : null;
  } catch {
    return null;
  }
}

/* ---------------------------------------------------------------------------
   Audio detection
--------------------------------------------------------------------------- */

type AudioCtxCtor = typeof AudioContext;

function audioContextCtor(): AudioCtxCtor | null {
  const w = window as unknown as { AudioContext?: AudioCtxCtor; webkitAudioContext?: AudioCtxCtor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

/**
 * Only used when neither the demuxer nor the element will say. `decodeAudioData`
 * wants a complete, valid file, so we only try it on something small enough
 * that reading all of it is cheap.
 */
async function hasAudioByDecoding(file: File): Promise<boolean | null> {
  const Ctor = audioContextCtor();
  if (!Ctor || file.size > 24 * 1024 * 1024) return null;
  let ctx: AudioContext | null = null;
  try {
    ctx = new Ctor();
    const buf = await file.arrayBuffer();
    const decoded = await ctx.decodeAudioData(buf);
    return decoded.numberOfChannels > 0 && decoded.length > 0;
  } catch {
    return null;
  } finally {
    try {
      await ctx?.close();
    } catch {
      /* already closed */
    }
  }
}

/* ---------------------------------------------------------------------------
   probeFile
--------------------------------------------------------------------------- */

async function tryDemux(file: File, signal?: AbortSignal): Promise<Mp4File | null> {
  if (!looksLikeMp4(file)) return null;
  throwIfAborted(signal);
  try {
    return await demuxMp4(file);
  } catch {
    // Fragmented, unusual or simply not an MP4. The element path still works.
    return null;
  }
}

/**
 * Read everything the rest of the editor needs to know about a file.
 *
 * Throws an `Error` whose message is fit to put in front of a user when the
 * file cannot be opened at all. Everything softer than that — no poster, no
 * frame rate, unknown codec — comes back as a null or a zero.
 */
export async function probeFile(file: File, signal?: AbortSignal): Promise<MediaAsset> {
  throwIfAborted(signal);
  const kind = kindOf(file);
  const url = URL.createObjectURL(file);
  const base = {
    id: uid("a"),
    name: file.name || "Untitled",
    url,
    size: file.size,
    mime: file.type || "",
  };

  try {
    if (kind === "image") {
      let bitmap: ImageBitmap | null = null;
      try {
        bitmap = await createImageBitmap(file);
      } catch {
        throw new Error("That image could not be decoded. Try a PNG, JPEG or WebP.");
      }
      try {
        const poster = await makeImagePoster(bitmap);
        return {
          ...base,
          kind: "image",
          duration: 0,
          width: bitmap.width,
          height: bitmap.height,
          frameRate: 0,
          hasAudio: false,
          hasVideo: true,
          sampleRate: 0,
          channels: 0,
          videoCodec: null,
          audioCodec: null,
          poster,
        };
      } finally {
        bitmap.close();
      }
    }

    const mp4 = await tryDemux(file, signal);
    throwIfAborted(signal);
    const videoTrack = mp4?.tracks.find((t) => t.kind === "video") ?? null;
    const audioTrack = mp4?.tracks.find((t) => t.kind === "audio") ?? null;

    if (kind === "audio" && !videoTrack) {
      const info = await probeElement(url, "audio", signal).catch((e: unknown) => {
        if (e instanceof Error && e.name === "AbortError") throw e;
        return null;
      });
      throwIfAborted(signal);
      const duration = info?.duration ?? mp4?.duration ?? 0;
      if (duration <= 0 && !audioTrack) {
        throw new Error("That audio file could not be opened. Try an MP3, M4A, WAV or Ogg.");
      }
      return {
        ...base,
        kind: "audio",
        duration,
        width: 0,
        height: 0,
        frameRate: 0,
        hasAudio: true,
        hasVideo: false,
        sampleRate: audioTrack?.sampleRate ?? 48000,
        channels: audioTrack?.channels ?? 2,
        videoCodec: null,
        audioCodec: audioTrack?.codec ?? null,
        poster: null,
      };
    }

    // Video (or a container we are treating as video).
    const info = await probeElement(url, "video", signal);
    throwIfAborted(signal);

    // The element has already applied the display matrix; the demuxer has not.
    // Trust the element, and only fall back to rotating the coded size myself
    // when the element gave us nothing.
    let width = info.width;
    let height = info.height;
    if (width === 0 || height === 0) {
      const quarter = ((videoTrack?.rotation ?? 0) % 360 + 360) % 360;
      const swap = quarter === 90 || quarter === 270;
      width = swap ? videoTrack?.height ?? 0 : videoTrack?.width ?? 0;
      height = swap ? videoTrack?.width ?? 0 : videoTrack?.height ?? 0;
    }

    const duration = info.duration > 0 ? info.duration : mp4?.duration ?? 0;

    if (width === 0 && height === 0 && !audioTrack && info.audioHint !== true) {
      throw new Error(
        "Nothing playable was found in that file. It may be damaged, or use a codec this browser does not support.",
      );
    }

    throwIfAborted(signal);
    let frameRate = videoTrack ? measureFrameRate(videoTrack) : 0;
    if (frameRate === 0 && width > 0 && duration > 0) {
      const el = document.createElement("video");
      el.preload = "auto";
      el.muted = true;
      el.playsInline = true;
      el.src = url;
      try {
        if ((await once(el, ["loadedmetadata", "error"], 10000, signal)) === "loadedmetadata") {
          frameRate = await measureFrameRateByPlayback(el, signal);
        }
      } catch {
        frameRate = 0;
      } finally {
        el.removeAttribute("src");
        el.load();
      }
    }

    let hasAudio: boolean;
    if (mp4) {
      hasAudio = audioTrack !== null;
    } else if (info.audioHint !== null) {
      hasAudio = info.audioHint;
    } else {
      throwIfAborted(signal);
      const decoded = await hasAudioByDecoding(file);
      // Assuming yes is the safe failure: a silent track costs a few seconds
      // of export, a missing one costs the user their soundtrack.
      hasAudio = decoded ?? true;
    }
    throwIfAborted(signal);

    throwIfAborted(signal);
    const poster = width > 0 ? await makePoster(url, duration, width, height, signal) : null;
    throwIfAborted(signal);

    return {
      ...base,
      kind: "video",
      duration,
      width,
      height,
      frameRate,
      hasAudio,
      hasVideo: width > 0 && height > 0,
      sampleRate: hasAudio ? audioTrack?.sampleRate ?? 48000 : 0,
      channels: hasAudio ? audioTrack?.channels ?? 2 : 0,
      videoCodec: videoTrack?.codec ?? null,
      audioCodec: hasAudio ? audioTrack?.codec ?? null : null,
      poster,
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err instanceof Error ? err : new Error("That file could not be opened.");
  }
}

/** Release the object URLs an asset owns. Call this when it leaves the bin. */
export function releaseAsset(asset: MediaAsset): void {
  if (asset.url) URL.revokeObjectURL(asset.url);
  if (asset.poster) URL.revokeObjectURL(asset.poster);
}
