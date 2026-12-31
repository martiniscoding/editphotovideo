/**
 * Turning frames into compressed chunks.
 *
 * `export.ts` produces a finished picture per output frame and a single mixed
 * `AudioBuffer`; the muxers in `mp4/` want `EncodedVideoChunk`s with an
 * `avcC`/`hvcC` description attached. Everything in between — picking a codec
 * string the browser will actually accept, driving `VideoEncoder` without
 * flooding its queue, slicing an `AudioBuffer` into `AudioData` — lives here.
 *
 * The one non-obvious decision: a codec *id* ("avc") is not a codec *string*.
 * `avc1.42E01E` is Baseline level 3.0 and a browser will refuse it for 1080p;
 * `avc1.640034` is High level 5.2 and old hardware will refuse that. So the
 * codec string is computed from the actual width/height/fps through the real
 * H.264/HEVC/VP9/AV1 level tables, and then every candidate is run past
 * `isConfigSupported` before we commit. Guessing one constant string is the
 * single most common reason a browser exporter "works on my machine".
 *
 * Second decision: `avc: { format: "avc" }`. WebCodecs defaults to Annex-B
 * (start-code separated NALs) which is what you want for streaming and exactly
 * what an MP4 cannot hold. Asking for "avc" gets length-prefixed NALs plus a
 * real `decoderConfig.description` in the first chunk's metadata, which is the
 * `avcC` box the muxer needs. Without it, the file plays nowhere.
 */

import { measureAudioPriming } from "./priming";
import type {
  AudioCodecId,
  Capabilities,
  ContainerId,
  ExportSettings,
  VideoCodecId,
} from "./types";

/* ---------------------------------------------------------------------------
   Codec strings
--------------------------------------------------------------------------- */

/** VP8 is not a project-level choice; it only ever appears as a last resort. */
export type EncodeCodecId = VideoCodecId | "vp8";

/** H.264 levels, as (level_idc, max macroblocks per second, max MBs per frame). */
const AVC_LEVELS: ReadonlyArray<readonly [number, number, number]> = [
  [0x1e, 40500, 1620], //  3.0  — 720x480@30
  [0x1f, 108000, 3600], // 3.1  — 1280x720@30
  [0x20, 216000, 5120], // 3.2
  [0x28, 245760, 8192], // 4.0  — 1920x1080@30
  [0x29, 245760, 8192], // 4.1
  [0x2a, 522240, 8704], // 4.2  — 1920x1080@60
  [0x32, 589824, 22080], // 5.0
  [0x33, 983040, 36864], // 5.1  — 3840x2160@30
  [0x34, 2073600, 36864], // 5.2 — 3840x2160@60
  [0x3c, 4177920, 139264], // 6.0 — 8K
  [0x3d, 8355840, 139264], // 6.1
  [0x3e, 16711680, 139264], // 6.2
];

function avcLevel(width: number, height: number, fps: number): number {
  const mbs = Math.ceil(width / 16) * Math.ceil(height / 16);
  const rate = mbs * Math.max(1, fps);
  for (const [idc, maxRate, maxMbs] of AVC_LEVELS) {
    if (mbs <= maxMbs && rate <= maxRate) return idc;
  }
  return 0x3e;
}

/**
 * H.264. Baseline is only worth asking for at small sizes where ancient
 * hardware decoders still matter; anything that looks like real video gets
 * High profile, which is both better looking and universally supported now.
 */
function avcString(width: number, height: number, fps: number): string {
  const level = avcLevel(width, height, fps);
  const hex = level.toString(16).toUpperCase().padStart(2, "0");
  const small = width * height <= 640 * 480;
  return small ? `avc1.42E0${hex}` : `avc1.6400${hex}`;
}

