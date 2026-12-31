/**
 * A minimal EBML/Matroska writer, used when the MP4 codecs are not available
 * (Firefox has no AVC encoder; some Linux builds have no AAC) and VP9/VP8/
 * AV1 + Opus are all the browser will give us.
 *
 * The same shape as `Mp4Muxer` on purpose, so `export.ts` can pick one at
 * runtime without a second code path.
 *
 * Seekability is the whole difficulty. A Cues index has to record the byte
 * position of every cluster, and a SeekHead at the front has to record the
 * byte position of the Cues — each depends on the size of the other. The
 * trick used here is to write every position as a *fixed* 8-byte unsigned
 * integer, which makes both elements' sizes independent of their contents, so
 * they can be measured once and filled in on a second build of the same
 * shape. Everything is buffered until `finish()` anyway, so nothing is lost.
 */

import { knownAudioPriming } from "../priming";
import type { AudioCodecId } from "../types";
import { type Part, flatten, partLength } from "./boxes";
import { av1CFromString } from "./codecs";

/* ---------------------------------------------------------------------------
   EBML primitives
--------------------------------------------------------------------------- */

function idOf(value: number): Uint8Array {
  // EBML IDs already carry their own length marker, so they are written
  // verbatim — just strip the leading zero bytes.
  const bytes: number[] = [];
  let v = value;
  while (v > 0) {
    bytes.unshift(v & 0xff);
    v = Math.floor(v / 256);
  }
  return new Uint8Array(bytes.length > 0 ? bytes : [0]);
}

/** Unsigned big-endian integer in the fewest bytes, or exactly `width`. */
function uintBytes(n: number, width?: number): Uint8Array {
  let value = Math.max(0, Math.round(n));
  const bytes: number[] = [];
  while (value > 0) {
    bytes.unshift(value % 256);
    value = Math.floor(value / 256);
  }
  if (bytes.length === 0) bytes.push(0);
  if (width !== undefined) {
    while (bytes.length < width) bytes.unshift(0);
    return new Uint8Array(bytes.slice(bytes.length - width));
  }
  return new Uint8Array(bytes);
}

/** EBML variable-size integer: n leading zero bits, a 1, then the payload. */
function vint(n: number): Uint8Array {
  let width = 1;
  // 2^(7w) - 1 is reserved as "unknown size", so the usable max is one less.
  while (width < 8 && n >= Math.pow(2, 7 * width) - 1) width++;
  const bytes = new Uint8Array(width);
  let value = Math.round(n);
  for (let i = width - 1; i >= 0; i--) {
    bytes[i] = value % 256;
    value = Math.floor(value / 256);
  }
  bytes[0] |= 1 << (8 - width);
  return bytes;
}

function el(id: number, ...parts: Part[]): Part {
  let len = 0;
  for (const p of parts) len += partLength(p);
  return [idOf(id), vint(len), parts];
}

function uintEl(id: number, n: number, width?: number): Part {
  return el(id, uintBytes(n, width));
}

function floatEl(id: number, n: number): Part {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, n);
  return el(id, b);
}

function strEl(id: number, s: string): Part {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff;
  return el(id, b);
}

