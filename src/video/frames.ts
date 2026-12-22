/**
 * The frame supply the rest of the editor talks to.
 *
 * Two completely different jobs hide behind one object. Scrubbing wants the
 * frame under the playhead *now*, over and over, mostly moving forward a
 * frame at a time — so `frameAt` keeps an LRU of recent frames, decodes
 * forward instead of seeking whenever the request is just ahead of where we
 * already are, and drops a request the moment a newer one arrives. Exporting
 * wants every frame in a range exactly once — so `frames` opens its own
 * decoder, seeks once, and streams, with no cache to fill memory with frames
 * nobody will ask for twice.
 *
 * The non-obvious decision: the cache is budgeted in *bytes*, not just in
 * frames. Twelve 4K frames is roughly 400 MB of GPU-backed memory, and a tab
 * that holds that much dies in the middle of an export. Twelve 480p frames is
 * nothing. One count limit cannot serve both, so we track an estimate and
 * evict against ~192 MB.
 */
import { ClipDecoder, ElementDecoder, canDecodeTrack, type DecoderLike } from "./decode";
import { demuxMp4, type Mp4Track } from "./mp4/demux";
import type { MediaAsset } from "./types";

export type FrameSource = {
  readonly asset: MediaAsset;
  /** Nearest decoded frame at or before `mediaTime` (seconds). Caller closes nothing;
   *  the source owns the frame and recycles it. Returns null past the end. */
  frameAt(
    mediaTime: number,
    signal?: AbortSignal,
  ): Promise<VideoFrame | ImageBitmap | HTMLVideoElement | null>;
  /** Sequential decode for export: yields every frame in [from, to). */
  frames(from: number, to: number, signal?: AbortSignal): AsyncGenerator<VideoFrame>;
  close(): void;
};

/* ---------------------------------------------------------------------------
   Frame-rate helpers the UI needs for stepping
--------------------------------------------------------------------------- */

/** The asset's rate, or a sane 30 when the probe could not work it out. */
export function frameRateOf(asset: MediaAsset): number {
  return asset.frameRate > 0 ? asset.frameRate : 30;
}

/** Round a time to the nearest frame boundary at `fps`. */
export function snapToFrame(t: number, fps: number): number {
  if (!Number.isFinite(t)) return 0;
  if (!Number.isFinite(fps) || fps <= 0) return t;
  return Math.round(t * fps) / fps;
}

/* ---------------------------------------------------------------------------
   The LRU
--------------------------------------------------------------------------- */

const CACHE_BYTES = 192 * 1024 * 1024;
const CACHE_COUNT = 64;
/**
 * Frames we have just handed out and must not close under the caller.
 *
 * One FrameSource is shared by every clip using the same asset, and both the
 * preview and the exporter collect all of a frame's layers into an array
 * before drawing any of them. With three pins, four overlapping clips of one
 * asset could have the first frame evicted and closed while it was still in
 * that array — which the preview swallowed and a long export died on. Twelve
 * is well past any sane layer count for a single asset.
 */
const PIN_COUNT = 12;

function frameBytes(f: VideoFrame): number {
  // 4:2:0 8-bit is 1.5 bytes a pixel; anything else is bigger, so this is a
  // floor. Allocating against a floor is the wrong way to be wrong, so round
  // up to 2 bytes a pixel and stop worrying about pixel formats.
  const w = f.codedWidth || f.displayWidth || 1;
  const h = f.codedHeight || f.displayHeight || 1;
  return w * h * 2;
}

/** Cache key: presentation time to the nearest millisecond. */
function keyOf(t: number): number {
  return Math.round(t * 1000);
}

class FrameCache {
  /** Insertion order is LRU order; a hit deletes and re-inserts. */
  private map = new Map<number, VideoFrame>();
  private bytes = 0;
  private pinned: number[] = [];

  get(key: number): VideoFrame | null {
    const f = this.map.get(key);
    if (!f) return null;
    this.map.delete(key);
    this.map.set(key, f);
    return f;
  }

  /** Nearest cached frame at or before `t`, within `window` seconds. */
  nearestBefore(t: number, window: number): VideoFrame | null {
    let best: VideoFrame | null = null;
    let bestKey = -Infinity;
    const want = keyOf(t);
    for (const [k, f] of this.map) {
      if (k <= want && k > bestKey && want - k <= window * 1000) {
        best = f;
        bestKey = k;
      }
    }
    return best;
  }