/** HEVC Main profile, main tier. The level digits are level * 30. */
function hevcString(width: number, height: number, fps: number): string {
  const px = width * height;
  const rate = px * Math.max(1, fps);
  // Thresholds are the HEVC Main-tier luma sample-rate limits, rounded down.
  let level = 120; // 4.0
  if (rate > 534_773_760) level = 180; // 6.0  — 8K
  else if (rate > 267_386_880) level = 156; // 5.2 — 4K120
  else if (rate > 133_693_440) level = 153; // 5.1 — 4K60
  else if (rate > 66_846_720) level = 150; // 5.0 — 4K30
  else if (rate > 33_423_360) level = 123; // 4.1 — 1080p60
  return `hvc1.1.6.L${level}.B0`;
}

/** VP9 profile 0 (8-bit 4:2:0). Level is picked from the sample-rate table. */
function vp9String(width: number, height: number, fps: number): string {
  const px = width * height;
  const rate = px * Math.max(1, fps);
  const table: ReadonlyArray<readonly [string, number, number]> = [
    ["21", 245_760, 9_216_000],
    ["30", 552_960, 20_736_000],
    ["31", 983_040, 36_864_000],
    ["40", 2_228_224, 83_558_400],
    ["41", 2_228_224, 160_432_128],
    ["50", 8_912_896, 311_951_360],
    ["51", 8_912_896, 588_251_136],
    ["52", 8_912_896, 1_176_502_272],
    ["60", 35_651_584, 1_176_502_272],
  ];
  for (const [id, maxPx, maxRate] of table) {
    if (px <= maxPx && rate <= maxRate) return `vp09.00.${id}.08`;
  }
  return "vp09.00.61.08";
}

/** AV1 Main profile, 8-bit. Level index is (major - 2) * 4 + minor. */
function av1String(width: number, height: number, fps: number): string {
  const px = width * height;
  const rate = px * Math.max(1, fps);
  let idx = 8; // 4.0
  if (rate > 1_065_369_600) idx = 16; // 6.0
  else if (rate > 530_841_600) idx = 13; // 5.1
  else if (rate > 265_420_800) idx = 12; // 5.0
  else if (rate > 69_324_800) idx = 9; // 4.1
  const pad = idx.toString().padStart(2, "0");
  return `av01.0.${pad}M.08`;
}

/** The WebCodecs codec string for this id at this size and rate. */
export function codecStringFor(
  id: EncodeCodecId,
  width: number,
  height: number,
  fps: number,
): string {
  switch (id) {
    case "avc":
      return avcString(width, height, fps);
    case "hevc":
      return hevcString(width, height, fps);
    case "vp9":
      return vp9String(width, height, fps);
    case "av1":
      return av1String(width, height, fps);
    case "vp8":
      return "vp8";
  }
}

export function audioCodecString(id: AudioCodecId): string {
  return id === "aac" ? "mp4a.40.2" : "opus";
}

/**
 * The codec this browser will most likely settle on, without asking it.
 *
 * `pickVideoCodec` is the authority, but it is async — it queries the encoder
 * — so a dialog cannot call it while painting. This mirrors its fallback
 * order against the capability list we already probed at startup, which is
 * enough for a label. Used for the filename preview, which otherwise promised
 * `.webm` to a Safari user whose export would actually land as `.mp4`.
 */
export function likelyVideoCodec(
  wanted: EncodeCodecId,
  caps: Capabilities | null,
): EncodeCodecId {
  if (!caps || !caps.webCodecs) return wanted;
  const order: EncodeCodecId[] = [wanted, "avc", "hevc", "vp9", "vp8"];
  return order.find((id) => caps.encodeVideo.includes(id as VideoCodecId)) ?? wanted;
}

/** Containers each codec can legally live in, so we never mux an illegal pair. */
export function containerFor(id: EncodeCodecId, wanted: ContainerId): ContainerId {
  if (id === "vp8") return "webm";
  if (id === "hevc") return "mp4";
  // VP9 and AV1 are legal inside MP4 by the letter of the spec, and honouring
  // an MP4 request for them produced a file that Chrome plays and almost
  // nothing else will: macOS itself reports `playable=false` for VP9-in-MP4.
  // A user who exported one got something called `.mp4` that every upload form
  // refused. An honest `.webm` is worse to receive and far better to be given,
  // because the name tells you what you have before you try to use it.
  if (id === "av1") return "webm";
  if (id === "vp9") return "webm";
  return "mp4"; // H.264 in WebM is not a thing anybody can play
}

