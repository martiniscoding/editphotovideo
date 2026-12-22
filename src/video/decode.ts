/**
 * Turning compressed bytes back into pictures.
 *
 * Two engines live here behind one shape. `ClipDecoder` drives a real
 * `VideoDecoder` over samples the MP4 demuxer handed us: it is exact,
 * frame-accurate, and fast enough to scrub. `ElementDecoder` drives a hidden
 * `<video>` by poking `currentTime`: it works on anything the browser can
 * play at all — WebM, Ogg, odd MOV flavours — and it is slower and lands on
 * roughly the frame you asked for rather than exactly it. Callers pick by
 * reading `exact`, not by branching on the class.
 *
 * The non-obvious decision is the reorder window. A stream with B-frames hands
 * decoded frames back in decode order, not presentation order, so emitting
 * them as they arrive makes a scrub jump backwards. We buffer a few and sort
 * by timestamp — but only when the sample table actually shows cts != dts,
 * because paying several frames of latency on the common all-P stream would
 * make every scrub step feel a beat late.
 */
import { readSamples, type Mp4Sample, type Mp4Track } from "./mp4/demux";

/** Hard ceiling on frames in flight inside the decoder. */
const MAX_QUEUE = 8;
/** Frames buffered before we trust presentation order, on a B-frame stream. */
const REORDER_WINDOW = 8;
/** Samples fetched from the blob in one read. */
const READ_BATCH = 48;

/** What both engines promise. Callers code against this, never the classes. */
export interface DecoderLike {
  /** False when timestamps are approximate and seeks land near, not on. */
  readonly exact: boolean;
  /** Position the stream so the next `next()` returns the frame at or before `time`. */
  seek(time: number): Promise<void>;
  /** The next frame in presentation order, or null at the end of the stream. */
  next(): Promise<VideoFrame | null>;
  close(): void;
}

/* ---------------------------------------------------------------------------
   Capability probes
--------------------------------------------------------------------------- */

export async function canDecode(codec: string): Promise<boolean> {
  if (typeof VideoDecoder === "undefined" || !codec) return false;
  try {
    const support = await VideoDecoder.isConfigSupported({ codec });
    return support.supported === true;
  } catch {
    return false;
  }
}

function configFor(track: Mp4Track): VideoDecoderConfig {
  const config: VideoDecoderConfig = {
    codec: track.codec,
    codedWidth: track.width > 0 ? track.width : undefined,
    codedHeight: track.height > 0 ? track.height : undefined,
    optimizeForLatency: true,
  };
  if (track.description && track.description.byteLength > 0) {
    config.description = track.description;
  }
  return config;
}

/** Like `canDecode`, but with the real width/height/description of the track. */
export async function canDecodeTrack(track: Mp4Track): Promise<boolean> {
  if (typeof VideoDecoder === "undefined") return false;
  try {
    const support = await VideoDecoder.isConfigSupported(configFor(track));
    return support.supported === true;
  } catch {
    return false;
  }
}

/* ---------------------------------------------------------------------------
   ClipDecoder — the WebCodecs path
--------------------------------------------------------------------------- */

export class ClipDecoder implements DecoderLike {
  readonly exact = true;
  readonly track: Mp4Track;

  private readonly blob: Blob;
  private readonly samples: Mp4Sample[];
  private readonly reorder: number;
  private decoder: VideoDecoder;
  private config: VideoDecoderConfig;

  /** Frames the decoder has produced but we have not handed out. */
  private queue: VideoFrame[] = [];
  /** Index of the next sample to feed. */
  private cursor = 0;
  /** Set by `seek`: anything earlier than this is decoded but not emitted. */
  private emitFrom = -Infinity;
  private flushed = false;
  private failure: Error | null = null;
  private closed = false;

  /** Bytes read ahead of the cursor, keyed by sample index. */
  private bytes = new Map<number, Uint8Array>();
  private waiters: (() => void)[] = [];

  private constructor(blob: Blob, track: Mp4Track) {
    this.blob = blob;
    this.track = track;
    this.samples = track.samples ?? [];
    this.reorder = this.samples.some((s) => Math.abs(s.cts - s.dts) > 1e-6)
      ? REORDER_WINDOW
      : 0;
    this.config = configFor(track);
    this.decoder = this.build();
  }