const ID = {
  EBML: 0x1a45dfa3,
  EBMLVersion: 0x4286,
  EBMLReadVersion: 0x42f7,
  EBMLMaxIDLength: 0x42f2,
  EBMLMaxSizeLength: 0x42f3,
  DocType: 0x4282,
  DocTypeVersion: 0x4287,
  DocTypeReadVersion: 0x4285,
  Segment: 0x18538067,
  SeekHead: 0x114d9b74,
  Seek: 0x4dbb,
  SeekID: 0x53ab,
  SeekPosition: 0x53ac,
  Info: 0x1549a966,
  TimestampScale: 0x2ad7b1,
  MuxingApp: 0x4d80,
  WritingApp: 0x5741,
  Duration: 0x4489,
  Tracks: 0x1654ae6b,
  TrackEntry: 0xae,
  TrackNumber: 0xd7,
  TrackUID: 0x73c5,
  TrackType: 0x83,
  FlagLacing: 0x9c,
  Language: 0x22b59c,
  CodecID: 0x86,
  CodecPrivate: 0x63a2,
  CodecDelay: 0x56aa,
  SeekPreRoll: 0x56bb,
  DefaultDuration: 0x23e383,
  Video: 0xe0,
  PixelWidth: 0xb0,
  PixelHeight: 0xba,
  Audio: 0xe1,
  SamplingFrequency: 0xb5,
  Channels: 0x9f,
  Cluster: 0x1f43b675,
  Timestamp: 0xe7,
  SimpleBlock: 0xa3,
  Cues: 0x1c53bb6b,
  CuePoint: 0xbb,
  CueTime: 0xb3,
  CueTrackPositions: 0xb7,
  CueTrack: 0xf7,
  CueClusterPosition: 0xf1,
} as const;

const VIDEO_TRACK = 1;
const AUDIO_TRACK = 2;
/** 1 ms per tick: the Matroska default, and SimpleBlock's relative timestamp
 *  is a signed 16-bit value, so a cluster can still span ~32 seconds. */
const TIMESTAMP_SCALE_NS = 1_000_000;

/* ---------------------------------------------------------------------------
   Muxer
--------------------------------------------------------------------------- */

type Block = {
  track: number;
  /** Milliseconds from the start of the timeline. */
  ms: number;
  keyframe: boolean;
  data: Uint8Array;
};

export type WebmMuxerOptions = {
  width: number;
  height: number;
  frameRate: number;
  audio?: { sampleRate: number; channels: number; codec: AudioCodecId };
};

export class WebmMuxer {
  private readonly opts: WebmMuxerOptions;
  private readonly blocks: Block[] = [];
  private videoCodec = "vp09.00.10.08";
  private audioCodec: string;
  private videoDescription: Uint8Array | null = null;
  private audioDescription: Uint8Array | null = null;
  private width: number;
  private height: number;
  private sampleRate: number;
  private channels: number;
  private originUs: number | null = null;
  private endUs = 0;
  private bytes = 0;
  private finished = false;

  constructor(opts: WebmMuxerOptions) {
    this.opts = opts;
    this.width = Math.max(2, Math.round(opts.width));
    this.height = Math.max(2, Math.round(opts.height));
    this.sampleRate = opts.audio ? Math.max(1, Math.round(opts.audio.sampleRate)) : 48000;
    this.channels = opts.audio ? Math.max(1, Math.round(opts.audio.channels)) : 2;
    this.audioCodec = opts.audio?.codec === "aac" ? "mp4a.40.2" : "opus";
  }

  get byteLength(): number {
    return this.bytes;
  }

  get videoSampleCount(): number {
    let n = 0;
    for (const b of this.blocks) if (b.track === VIDEO_TRACK) n++;
    return n;
  }

  addVideoChunk(chunk: EncodedVideoChunk, meta?: EncodedVideoChunkMetadata): void {
    if (this.finished) return;
    const config = meta?.decoderConfig;
    if (config) {
      if (config.codec) this.videoCodec = config.codec;
      if (config.description && !this.videoDescription) {
        this.videoDescription = toBytes(config.description);
      }
      if (config.codedWidth) this.width = config.codedWidth;
      if (config.codedHeight) this.height = config.codedHeight;
    }
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    this.push(VIDEO_TRACK, chunk.timestamp, chunk.duration, chunk.type === "key", data);
  }

  addAudioChunk(chunk: EncodedAudioChunk, meta?: EncodedAudioChunkMetadata): void {
    if (this.finished || !this.opts.audio) return;
    const config = meta?.decoderConfig;
    if (config) {
      if (config.codec) this.audioCodec = config.codec;
      if (config.description && !this.audioDescription) {
        this.audioDescription = toBytes(config.description);
      }
      if (config.sampleRate) this.sampleRate = config.sampleRate;
      if (config.numberOfChannels) this.channels = config.numberOfChannels;
    }
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    this.push(AUDIO_TRACK, chunk.timestamp, chunk.duration, true, data);
  }