/* ---------------------------------------------------------------------------
   Choosing a codec that this browser will really take
--------------------------------------------------------------------------- */

export type CodecChoice = {
  id: EncodeCodecId;
  codec: string;
  container: ContainerId;
  /** True when we could not honour the requested codec. */
  degraded: boolean;
  /** Human sentence for the export dialog, always safe to show. */
  note: string;
};

const CODEC_LABEL: Record<EncodeCodecId, string> = {
  avc: "H.264",
  hevc: "HEVC",
  vp9: "VP9",
  av1: "AV1",
  vp8: "VP8",
};

/**
 * Ask the browser, in order of preference, which codec it will encode.
 *
 * Whatever was asked for first, then H.264 -> HEVC -> VP9 -> VP8. H.264 leads
 * the fallback because it is the only one of the five that every upload form,
 * phone and editing program accepts. HEVC used to sit ahead of it, which meant
 * a Safari user asking for VP9 silently received HEVC-in-MP4 — a file their own
 * machine plays and most services reject. Falling back should move towards the
 * most compatible thing available, not the most advanced.
 */
export async function pickVideoCodec(
  settings: ExportSettings,
  caps: Capabilities,
): Promise<CodecChoice | null> {
  const order: EncodeCodecId[] = [settings.videoCodec, "avc", "hevc", "vp9", "vp8"];
  const seen = new Set<EncodeCodecId>();
  const { width, height, frameRate } = settings;

  if (!caps.webCodecs || typeof VideoEncoder === "undefined") return null;

  for (const id of order) {
    if (seen.has(id)) continue;
    seen.add(id);
    const codec = codecStringFor(id, width, height, frameRate);
    const container = containerFor(id, settings.container);
    let ok = false;
    try {
      const res = await VideoEncoder.isConfigSupported({
        codec,
        width,
        height,
        framerate: frameRate,
        bitrate: Math.max(100_000, settings.bitrate || 4_000_000),
        ...(id === "avc" ? { avc: { format: "avc" as const } } : {}),
      });
      ok = res.supported === true;
    } catch {
      ok = false;
    }
    if (!ok) continue;
    const degraded = id !== settings.videoCodec;
    return {
      id,
      codec,
      container,
      degraded,
      note: degraded
        ? `${CODEC_LABEL[settings.videoCodec]} is not available for encoding in this browser — exporting as ${CODEC_LABEL[id]} instead.`
        : `Encoding ${CODEC_LABEL[id]} (${codec}).`,
    };
  }
  return null;
}

/* ---------------------------------------------------------------------------
   Video
--------------------------------------------------------------------------- */

export type VideoChunkSink = (
  chunk: EncodedVideoChunk,
  meta: EncodedVideoChunkMetadata | undefined,
) => void;

/** Above this, the encoder is already behind and we stop handing it work. */
const MAX_QUEUE = 6;

/**
 * A `VideoEncoder` with backpressure, keyframe scheduling and an error channel
 * that does not reject into the middle of a frame loop.
 */
export class VideoTrackEncoder {
  readonly codec: string;
  readonly container: ContainerId;
  readonly degraded: boolean;
  readonly note: string;

  private enc: VideoEncoder;
  private sink: VideoChunkSink;
  private failure: Error | null = null;
  private readonly keyEvery: number;
  private closed = false;

  private constructor(
    choice: CodecChoice,
    settings: ExportSettings,
    sink: VideoChunkSink,
  ) {
    this.codec = choice.codec;
    this.container = choice.container;
    this.degraded = choice.degraded;
    this.note = choice.note;
    this.sink = sink;
    this.keyEvery = Math.max(
      1,
      Math.round(Math.max(0.5, settings.keyframeInterval) * settings.frameRate),
    );
    this.enc = new VideoEncoder({
      output: (chunk, meta) => this.sink(chunk, meta),
      error: (e: DOMException) => {
        this.failure = new Error(e.message || "The video encoder failed.");
      },
    });
  }