  /**
   * Store a frame and return the one that is now canonical for this key. A
   * duplicate is closed and the resident kept rather than the other way
   * round: the resident may be pinned and on screen this very tick, and
   * closing a frame out from under the renderer is a black flash at best.
   */
  put(key: number, frame: VideoFrame): VideoFrame {
    const existing = this.map.get(key);
    if (existing) {
      if (existing === frame) return existing;
      this.map.delete(key);
      this.map.set(key, existing);
      frame.close();
      return existing;
    }
    this.map.set(key, frame);
    this.bytes += frameBytes(frame);
    this.evict();
    return frame;
  }

  pin(key: number): void {
    this.pinned = this.pinned.filter((k) => k !== key);
    this.pinned.push(key);
    while (this.pinned.length > PIN_COUNT) this.pinned.shift();
  }

  private isPinned(key: number): boolean {
    return this.pinned.includes(key);
  }

  private evict(): void {
    for (const [k, f] of this.map) {
      if (this.map.size <= CACHE_COUNT && this.bytes <= CACHE_BYTES) break;
      if (this.isPinned(k)) continue;
      this.map.delete(k);
      this.bytes -= frameBytes(f);
      f.close();
    }
  }

  clear(): void {
    for (const f of this.map.values()) f.close();
    this.map.clear();
    this.bytes = 0;
    this.pinned = [];
  }
}

/* ---------------------------------------------------------------------------
   Still images
--------------------------------------------------------------------------- */

function imageSource(asset: MediaAsset, bitmap: ImageBitmap): FrameSource {
  let closed = false;
  return {
    asset,
    async frameAt() {
      return closed ? null : bitmap;
    },
    async *frames(from, to, signal) {
      if (closed || signal?.aborted) return;
      if (typeof VideoFrame !== "function") return;
      // A still has one frame; the exporter holds it for the whole range
      // rather than us minting an identical copy per output frame.
      const frame = new VideoFrame(bitmap, {
        timestamp: Math.round(Math.max(0, from) * 1e6),
        duration: Math.max(0, Math.round((to - from) * 1e6)),
      });
      let delivered = false;
      try {
        yield frame;
        delivered = true;
      } finally {
        if (!delivered) frame.close();
      }
    },
    close() {
      if (closed) return;
      closed = true;
      bitmap.close();
    },
  };
}

/* ---------------------------------------------------------------------------
   Video
--------------------------------------------------------------------------- */

type Engine =
  | { kind: "clip"; track: Mp4Track }
  | { kind: "element"; frameRate: number };

async function openDecoder(blob: Blob, engine: Engine): Promise<DecoderLike> {
  if (engine.kind === "clip") return ClipDecoder.open(blob, engine.track);
  return ElementDecoder.open(blob, { frameRate: engine.frameRate });
}