  static async open(blob: Blob, track: Mp4Track): Promise<ClipDecoder> {
    if (typeof VideoDecoder === "undefined") {
      throw new Error("This browser has no WebCodecs video decoder.");
    }
    if (!track.samples || track.samples.length === 0) {
      throw new Error("That video track has no frames in it.");
    }
    if (!(await canDecodeTrack(track))) {
      throw new Error(`This browser cannot decode ${track.codec || "that codec"}.`);
    }
    const dec = new ClipDecoder(blob, track);
    dec.decoder.configure(dec.config);
    return dec;
  }

  private build(): VideoDecoder {
    const decoder = new VideoDecoder({
      output: (frame) => {
        if (this.closed) {
          frame.close();
          return;
        }
        this.queue.push(frame);
        this.wake();
      },
      error: (err: DOMException) => {
        this.failure = new Error(err.message || "The video decoder failed.");
        this.wake();
      },
    });
    decoder.ondequeue = () => this.wake();
    return decoder;
  }

  private wake(): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const w of waiters) w();
  }

  /**
   * Park until the decoder makes progress. The timeout is a safety net: some
   * builds do not fire `dequeue` for the very last chunks, and a scrub that
   * hangs forever is worse than one that spins a little.
   */
  private progress(): Promise<void> {
    return new Promise((resolve) => {
      let done = false;
      const fire = () => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        resolve();
      };
      this.waiters.push(fire);
      const timer = window.setTimeout(fire, 50);
    });
  }

  /** Sample bytes, read in batches so we are not doing one Blob slice a frame. */
  private async bytesFor(index: number): Promise<Uint8Array> {
    const cached = this.bytes.get(index);
    if (cached) {
      this.bytes.delete(index);
      return cached;
    }
    const end = Math.min(this.samples.length, index + READ_BATCH);
    const slice = this.samples.slice(index, end);
    const datas = await readSamples(this.blob, slice);
    for (let i = 1; i < datas.length; i++) this.bytes.set(index + i, datas[i]);
    if (datas.length === 0) throw new Error("Could not read that video's data.");
    return datas[0];
  }

  private async feedOne(): Promise<void> {
    const sample = this.samples[this.cursor];
    const data = await this.bytesFor(this.cursor);
    this.cursor++;
    if (this.closed) return;
    while (!this.closed && this.decoder.state === "configured" && this.decoder.decodeQueueSize > MAX_QUEUE) {
      await this.progress();
      if (this.failure) throw this.failure;
    }
    if (this.closed || this.decoder.state !== "configured") return;
    this.decoder.decode(
      new EncodedVideoChunk({
        type: sample.sync ? "key" : "delta",
        timestamp: Math.round(sample.cts * 1e6),
        duration: Math.max(0, Math.round(sample.duration * 1e6)),
        data,
      }),
    );
  }

  /**
   * Find the keyframe at or before `time`, throw away everything in flight and
   * decode forward from it. Frames between the keyframe and the one the caller
   * actually asked for are decoded (they have to be) but never emitted.
   */
  async seek(time: number): Promise<void> {
    if (this.closed) return;
    if (this.failure) throw this.failure;

    let keyIndex = 0;
    let keepFrom = -Infinity;
    for (let i = 0; i < this.samples.length; i++) {
      const s = this.samples[i];
      if (s.cts <= time + 1e-6) {
        if (s.cts > keepFrom) keepFrom = s.cts;
        if (s.sync) keyIndex = i;
      }
    }
    // Everything is after `time`: start from the very first frame.
    if (keepFrom === -Infinity) {
      keyIndex = 0;
      keepFrom = this.samples[0]?.cts ?? 0;
    }

    this.drain();
    this.bytes.clear();
    try {
      this.decoder.reset();
    } catch {
      this.decoder = this.build();
    }
    if (this.decoder.state !== "configured") this.decoder.configure(this.config);
    this.cursor = keyIndex;
    this.emitFrom = keepFrom - 1e-6;
    this.flushed = false;
  }

  async next(): Promise<VideoFrame | null> {
    if (this.closed) return null;
    for (;;) {
      if (this.failure) throw this.failure;

      while (
        !this.closed &&
        this.queue.length <= this.reorder &&
        this.cursor < this.samples.length
      ) {
        await this.feedOne();
        if (this.failure) throw this.failure;
      }

      if (this.cursor >= this.samples.length && !this.flushed) {
        this.flushed = true;
        try {
          if (this.decoder.state === "configured") await this.decoder.flush();
        } catch {
          // A flush that rejects after a reset is normal; anything real has
          // already landed in `failure`.
        }
        if (this.failure) throw this.failure;
      }

      if (this.closed) return null;
      if (this.queue.length === 0) return null;

      if (this.reorder > 0) this.queue.sort((a, b) => a.timestamp - b.timestamp);
      const frame = this.queue.shift();
      if (!frame) return null;

      if (frame.timestamp / 1e6 < this.emitFrom) {
        frame.close();
        continue;
      }
      return frame;
    }
  }

  private drain(): void {
    for (const f of this.queue) f.close();
    this.queue = [];
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.drain();
    this.bytes.clear();
    try {
      if (this.decoder.state !== "closed") this.decoder.close();
    } catch {
      /* already gone */
    }
    this.wake();
  }
}