  /**
   * Returns null when nothing in the fallback chain is supported — the caller
   * should drop to `RecorderEncoder` rather than treat that as an error.
   */
  static async create(
    settings: ExportSettings,
    caps: Capabilities,
    sink: VideoChunkSink,
  ): Promise<VideoTrackEncoder | null> {
    const choice = await pickVideoCodec(settings, caps);
    if (!choice) return null;
    const self = new VideoTrackEncoder(choice, settings, sink);
    const config: VideoEncoderConfig = {
      codec: choice.codec,
      width: settings.width,
      height: settings.height,
      framerate: settings.frameRate,
      bitrate: Math.max(100_000, Math.round(settings.bitrate)),
      // "quality" tells the encoder it may buffer and look ahead; the whole
      // point of an offline export is that we are not in a hurry.
      latencyMode: "quality",
      hardwareAcceleration: "no-preference",
      bitrateMode: settings.rateControl === "bitrate" ? "constant" : "variable",
      contentHint: "detail",
      ...(choice.id === "avc" ? { avc: { format: "avc" as const } } : {}),
    };
    try {
      self.enc.configure(config);
    } catch {
      self.dispose();
      return null;
    }
    return self;
  }

  /** How many frames the encoder has not got round to yet. */
  get queued(): number {
    return this.enc.encodeQueueSize;
  }

  /**
   * Hand over one frame. Awaits if the encoder is behind, so a caller that
   * `await`s every frame can never run the GPU out of memory. The frame is the
   * caller's to close — we do not close it, because the caller usually wants a
   * `finally`.
   */
  async encode(frame: VideoFrame, index: number): Promise<void> {
    this.throwIfFailed();
    if (this.closed) return;
    while (this.enc.encodeQueueSize > MAX_QUEUE) {
      await this.drain();
      this.throwIfFailed();
    }
    this.enc.encode(frame, { keyFrame: index % this.keyEvery === 0 });
  }

  private drain(): Promise<void> {
    return new Promise((resolve) => {
      // `dequeue` fires whenever the queue shrinks; the timeout is the floor
      // for browsers that have the property but not the event.
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        this.enc.removeEventListener("dequeue", finish);
        resolve();
      };
      this.enc.addEventListener("dequeue", finish);
      setTimeout(finish, 8);
    });
  }

  async flush(): Promise<void> {
    this.throwIfFailed();
    if (this.closed) return;
    await this.enc.flush();
    this.throwIfFailed();
  }

  /** Safe to call twice, and safe to call on a cancelled export. */
  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      if (this.enc.state !== "closed") this.enc.close();
    } catch {
      /* already torn down */
    }
  }

  private throwIfFailed(): void {
    if (this.failure) throw this.failure;
  }
}

/* ---------------------------------------------------------------------------
   Audio
--------------------------------------------------------------------------- */

export type AudioChunkSink = (
  chunk: EncodedAudioChunk,
  meta: EncodedAudioChunkMetadata | undefined,
) => void;

/** AAC's native frame. Opus does not care, and 1024 keeps one code path. */
const AUDIO_FRAME = 1024;

export class AudioTrackEncoder {
  readonly codec: string;
  /**
   * Samples of encoder lead-in sitting in front of the real audio, measured
   * at creation. The muxer needs it to write the edit list that hides the
   * padding; `priming.ts` explains why it cannot be a constant.
   */
  primingSamples = 0;

  private enc: AudioEncoder;
  private sink: AudioChunkSink;
  private failure: Error | null = null;
  private closed = false;
  private readonly sampleRate: number;
  private readonly channels: number;

  private constructor(settings: ExportSettings, sink: AudioChunkSink) {
    this.codec = audioCodecString(settings.audioCodec);
    this.sampleRate = settings.sampleRate;
    this.channels = settings.channels;
    this.sink = sink;
    this.enc = new AudioEncoder({
      output: (chunk, meta) => this.sink(chunk, meta),
      error: (e: DOMException) => {
        this.failure = new Error(e.message || "The audio encoder failed.");
      },
    });
  }

