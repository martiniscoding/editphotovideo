/**
 * Proxy media: a small stand-in the editor scrubs against.
 *
 * Dragging the playhead over a 4K clip decodes 8.3 megapixels so a ~900 pixel
 * wide monitor can show 0.5 of them. Every NLE solves this the same way and
 * so do we: transcode a 540p copy in the background, scrub against that, and
 * export from the original. Nothing about the document changes, so the
 * picture you line up is still the picture that lands in the file — the proxy
 * exists only between the decoder and the screen.
 *
 * Three decisions worth writing down.
 *
 * First, the proxy is built *lazily and never blocks the import*. The user is
 * editing against the original within a second of dropping the file; the
 * proxy slides in underneath when it is ready, and if it never gets there
 * nothing is broken. A format that makes you wait before you can cut is worse
 * than one that is briefly slow.
 *
 * Second, the proxy is encoded with a half-second keyframe interval. That is
 * a fat file by delivery standards and exactly right for editing: a short GOP
 * is what makes a backwards scrub cheap, because the decoder never has to
 * walk far to find a frame it can start from.
 *
 * Third, proxies are cached in the shared `epv` IndexedDB in a store of their
 * own, opened without pinning a version. Hard-coding a version here would
 * either clobber the photo editor's store or fail outright on a machine where
 * it got there first — the same reasoning, and the same code shape, as
 * `persist.ts`.
 */

import { VideoTrackEncoder } from "./encode";
import { openFrameSource } from "./frames";
import { Mp4Muxer } from "./mp4/mux";
import { Pacer } from "./perf";
import { proxyFor, putProxy, type ProxyRecord } from "./proxy.store";
import { capabilities } from "./quality-caps";
import { NEUTRAL_ENHANCE, type Capabilities, type ExportSettings, type MediaAsset } from "./types";

/* ---------------------------------------------------------------------------
   Policy
--------------------------------------------------------------------------- */

/** Target short edge of a proxy. 540p is the industry's habit for a reason. */
export const PROXY_HEIGHT = 540;

/**
 * Below this ratio the proxy is not worth building: the decode saving scales
 * with the square of the ratio, so at 1.6x the source is only ~2.5x the work
 * of the preview and a minute of transcoding buys very little. At 4K into a
 * 900px monitor the ratio is over 4 and the saving is more than an order of
 * magnitude.
 */
const WORTH_IT = 1.6;

/** Never proxy something already small, whatever the monitor is doing. */
const MIN_SOURCE_LONG_EDGE = 1280;

/** Bits a second for the proxy. 540p for editing does not need more. */
const PROXY_BITRATE = 3_000_000;

/** Keyframe every half second: scrubbing backwards is the point. */
const PROXY_KEYFRAME_SECONDS = 0.5;

/**
 * Should this asset be scrubbed through a proxy?
 *
 * `previewSize` is in device pixels — the size the monitor canvas is actually
 * allocated at, not its CSS box, because that is what the decode is being
 * compared against.
 */
export function shouldProxy(
  asset: MediaAsset,
  previewSize: { w: number; h: number },
): boolean {
  if (asset.kind !== "video" || !asset.hasVideo) return false;
  if (asset.duration <= 0) return false;
  const sourceLong = Math.max(asset.width, asset.height);
  if (sourceLong < MIN_SOURCE_LONG_EDGE) return false;
  if (asset.height <= PROXY_HEIGHT * 1.2) return false;
  const previewLong = Math.max(previewSize.w, previewSize.h);
  if (previewLong <= 0) return false;
  return sourceLong / previewLong >= WORTH_IT;
}

/** Even dimensions at the proxy height, preserving the source aspect. */
export function proxySize(asset: MediaAsset): { width: number; height: number } {
  const srcW = Math.max(2, asset.width);
  const srcH = Math.max(2, asset.height);
  const height = Math.min(srcH, PROXY_HEIGHT);
  const width = Math.max(2, Math.round((height * srcW) / srcH));
  return { width: width - (width % 2), height: height - (height % 2) };
}

/* ---------------------------------------------------------------------------
   Identity and the on-disk cache live in `proxy.store.ts`; re-exported here
   so callers have one import.
--------------------------------------------------------------------------- */

export {
  MAX_PROXY_BYTES,
  clearProxies,
  dropProxy,
  proxyFor,
  proxyKey,
  proxyUsage,
  putProxy,
} from "./proxy.store";
export type { ProxyRecord, ProxyUsage } from "./proxy.store";