function videoSource(
  asset: MediaAsset,
  blob: Blob,
  engine: Engine,
  scrubber: DecoderLike,
): FrameSource {
  const cache = new FrameCache();
  const fps = frameRateOf(asset);
  const frameStep = 1 / fps;
  /** How far ahead we will decode rather than seek. Beyond this, seeking wins. */
  const forwardWindow = Math.max(0.5, frameStep * 24);

  let closed = false;
  /** Presentation time of the last frame the scrub decoder produced. */
  let head: number | null = null;
  /** A frame decoded past the target, kept for the next forward step. */
  let ahead: VideoFrame | null = null;
  /** Monotonic request id; only the newest one is allowed to keep decoding. */
  let latest = 0;
  /** Serialises access to the single scrub decoder. */
  let chain: Promise<unknown> = Promise.resolve();
  /** The frame most recently handed out, used as the stale answer. */
  let current: VideoFrame | null = null;

  const element =
    scrubber instanceof ElementDecoder && !scrubber.canMakeFrames ? scrubber.element : null;

  const take = async (): Promise<VideoFrame | null> => {
    if (ahead) {
      const f = ahead;
      ahead = null;
      return f;
    }
    return scrubber.next();
  };

  const dropAhead = () => {
    if (ahead) {
      ahead.close();
      ahead = null;
    }
  };

  const decodeTo = async (target: number, seq: number): Promise<VideoFrame | null> => {
    if (closed) return null;
    if (seq !== latest) return current;

    const forward =
      head !== null && target >= head - 1e-6 && target - head <= forwardWindow;
    if (!forward) {
      dropAhead();
      await scrubber.seek(target);
      head = null;
    }

    let best: VideoFrame | null = null;
    if (forward && head !== null && head <= target + 1e-6) best = current;

    for (;;) {
      if (closed) return best;
      if (best && head !== null && head > target + 1e-6) return best;

      const frame = await take();
      if (!frame) return best; // end of stream: the last frame stands

      const t = frame.timestamp / 1e6;
      if (best && t > target + 1e-6) {
        // Overshot. Keep it for the next step forward rather than re-seeking.
        ahead = frame;
        return best;
      }
      const stored = cache.put(keyOf(t), frame);
      head = t;
      best = stored;

      if (seq !== latest) return best; // superseded: answer with what we have
    }
  };

  return {
    asset,

    async frameAt(mediaTime, signal) {
      if (closed) return null;
      if (signal?.aborted) return current;

      // The element fallback has no frames to cache; it just parks on a time.
      if (element) {
        const seq = ++latest;
        const run = chain.then(async () => {
          if (closed || seq !== latest) return element;
          await scrubber.seek(Math.max(0, mediaTime));
          return element;
        });
        chain = run.catch(() => undefined);
        return run;
      }

      const seq = ++latest;
      const target = Math.max(0, mediaTime);

      const hit = cache.get(keyOf(target)) ?? cache.nearestBefore(target, frameStep * 0.75);
      if (hit) {
        current = hit;
        cache.pin(keyOf(hit.timestamp / 1e6));
        return hit;
      }

      const run = chain.then(() => decodeTo(target, seq));
      chain = run.catch(() => undefined);
      const frame = await run;
      if (frame) {
        current = frame;
        cache.pin(keyOf(frame.timestamp / 1e6));
      }
      return frame;
    },

    async *frames(from, to, signal) {
      if (closed) return;
      if (typeof VideoFrame !== "function") {
        throw new Error("This browser cannot read video frames for export.");
      }
      // Export gets its own decoder so a preview scrub cannot steal its
      // position out from under it halfway through a render.
      const dec = await openDecoder(blob, engine);
      try {
        await dec.seek(Math.max(0, from));
        for (;;) {
          if (signal?.aborted) return;
          const frame = await dec.next();
          if (!frame) return;
          const t = frame.timestamp / 1e6;
          if (t < from - frameStep * 0.5) {
            frame.close();
            continue;
          }
          if (t >= to - 1e-9) {
            frame.close();
            return;
          }
          let delivered = false;
          try {
            yield frame;
            delivered = true;
          } finally {
            // The consumer owns a frame it received; one it never received
            // (generator returned or threw at the yield) is still ours.
            if (!delivered) frame.close();
          }
        }
      } finally {
        dec.close();
      }
    },

    close() {
      if (closed) return;
      closed = true;
      dropAhead();
      current = null;
      cache.clear();
      scrubber.close();
    },
  };
}

/* ---------------------------------------------------------------------------
   openFrameSource
--------------------------------------------------------------------------- */

async function pickEngine(asset: MediaAsset, blob: Blob): Promise<Engine> {
  const fallback: Engine = { kind: "element", frameRate: frameRateOf(asset) };
  if (typeof VideoDecoder === "undefined") return fallback;
  try {
    const mp4 = await demuxMp4(blob);
    const track = mp4.tracks.find((t) => t.kind === "video");
    if (!track || !track.samples || track.samples.length === 0) return fallback;
    if (!(await canDecodeTrack(track))) return fallback;
    return { kind: "clip", track };
  } catch {
    // Not an MP4, fragmented, or the demuxer choked. The element can still
    // play it, approximately, and that is better than refusing the file.
    return fallback;
  }
}

/**
 * Open a frame supply for an asset. Never throws for a merely awkward file —
 * it falls back to the hidden-element decoder, which reports `exact === false`
 * through `ElementDecoder` — and only throws when the browser cannot open the
 * media at all.
 */
export async function openFrameSource(asset: MediaAsset, blob: Blob): Promise<FrameSource> {
  if (asset.kind === "image") {
    const bitmap = await createImageBitmap(blob);
    return imageSource(asset, bitmap);
  }

  const engine = await pickEngine(asset, blob);
  try {
    const scrubber = await openDecoder(blob, engine);
    return videoSource(asset, blob, engine, scrubber);
  } catch (err) {
    if (engine.kind === "clip") {
      // The decoder said yes to the config and then failed to start. Take the
      // slow road rather than the error dialog.
      const fallback: Engine = { kind: "element", frameRate: frameRateOf(asset) };
      const scrubber = await ElementDecoder.open(blob, { frameRate: fallback.frameRate });
      return videoSource(asset, blob, fallback, scrubber);
    }
    throw err instanceof Error ? err : new Error("That file could not be opened for playback.");
  }
}