  static async create(
    settings: ExportSettings,
    sink: AudioChunkSink,
  ): Promise<AudioTrackEncoder | null> {
    if (typeof AudioEncoder === "undefined") return null;
    const self = new AudioTrackEncoder(settings, sink);
    const config: AudioEncoderConfig = {
      codec: self.codec,
      sampleRate: settings.sampleRate,
      numberOfChannels: settings.channels,
      bitrate: Math.max(32_000, Math.round(settings.audioBitrate)),
    };
    try {
      const probe = await AudioEncoder.isConfigSupported(config);
      if (probe.supported !== true) {
        self.dispose();
        return null;
      }
      self.enc.configure(config);
    } catch {
      self.dispose();
      return null;
    }
    // Measured here, before a single chunk exists, because the muxers read
    // the answer synchronously while writing their headers and the first
    // chunk is the earliest moment they could need it.
    self.primingSamples = await measureAudioPriming(config);
    return self;
  }

  /**
   * Walk an `AudioBuffer` in 1024-sample slices. Timestamps are derived from
   * the absolute sample index rather than accumulated, so a long export cannot
   * drift the audio away from the picture.
   */
  async encodeBuffer(
    buffer: AudioBuffer,
    onProgress: (fraction: number) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    this.throwIfFailed();
    const total = buffer.length;
    const ch = Math.min(this.channels, buffer.numberOfChannels);
    const planes: Float32Array[] = [];
    for (let c = 0; c < ch; c++) planes.push(buffer.getChannelData(c));
    // Mono source into a stereo export: duplicate rather than go silent.
    while (planes.length < this.channels) planes.push(planes[0]);

    const scratch = new Float32Array(AUDIO_FRAME * this.channels);
    for (let off = 0; off < total; off += AUDIO_FRAME) {
      if (signal?.aborted) return;
      const n = Math.min(AUDIO_FRAME, total - off);
      // "f32-planar" wants the channels laid end to end, not interleaved.
      for (let c = 0; c < this.channels; c++) {
        const src = planes[c];
        const base = c * n;
        for (let i = 0; i < n; i++) scratch[base + i] = src[off + i];
      }
      const data = new AudioData({
        format: "f32-planar",
        sampleRate: this.sampleRate,
        numberOfFrames: n,
        numberOfChannels: this.channels,
        timestamp: Math.round((off * 1e6) / this.sampleRate),
        data: scratch.subarray(0, n * this.channels),
      });
      try {
        this.enc.encode(data);
      } finally {
        data.close();
      }
      if (off % (AUDIO_FRAME * 64) === 0) {
        onProgress(total > 0 ? off / total : 1);
        await new Promise((r) => setTimeout(r));
        this.throwIfFailed();
      }
    }
    onProgress(1);
  }

  async flush(): Promise<void> {
    this.throwIfFailed();
    if (this.closed) return;
    await this.enc.flush();
    this.throwIfFailed();
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      if (this.enc.state !== "closed") this.enc.close();
    } catch {
      /* already torn down */
    }
  }

  private throwIfFailed(): void {
    if (this.failure) throw this.failure;
  }
}

/* ---------------------------------------------------------------------------
   The MediaRecorder fallback

   No WebCodecs means no frame-accurate encoding: MediaRecorder records a
   stream in real time, so a two-minute video takes two minutes and the frame
   rate is whatever the machine managed. We still prefer it to refusing to
   export, but the caller must tell the user — `realtime` is there to be shown.
--------------------------------------------------------------------------- */

export type RecorderOptions = {
  /** The canvas the export loop draws each finished frame into. */
  canvas: HTMLCanvasElement;
  settings: ExportSettings;
  /** Mixed audio to play alongside the capture, or null for a silent file. */
  audio: AudioBuffer | null;
};

const RECORDER_MIMES: Record<ContainerId, string[]> = {
  mp4: [
    'video/mp4;codecs="avc1.640028,mp4a.40.2"',
    'video/mp4;codecs="avc1.42E01E"',
    "video/mp4",
  ],
  webm: [
    'video/webm;codecs="vp9,opus"',
    'video/webm;codecs="vp8,opus"',
    "video/webm",
  ],
};