/* ---------------------------------------------------------------------------
   Building
--------------------------------------------------------------------------- */

export type BuildOptions = {
  /** Override the target height. Defaults to 540. */
  height?: number;
  /** Already-probed capabilities, so a background build does not re-probe. */
  caps?: Capabilities;
  /** Milliseconds of work between yields. Small, because this runs while editing. */
  budget?: number;
};

export type ProxyBuild =
  | { ok: true; record: ProxyRecord }
  | { ok: false; reason: "unsupported" | "cancelled" | "failed"; message: string };

function proxySettings(width: number, height: number, frameRate: number): ExportSettings {
  return {
    container: "mp4",
    videoCodec: "avc",
    audioCodec: "aac",
    width,
    height,
    frameRate,
    rateControl: "bitrate",
    quality: 50,
    bitrate: PROXY_BITRATE,
    keyframeInterval: PROXY_KEYFRAME_SECONDS,
    audioBitrate: 128_000,
    sampleRate: 48_000,
    channels: 2,
    // A proxy is never listened to; the original supplies the soundtrack and
    // the mix, so there is nothing to gain from carrying audio twice.
    includeAudio: false,
    scaleKernel: "none",
    enhance: { ...NEUTRAL_ENHANCE },
    burnCaptions: false,
    fileName: "proxy",
  };
}

type Surface = {
  canvas: HTMLCanvasElement | OffscreenCanvas;
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
};

function makeSurface(width: number, height: number): Surface | null {
  if (typeof OffscreenCanvas === "function") {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d", { alpha: false });
    if (ctx) return { canvas, ctx };
  }
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { alpha: false });
  return ctx ? { canvas, ctx } : null;
}

/**
 * Transcode a 540p stand-in.
 *
 * Streams through `frames()` — the export decoder path, which opens its own
 * decoder and never fights the scrub decoder for position — downscales on a
 * 2D canvas and re-encodes. Returns an outcome rather than throwing, so a
 * background build can report "failed" without anything having to catch.
 *
 * Original timestamps are carried through unchanged, so a variable-frame-rate
 * source stays in sync with itself and with the original on the timeline.
 */
export async function buildProxy(
  asset: MediaAsset,
  blob: Blob,
  opts: BuildOptions,
  onProgress: (fraction: number) => void,
  signal: AbortSignal,
): Promise<ProxyBuild> {
  if (asset.kind !== "video" || asset.duration <= 0) {
    return { ok: false, reason: "unsupported", message: "Only video is proxied." };
  }
  if (typeof VideoFrame !== "function" || typeof VideoEncoder === "undefined") {
    return { ok: false, reason: "unsupported", message: "This browser cannot transcode." };
  }
  const caps = opts.caps ?? (await capabilities());
  if (!caps.encodeVideo.includes("avc")) {
    // The muxer writes MP4 and the scrub decoder reads MP4; without H.264
    // there is no pair that round-trips, and a proxy nothing can decode is
    // worse than no proxy.
    return { ok: false, reason: "unsupported", message: "No H.264 encoder here." };
  }

  const srcH = Math.max(2, asset.height);
  const srcW = Math.max(2, asset.width);
  const wantH = Math.min(srcH, Math.max(144, opts.height ?? PROXY_HEIGHT));
  const height = wantH - (wantH % 2);
  const rawW = Math.max(2, Math.round((height * srcW) / srcH));
  const width = rawW - (rawW % 2);

  const frameRate = asset.frameRate > 0 ? asset.frameRate : 30;
  const expected = Math.max(1, Math.round(asset.duration * frameRate));

  const surface = makeSurface(width, height);
  if (!surface) {
    return { ok: false, reason: "unsupported", message: "No 2D canvas available." };
  }
  surface.ctx.imageSmoothingEnabled = true;
  surface.ctx.imageSmoothingQuality = "medium";

  const settings = proxySettings(width, height, frameRate);
  const muxer = new Mp4Muxer({ width, height, frameRate });
  const encoder = await VideoTrackEncoder.create(settings, caps, (chunk, meta) => {
    muxer.addVideoChunk(chunk, meta);
  });
  if (!encoder) {
    return { ok: false, reason: "unsupported", message: "The encoder would not configure." };
  }

  // A small budget on purpose: this runs while the user is editing, so it
  // gets out of the way often rather than finishing a few seconds sooner.
  const pacer = new Pacer({ budget: opts.budget ?? 4, paintEvery: 100 });

  const source = await openFrameSource(asset, blob).catch(() => null);
  if (!source) {
    encoder.dispose();
    return { ok: false, reason: "failed", message: "That file could not be decoded." };
  }

  let written = 0;
  try {
    const stream = source.frames(0, asset.duration + 1 / frameRate, signal);
    for await (const frame of stream) {
      if (signal.aborted) {
        frame.close();
        return { ok: false, reason: "cancelled", message: "Cancelled." };
      }
      try {
        surface.ctx.drawImage(frame as CanvasImageSource, 0, 0, width, height);
        const small = new VideoFrame(surface.canvas as CanvasImageSource, {
          timestamp: frame.timestamp,
          duration: frame.duration ?? Math.round(1e6 / frameRate),
        });
        try {
          await encoder.encode(small, written);
        } finally {
          small.close();
        }
        written++;
      } finally {
        // `frames()` hands ownership to us; the source will not close it.
        frame.close();
      }
      if (written % 4 === 0) onProgress(Math.min(0.99, written / expected));
      await pacer.tick();
    }

    if (signal.aborted) return { ok: false, reason: "cancelled", message: "Cancelled." };
    if (written === 0) {
      return { ok: false, reason: "failed", message: "No frames came out of that file." };
    }

    await encoder.flush();
    const out = muxer.finish();
    onProgress(1);
    return {
      ok: true,
      record: {
        width,
        height,
        frameRate,
        duration: asset.duration,
        builtAt: Date.now(),
        blob: out,
      },
    };
  } catch (err) {
    if (signal.aborted) return { ok: false, reason: "cancelled", message: "Cancelled." };
    const message = err instanceof Error ? err.message : "The proxy could not be built.";
    return { ok: false, reason: "failed", message };
  } finally {
    encoder.dispose();
    try {
      source.close();
    } catch {
      /* a source that will not close is not worth failing a cache fill over */
    }
  }
}