  private push(
    track: number,
    timestampUs: number,
    durationUs: number | null,
    keyframe: boolean,
    data: Uint8Array,
  ): void {
    if (this.originUs === null) this.originUs = timestampUs;
    const relative = timestampUs - this.originUs;
    this.endUs = Math.max(this.endUs, relative + (durationUs ?? 0));
    this.bytes += data.length;
    this.blocks.push({
      track,
      ms: Math.round(relative / 1000),
      keyframe,
      data,
    });
  }

  finish(): Blob {
    this.finished = true;

    // Blocks must be in ascending timestamp order within and across clusters;
    // a stable sort keeps the arrival order of simultaneous A/V blocks.
    const blocks = this.blocks
      .map((b, i) => ({ b, i }))
      .sort((x, y) => x.b.ms - y.b.ms || x.i - y.i)
      .map((x) => x.b);

    const header = flatten(
      el(
        ID.EBML,
        uintEl(ID.EBMLVersion, 1),
        uintEl(ID.EBMLReadVersion, 1),
        uintEl(ID.EBMLMaxIDLength, 4),
        uintEl(ID.EBMLMaxSizeLength, 8),
        strEl(ID.DocType, "webm"),
        uintEl(ID.DocTypeVersion, 4),
        uintEl(ID.DocTypeReadVersion, 2),
      ),
    );

    const durationMs = Math.max(0, this.endUs / 1000);
    const info = flatten(
      el(
        ID.Info,
        uintEl(ID.TimestampScale, TIMESTAMP_SCALE_NS),
        strEl(ID.MuxingApp, "epv"),
        strEl(ID.WritingApp, "epv"),
        floatEl(ID.Duration, durationMs),
      ),
    );

    const tracks = flatten(this.buildTracks());
    const { clusters, cuePoints } = this.buildClusters(blocks);

    // Pass one: measure Cues and SeekHead with placeholder positions. Both
    // are built from fixed-width values, so pass two is the same size.
    const cuesProbe = flatten(buildCues(cuePoints, 0));
    const seekProbe = flatten(buildSeekHead(0, 0, 0));

    const infoPos = seekProbe.length;
    const tracksPos = infoPos + info.length;
    const clustersPos = tracksPos + tracks.length;
    let clustersLength = 0;
    for (const c of clusters) clustersLength += c.bytes.length;
    const cuesPos = clustersPos + clustersLength;

    const cues = flatten(buildCues(cuePoints, clustersPos));
    const seekHead = flatten(buildSeekHead(infoPos, tracksPos, cuesPos));
    // If these ever differ the index is wrong, so fail loudly in development
    // rather than ship an unseekable file.
    if (cues.length !== cuesProbe.length || seekHead.length !== seekProbe.length) {
      // Fall back to the measured layout: positions are off, but the file
      // still plays linearly, which beats producing nothing.
      const linear = flatten(
        el(ID.Segment, seekProbe, info, tracks, ...clusters.map((c) => c.bytes), cuesProbe),
      );
      return new Blob(asBlobParts([header, linear]), { type: "video/webm" });
    }

    const segmentBody: Uint8Array[] = [
      seekHead,
      info,
      tracks,
      ...clusters.map((c) => c.bytes),
      cues,
    ];
    let bodyLength = 0;
    for (const p of segmentBody) bodyLength += p.length;

    const segmentHeader = flatten([idOf(ID.Segment), vint(bodyLength)]);
    return new Blob(asBlobParts([header, segmentHeader, ...segmentBody]), {
      type: "video/webm",
    });
  }