export class RecorderEncoder {
  readonly realtime = true as const;
  readonly mimeType: string;
  readonly container: ContainerId;

  private rec: MediaRecorder;
  private parts: Blob[] = [];
  private stream: MediaStream;
  private audioCtx: AudioContext | null = null;
  private audioSrc: AudioBufferSourceNode | null = null;
  private stopped = false;

  private constructor(
    rec: MediaRecorder,
    stream: MediaStream,
    mime: string,
    container: ContainerId,
  ) {
    this.rec = rec;
    this.stream = stream;
    this.mimeType = mime;
    this.container = container;
    this.rec.ondataavailable = (e: BlobEvent) => {
      if (e.data && e.data.size > 0) this.parts.push(e.data);
    };
  }

  /** The best container MediaRecorder will write here, or null if it will not. */
  static supportedMime(container: ContainerId): string | null {
    if (typeof MediaRecorder === "undefined") return null;
    const order = [...RECORDER_MIMES[container], ...RECORDER_MIMES[container === "mp4" ? "webm" : "mp4"]];
    for (const m of order) {
      try {
        if (MediaRecorder.isTypeSupported(m)) return m;
      } catch {
        /* older implementations throw instead of returning false */
      }
    }
    return null;
  }

  static create(opts: RecorderOptions): RecorderEncoder | null {
    const { canvas, settings, audio } = opts;
    if (typeof MediaRecorder === "undefined") return null;
    if (typeof canvas.captureStream !== "function") return null;
    const mime = RecorderEncoder.supportedMime(settings.container);
    if (!mime) return null;
    const container: ContainerId = mime.startsWith("video/mp4") ? "mp4" : "webm";

    let stream: MediaStream;
    try {
      stream = canvas.captureStream(settings.frameRate);
    } catch {
      return null;
    }

    let ctx: AudioContext | null = null;
    let src: AudioBufferSourceNode | null = null;
    if (audio && settings.includeAudio) {
      try {
        ctx = new AudioContext({ sampleRate: audio.sampleRate });
        const dest = ctx.createMediaStreamDestination();
        src = ctx.createBufferSource();
        src.buffer = audio;
        src.connect(dest);
        for (const t of dest.stream.getAudioTracks()) stream.addTrack(t);
      } catch {
        ctx?.close().catch(() => undefined);
        ctx = null;
        src = null;
      }
    }

    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(stream, {
        mimeType: mime,
        videoBitsPerSecond: Math.max(100_000, Math.round(settings.bitrate)),
        audioBitsPerSecond: Math.max(32_000, Math.round(settings.audioBitrate)),
      });
    } catch {
      ctx?.close().catch(() => undefined);
      return null;
    }

    const self = new RecorderEncoder(rec, stream, mime, container);
    self.audioCtx = ctx;
    self.audioSrc = src;
    return self;
  }

  start(): void {
    this.rec.start(1000);
    if (this.audioSrc && this.audioCtx) {
      this.audioSrc.start(this.audioCtx.currentTime);
    }
  }

  async stop(): Promise<Blob> {
    if (this.stopped) return new Blob(this.parts, { type: this.mimeType });
    this.stopped = true;
    const done = new Promise<void>((resolve) => {
      this.rec.onstop = () => resolve();
    });
    try {
      if (this.rec.state !== "inactive") this.rec.stop();
      else return new Blob(this.parts, { type: this.mimeType });
      await done;
    } finally {
      this.teardown();
    }
    return new Blob(this.parts, { type: this.mimeType });
  }

  /** Cancellation path: throw away whatever was recorded. */
  abort(): void {
    this.stopped = true;
    try {
      if (this.rec.state !== "inactive") this.rec.stop();
    } catch {
      /* nothing to stop */
    }
    this.parts = [];
    this.teardown();
  }

  private teardown(): void {
    try {
      this.audioSrc?.stop();
    } catch {
      /* never started */
    }
    this.audioSrc = null;
    this.audioCtx?.close().catch(() => undefined);
    this.audioCtx = null;
    for (const t of this.stream.getTracks()) t.stop();
  }
}