/* ---------------------------------------------------------------------------
   The background manager
--------------------------------------------------------------------------- */

export type ProxyState = "none" | "building" | "ready" | "failed";

export type ProxyInfo = {
  state: ProxyState;
  /** 0..1 while building. */
  progress: number;
  /** Why it failed, or what it is doing. Safe to show. */
  note: string;
  /** Pixel size of the proxy, once there is one. */
  width: number;
  height: number;
};

const IDLE: ProxyInfo = { state: "none", progress: 0, note: "", width: 0, height: 0 };

type Slot = ProxyInfo & {
  asset: MediaAsset | null;
  blob: Blob | null;
  controller: AbortController | null;
  /** The original, kept until the build runs. */
  source: { asset: MediaAsset; blob: Blob } | null;
};

/**
 * Owns the proxy for every asset in the project.
 *
 * `request` is fire-and-forget and idempotent: call it whenever an asset or
 * the preview size changes and it will do nothing unless there is work worth
 * doing. `use` is the hot path — synchronous, so the compose loop can ask
 * "proxy or original?" without an await.
 *
 * Only one build runs at a time. Two hardware encoders plus a live decoder
 * plus whatever the user is scrubbing is how a tab runs out of GPU memory,
 * and the second proxy is not urgent.
 */
export class ProxyStore {
  private readonly slots = new Map<string, Slot>();
  private readonly queue: string[] = [];
  private readonly onChange: () => void;
  private draining = false;
  private disposed = false;
  private caps: Capabilities | null = null;

  constructor(onChange: () => void = () => {}) {
    this.onChange = onChange;
  }

  /** Ask for a proxy. Cheap to call on every render; does nothing if pointless. */
  request(asset: MediaAsset, blob: Blob, previewSize: { w: number; h: number }): void {
    if (this.disposed) return;
    const existing = this.slots.get(asset.id);
    if (existing && existing.state !== "none") return;
    if (!shouldProxy(asset, previewSize)) return;
    if (this.queue.includes(asset.id)) return;

    this.slots.set(asset.id, {
      ...IDLE,
      state: "building",
      note: "Preparing a preview copy…",
      asset: null,
      blob: null,
      controller: null,
      source: { asset, blob },
    });
    this.queue.push(asset.id);
    this.onChange();
    void this.drain();
  }

  /**
   * The asset and bytes the preview should decode from, or null to use the
   * original. Synchronous and allocation-free on the common path.
   */
  use(assetId: string): { asset: MediaAsset; blob: Blob } | null {
    const slot = this.slots.get(assetId);
    if (!slot || slot.state !== "ready" || !slot.asset || !slot.blob) return null;
    return { asset: slot.asset, blob: slot.blob };
  }