/* ---------------------------------------------------------------------------
   ElementDecoder — the "whatever the browser can play" path
--------------------------------------------------------------------------- */

export type ElementDecoderOptions = {
  /** Step size for `next()`. Defaults to 30 when the probe found nothing. */
  frameRate?: number;
};

export class ElementDecoder implements DecoderLike {
  readonly exact = false;
  /** True when we can hand back `VideoFrame`s rather than the element itself. */
  readonly canMakeFrames: boolean = typeof VideoFrame === "function";
  readonly element: HTMLVideoElement;

  private readonly url: string;
  private readonly step: number;
  private time = 0;
  private pending = true;
  private closed = false;

  private constructor(el: HTMLVideoElement, url: string, frameRate: number) {
    this.element = el;
    this.url = url;
    this.step = 1 / (frameRate > 0 ? frameRate : 30);
  }

  static async open(blob: Blob, opts: ElementDecoderOptions = {}): Promise<ElementDecoder> {
    const url = URL.createObjectURL(blob);
    const el = document.createElement("video");
    el.preload = "auto";
    el.muted = true;
    el.playsInline = true;
    el.crossOrigin = "anonymous";
    el.src = url;
    const ok = await waitFor(el, ["loadedmetadata", "error"], 20000);
    if (ok !== "loadedmetadata") {
      URL.revokeObjectURL(url);
      el.removeAttribute("src");
      el.load();
      throw new Error("This browser cannot play that file.");
    }
    return new ElementDecoder(el, url, opts.frameRate ?? 0);
  }

  get duration(): number {
    const d = this.element.duration;
    return Number.isFinite(d) && d > 0 ? d : 0;
  }

  async seek(time: number): Promise<void> {
    if (this.closed) return;
    const d = this.duration;
    const target = Math.max(0, d > 0 ? Math.min(time, Math.max(0, d - 1e-3)) : time);
    await this.goTo(target);
    this.pending = true;
  }

  private async goTo(target: number): Promise<void> {
    const el = this.element;
    if (Math.abs(el.currentTime - target) < 1e-4 && el.readyState >= 2) {
      this.time = el.currentTime;
      return;
    }
    try {
      el.currentTime = target;
    } catch {
      return;
    }
    await waitFor(el, ["seeked", "error"], 5000);
    // `seeked` fires before the new frame is necessarily presentable; one
    // frame callback is the cheapest way to know the pixels are really there.
    if (typeof el.requestVideoFrameCallback === "function") {
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(resolve, 200);
        el.requestVideoFrameCallback(() => {
          window.clearTimeout(timer);
          resolve();
        });
      });
    }
    this.time = el.currentTime;
  }

  async next(): Promise<VideoFrame | null> {
    if (this.closed) return null;
    if (!this.pending) {
      const d = this.duration;
      const nextTime = this.time + this.step;
      if (d > 0 && nextTime >= d - 1e-4) return null;
      await this.goTo(nextTime);
    }
    this.pending = false;
    if (!this.canMakeFrames) return null;
    try {
      return new VideoFrame(this.element, {
        timestamp: Math.round(this.time * 1e6),
        duration: Math.round(this.step * 1e6),
      });
    } catch {
      return null;
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.element.pause();
    } catch {
      /* nothing to pause */
    }
    this.element.removeAttribute("src");
    this.element.load();
    URL.revokeObjectURL(this.url);
  }
}

function waitFor(target: EventTarget, events: string[], timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    let done = false;
    const handlers: Record<string, () => void> = {};
    const finish = (name: string | null) => {
      if (done) return;
      done = true;
      for (const e of events) target.removeEventListener(e, handlers[e]);
      window.clearTimeout(timer);
      resolve(name);
    };
    for (const e of events) {
      handlers[e] = () => finish(e);
      target.addEventListener(e, handlers[e]);
    }
    const timer = window.setTimeout(() => finish(null), timeoutMs);
  });
}