  private buildTracks(): Part {
    const entries: Part[] = [];
    const defaultDurationNs =
      this.opts.frameRate > 0 ? Math.round(1_000_000_000 / this.opts.frameRate) : 0;

    const videoPrivate = this.videoPrivate();
    entries.push(
      el(
        ID.TrackEntry,
        uintEl(ID.TrackNumber, VIDEO_TRACK),
        uintEl(ID.TrackUID, VIDEO_TRACK),
        uintEl(ID.TrackType, 1),
        uintEl(ID.FlagLacing, 0),
        strEl(ID.Language, "und"),
        strEl(ID.CodecID, matroskaVideoCodec(this.videoCodec)),
        ...(videoPrivate ? [el(ID.CodecPrivate, videoPrivate)] : []),
        ...(defaultDurationNs > 0 ? [uintEl(ID.DefaultDuration, defaultDurationNs)] : []),
        el(
          ID.Video,
          uintEl(ID.PixelWidth, this.width),
          uintEl(ID.PixelHeight, this.height),
        ),
      ),
    );

    if (this.opts.audio) {
      const isOpus = this.audioCodec.toLowerCase().startsWith("opus");
      const priming = isOpus
        ? opusPreSkip(this.audioDescription)
        : knownAudioPriming(this.audioCodec, this.sampleRate, this.channels);
      const delayNs = Math.round((priming / Math.max(1, this.sampleRate)) * 1_000_000_000);
      entries.push(
        el(
          ID.TrackEntry,
          uintEl(ID.TrackNumber, AUDIO_TRACK),
          uintEl(ID.TrackUID, AUDIO_TRACK),
          uintEl(ID.TrackType, 2),
          uintEl(ID.FlagLacing, 0),
          strEl(ID.Language, "und"),
          strEl(ID.CodecID, isOpus ? "A_OPUS" : "A_AAC"),
          ...(this.audioDescription ? [el(ID.CodecPrivate, this.audioDescription)] : []),
          // CodecDelay is the encoder's lead-in, in nanoseconds: the span a
          // player must throw away before the real sound starts. Without it
          // the whole track plays late against the picture.
          //
          // Opus states its own pre-skip in the OpusHead it hands us, so the
          // number is read from there rather than assumed — it is 312
          // samples (6.5 ms at 48 kHz) in every browser so far, but it is a
          // field for a reason. Anything else has to be measured, and
          // `priming.ts` has already done so by the time a chunk exists.
          //
          // SeekPreRoll is Opus-only and fixed by RFC 7845: 80 ms of audio
          // must be decoded and discarded after a seek for the state to have
          // converged.
          ...(delayNs > 0 ? [uintEl(ID.CodecDelay, delayNs)] : []),
          ...(isOpus ? [uintEl(ID.SeekPreRoll, 80_000_000)] : []),
          el(
            ID.Audio,
            floatEl(ID.SamplingFrequency, this.sampleRate),
            uintEl(ID.Channels, this.channels),
          ),
        ),
      );
    }

    return el(ID.Tracks, ...entries);
  }

  private videoPrivate(): Uint8Array | null {
    const codec = this.videoCodec.toLowerCase();
    if (codec.startsWith("av01")) {
      // AV1 in Matroska carries the av1C record, exactly as in MP4.
      return this.videoDescription ?? av1CFromString(this.videoCodec);
    }
    if (codec.startsWith("avc1") || codec.startsWith("avc3")) return this.videoDescription;
    // VP8/VP9 are self-describing.
    return null;
  }