  stateOf(assetId: string): ProxyState {
    return this.slots.get(assetId)?.state ?? "none";
  }

  infoOf(assetId: string): ProxyInfo {
    const s = this.slots.get(assetId);
    if (!s) return IDLE;
    return {
      state: s.state,
      progress: s.progress,
      note: s.note,
      width: s.width,
      height: s.height,
    };
  }

  /** True when anything on the timeline is currently being scrubbed via a proxy. */
  anyReady(): boolean {
    for (const s of this.slots.values()) if (s.state === "ready") return true;
    return false;
  }

  /** Aggregate for the badge: what is building and how far along. */
  summary(): { building: number; ready: number; failed: number; progress: number } {
    let building = 0;
    let ready = 0;
    let failed = 0;
    let progress = 0;
    for (const s of this.slots.values()) {
      if (s.state === "building") {
        building++;
        progress += s.progress;
      } else if (s.state === "ready") ready++;
      else if (s.state === "failed") failed++;
    }
    return { building, ready, failed, progress: building > 0 ? progress / building : 0 };
  }

  /** Stop building for one asset and forget it. The original keeps working. */
  cancel(assetId: string): void {
    const slot = this.slots.get(assetId);
    if (!slot) return;
    slot.controller?.abort();
    this.slots.delete(assetId);
    const i = this.queue.indexOf(assetId);
    if (i >= 0) this.queue.splice(i, 1);
    this.onChange();
  }

  dispose(): void {
    this.disposed = true;
    for (const slot of this.slots.values()) slot.controller?.abort();
    this.slots.clear();
    this.queue.length = 0;
  }

  private patch(id: string, next: Partial<Slot>): void {
    const slot = this.slots.get(id);
    if (!slot) return;
    Object.assign(slot, next);
    this.onChange();
  }

  /** One build at a time, in request order, until the queue is empty. */
  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      for (;;) {
        const id = this.queue.shift();
        if (id === undefined || this.disposed) return;
        const slot = this.slots.get(id);
        const source = slot?.source;
        if (!slot || !source) continue;
        slot.source = null;
        try {
          await this.run(source.asset, source.blob);
        } catch {
          this.patch(id, {
            state: "failed",
            progress: 0,
            note: "The preview copy could not be built.",
            controller: null,
          });
        }
      }
    } finally {
      this.draining = false;
    }
  }

  private async run(asset: MediaAsset, blob: Blob): Promise<void> {
    const id = asset.id;
    if (this.disposed || !this.slots.has(id)) return;

    const cached = await proxyFor(asset);
    if (this.disposed || !this.slots.has(id)) return;
    if (cached) {
      this.adopt(id, asset, cached, "Using a cached preview copy.");
      return;
    }

    const controller = new AbortController();
    this.patch(id, { controller, note: "Building a preview copy…" });
    if (!this.caps) this.caps = await capabilities();

    const result = await buildProxy(
      asset,
      blob,
      { caps: this.caps },
      (f) => this.patch(id, { progress: f }),
      controller.signal,
    );

    if (this.disposed || !this.slots.has(id)) return;
    if (!result.ok) {
      if (result.reason === "cancelled") {
        this.slots.delete(id);
        this.onChange();
      } else {
        this.patch(id, { state: "failed", progress: 0, note: result.message, controller: null });
      }
      return;
    }

    void putProxy(asset, result.record);
    this.adopt(id, asset, result.record, "Scrubbing a 540p preview copy.");
  }

  private adopt(id: string, asset: MediaAsset, rec: ProxyRecord, note: string): void {
    // A synthetic asset so `openFrameSource` configures a decoder for the
    // small stream. The id is kept so callers can key off it as before; the
    // url is left empty because nothing takes the image path for a video.
    const proxyAsset: MediaAsset = {
      ...asset,
      url: "",
      poster: null,
      size: rec.blob.size,
      width: rec.width,
      height: rec.height,
      frameRate: rec.frameRate,
      hasAudio: false,
      mime: "video/mp4",
      videoCodec: null,
      audioCodec: null,
    };
    this.patch(id, {
      state: "ready",
      progress: 1,
      note,
      width: rec.width,
      height: rec.height,
      asset: proxyAsset,
      blob: rec.blob,
      controller: null,
    });
  }
}