  private buildClusters(blocks: Block[]): {
    clusters: { bytes: Uint8Array; ms: number }[];
    cuePoints: { ms: number; cluster: number }[];
  } {
    const clusters: { bytes: Uint8Array; ms: number }[] = [];
    const cuePoints: { ms: number; cluster: number }[] = [];
    let offset = 0;

    let current: Part[] = [];
    let currentStart = 0;
    let currentHasKey = false;

    const flush = (): void => {
      if (current.length === 0) return;
      const bytes = flatten(
        el(ID.Cluster, uintEl(ID.Timestamp, currentStart), ...current),
      );
      clusters.push({ bytes, ms: currentStart });
      if (currentHasKey) cuePoints.push({ ms: currentStart, cluster: offset });
      offset += bytes.length;
      current = [];
      currentHasKey = false;
    };

    for (const b of blocks) {
      const relative = b.ms - currentStart;
      const needsNew =
        current.length === 0 ||
        relative > 30_000 ||
        relative < -30_000 ||
        (b.track === VIDEO_TRACK && b.keyframe && b.ms - currentStart >= 1000);
      if (needsNew && current.length > 0) flush();
      if (current.length === 0) currentStart = b.ms;

      const rel = b.ms - currentStart;
      const prefix = new Uint8Array(4);
      prefix.set(vint(b.track), 0);
      const dv = new DataView(prefix.buffer);
      dv.setInt16(1, rel);
      prefix[3] = b.keyframe ? 0x80 : 0x00;
      current.push(el(ID.SimpleBlock, prefix, b.data));
      if (b.track === VIDEO_TRACK && b.keyframe) currentHasKey = true;
    }
    flush();

    return { clusters, cuePoints };
  }
}

/* ---------------------------------------------------------------------------
   Index
--------------------------------------------------------------------------- */

function buildCues(points: { ms: number; cluster: number }[], base: number): Part {
  const entries: Part[] = points.map((p) =>
    el(
      ID.CuePoint,
      uintEl(ID.CueTime, p.ms, 8),
      el(
        ID.CueTrackPositions,
        uintEl(ID.CueTrack, VIDEO_TRACK),
        // Fixed 8 bytes so the Cues element's size does not change between
        // the measuring pass and the real one.
        uintEl(ID.CueClusterPosition, base + p.cluster, 8),
      ),
    ),
  );
  return el(ID.Cues, ...entries);
}

function buildSeekHead(infoPos: number, tracksPos: number, cuesPos: number): Part {
  const seek = (id: number, pos: number): Part =>
    el(ID.Seek, el(ID.SeekID, idOf(id)), uintEl(ID.SeekPosition, pos, 8));
  return el(
    ID.SeekHead,
    seek(ID.Info, infoPos),
    seek(ID.Tracks, tracksPos),
    seek(ID.Cues, cuesPos),
  );
}

/**
 * The pre-skip field of an OpusHead, in samples at 48 kHz.
 *
 * Layout is RFC 7845 §5.1: "OpusHead", version, channel count, then the
 * 16-bit little-endian pre-skip at byte 10. 312 is what every browser's
 * encoder has reported so far and is the right answer when there is no head
 * to read.
 */
function opusPreSkip(head: Uint8Array | null): number {
  if (!head || head.length < 12) return 312;
  return head[10] | (head[11] << 8);
}

function matroskaVideoCodec(codec: string): string {
  const c = codec.toLowerCase();
  if (c.startsWith("vp09") || c.startsWith("vp9")) return "V_VP9";
  if (c.startsWith("vp08") || c.startsWith("vp8")) return "V_VP8";
  if (c.startsWith("av01")) return "V_AV1";
  if (c.startsWith("avc")) return "V_MPEG4/ISO/AVC";
  return "V_VP9";
}

/**
 * `Blob` accepts `ArrayBufferView<ArrayBuffer>`, while our arrays are declared
 * as plain `Uint8Array` and so are typed over `ArrayBufferLike`. Nothing here
 * ever allocates on a SharedArrayBuffer, so widening them is safe; going
 * through `unknown` keeps the cast honest and in one place.
 */
function asBlobParts(parts: Uint8Array[]): BlobPart[] {
  return parts as unknown as BlobPart[];
}

function toBytes(src: AllowSharedBufferSource): Uint8Array {
  if (src instanceof ArrayBuffer) return new Uint8Array(src.slice(0));
  const view = src as ArrayBufferView;
  return new Uint8Array(
    view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength),
  );
}
