/**
 * A progressive, faststart MP4 writer fed by WebCodecs encoded chunks.
 *
 * Three decisions are worth knowing about.
 *
 * 1. **moov before mdat.** The sample tables are written in front of the
 *    media, so a player knows the whole index from the first bytes and the
 *    file is seekable the instant it is downloaded (and playable while it
 *    still is). The cost is that chunk offsets depend on the size of the very
 *    table that contains them, so `moov` is built twice: once with zeroed
 *    offsets to measure it, once for real. `co64` is used unconditionally
 *    because its entries are fixed-width, which makes the two builds
 *    byte-identical in size — with `stco` a file crossing 4 GB would change
 *    size between passes and every offset would be wrong.
 *
 * 2. **DTS from sorted PTS.** WebCodecs hands us composition timestamps. With
 *    B-frames, composition order is not decode order, and MP4 needs decode
 *    timestamps that rise monotonically and never exceed the composition
 *    time. Taking the sorted list of PTS and assigning the i-th smallest to
 *    the i-th chunk in *emission* order satisfies both by construction, and
 *    the differences become the `ctts` offsets.
 *
 * 3. **No giant copy.** Payloads are kept as separate `Uint8Array`s and
 *    handed to the `Blob` constructor as parts. A 4 GB export never exists as
 *    one buffer.
 */

import type { AudioCodecId } from "../types";
import {
  IDENTITY_MATRIX,
  box,
  flatten,
  fourcc,
  fullBox,
  i16,
  i32,
  type Part,
  u16,
  u24,
  u32,
  u64,
  u8,
  zeros,
} from "./boxes";
import { av1CFromString, buildAudioSpecificConfig, buildEsdsPayload, dOpsFromOpusHead, vpcCFromString } from "./codecs";

const VIDEO_TIMESCALE = 90000; // the MPEG convention; divides 24/25/30/50/60 cleanly
const MOVIE_TIMESCALE = 1000;

type Sample = {
  /** Composition time, microseconds, as WebCodecs gave it. */
  ptsUs: number;
  /** Encoder-reported duration in microseconds, or null. */
  durUs: number | null;
  size: number;
  sync: boolean;
};

/** A run of samples from one track that are contiguous in the mdat. */
type Run = { offset: number; count: number };

type TrackState = {
  kind: "video" | "audio";
  timescale: number;
  samples: Sample[];
  runs: Run[];
  codec: string;
  description: Uint8Array | null;
  width: number;
  height: number;
  sampleRate: number;
  channels: number;
  bytes: number;
};

export type Mp4MuxerOptions = {
  width: number;
  height: number;
  frameRate: number;
  audio?: { sampleRate: number; channels: number; codec: AudioCodecId };
};

export class Mp4Muxer {
  private readonly opts: Mp4MuxerOptions;
  private readonly video: TrackState;
  private readonly audio: TrackState | null;
  private readonly payloads: Uint8Array[] = [];
  private mdatLength = 0;
  private last: TrackState | null = null;
  private finished = false;

  constructor(opts: Mp4MuxerOptions) {
    this.opts = opts;
    this.video = {
      kind: "video",
      timescale: VIDEO_TIMESCALE,
      samples: [],
      runs: [],
      codec: "avc1.640028",
      description: null,
      width: Math.max(2, Math.round(opts.width)),
      height: Math.max(2, Math.round(opts.height)),
      sampleRate: 0,
      channels: 0,
      bytes: 0,
    };
    this.audio = opts.audio
      ? {
          kind: "audio",
          // An audio track's timescale is its sample rate, so sample
          // durations are exact integers and never drift.
          timescale: Math.max(1, Math.round(opts.audio.sampleRate)),
          samples: [],
          runs: [],
          codec: opts.audio.codec === "opus" ? "opus" : "mp4a.40.2",
          description: null,
          width: 0,
          height: 0,
          sampleRate: Math.max(1, Math.round(opts.audio.sampleRate)),
          channels: Math.max(1, Math.round(opts.audio.channels)),
          bytes: 0,
        }
      : null;
  }

  /** Bytes of media accepted so far — enough for a progress read-out. */
  get byteLength(): number {
    return this.mdatLength;
  }

  get videoSampleCount(): number {
    return this.video.samples.length;
  }

  addVideoChunk(chunk: EncodedVideoChunk, meta?: EncodedVideoChunkMetadata): void {
    if (this.finished) return;
    const config = meta?.decoderConfig;
    if (config) {
      if (config.codec) this.video.codec = config.codec;
      if (config.description && !this.video.description) {
        this.video.description = toBytes(config.description);
      }
      if (config.codedWidth) this.video.width = config.codedWidth;
      if (config.codedHeight) this.video.height = config.codedHeight;
    }
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    this.append(this.video, data, {
      ptsUs: chunk.timestamp,
      durUs: chunk.duration,
      size: data.length,
      sync: chunk.type === "key",
    });
  }

  addAudioChunk(chunk: EncodedAudioChunk, meta?: EncodedAudioChunkMetadata): void {
    if (this.finished || !this.audio) return;
    const config = meta?.decoderConfig;
    if (config) {
      if (config.codec) this.audio.codec = config.codec;
      if (config.description && !this.audio.description) {
        this.audio.description = toBytes(config.description);
      }
      if (config.sampleRate) this.audio.sampleRate = config.sampleRate;
      if (config.numberOfChannels) this.audio.channels = config.numberOfChannels;
    }
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    this.append(this.audio, data, {
      ptsUs: chunk.timestamp,
      durUs: chunk.duration,
      size: data.length,
      sync: true, // every AAC/Opus packet is independently decodable
    });
  }

  private append(track: TrackState, data: Uint8Array, sample: Sample): void {
    if (this.last === track && track.runs.length > 0) {
      track.runs[track.runs.length - 1].count++;
    } else {
      track.runs.push({ offset: this.mdatLength, count: 1 });
    }
    this.last = track;
    track.samples.push(sample);
    track.bytes += data.length;
    this.payloads.push(data);
    this.mdatLength += data.length;
  }

  finish(): Blob {
    this.finished = true;
    const tracks = [this.video, this.audio].filter(
      (t): t is TrackState => t !== null && t.samples.length > 0,
    );

    const ftyp = flatten(
      box(
        "ftyp",
        fourcc("isom"),
        u32(0x200),
        fourcc("isom"),
        fourcc("iso2"),
        fourcc("avc1"),
        fourcc("mp41"),
      ),
    );

    if (tracks.length === 0) {
      // Nothing was ever encoded. Return a valid, empty file rather than
      // throwing into whatever UI is awaiting the export.
      return new Blob(asBlobParts([ftyp, flatten(box("mdat"))]), { type: "video/mp4" });
    }

    // One timeline origin for every track, so relative A/V offsets survive
    // while no track is left with a negative decode time.
    let originUs = Infinity;
    for (const t of tracks) for (const s of t.samples) originUs = Math.min(originUs, s.ptsUs);
    if (!Number.isFinite(originUs)) originUs = 0;

    const timings = tracks.map((t) => timeTrack(t, originUs, this.opts.frameRate));

    const mdatHeader = this.mdatLength + 8 > 0xffff_fffe
      ? flatten([u32(1), fourcc("mdat"), u64(this.mdatLength + 16)])
      : flatten([u32(this.mdatLength + 8), fourcc("mdat")]);

    // Pass one: measure moov with placeholder offsets. co64 is fixed-width,
    // so the real build below is exactly the same size.
    const probe = flatten(this.buildMoov(tracks, timings, 0));
    const mdatPayloadStart = ftyp.length + probe.length + mdatHeader.length;
    const moov = flatten(this.buildMoov(tracks, timings, mdatPayloadStart));

    const parts = [ftyp, moov, mdatHeader, ...this.payloads];
    return new Blob(asBlobParts(parts), { type: "video/mp4" });
  }

  private buildMoov(tracks: TrackState[], timings: Timing[], mdatStart: number): Part {
    // Presented length includes any leading empty edit, so a track that
    // starts late does not make the movie look shorter than it plays.
    let longest = 0;
    for (let i = 0; i < timings.length; i++) {
      longest = Math.max(longest, presentedSeconds(tracks[i], timings[i]));
    }
    const movieDuration = Math.round(longest * MOVIE_TIMESCALE);

    const traks: Part[] = tracks.map((t, i) =>
      this.buildTrak(t, timings[i], i + 1, mdatStart, movieDuration),
    );

    const mvhd = fullBox(
      "mvhd",
      0,
      0,
      u32(0), // creation time — left at 0, this is not metadata anyone wants
      u32(0), // modification time
      u32(MOVIE_TIMESCALE),
      u32(movieDuration),
      u32(0x0001_0000), // rate 1.0
      u16(0x0100), // volume 1.0
      u16(0),
      zeros(8),
      IDENTITY_MATRIX,
      zeros(24), // pre_defined
      u32(tracks.length + 1), // next_track_ID
    );

    return box("moov", mvhd, traks);
  }

  private buildTrak(
    t: TrackState,
    timing: Timing,
    trackId: number,
    mdatStart: number,
    movieDuration: number,
  ): Part {
    const isVideo = t.kind === "video";
    const tkhd = fullBox(
      "tkhd",
      0,
      0x3, // track_enabled | track_in_movie
      u32(0),
      u32(0),
      u32(trackId),
      u32(0),
      u32(Math.min(movieDuration, Math.round(presentedSeconds(t, timing) * MOVIE_TIMESCALE))),
      zeros(8),
      i16(0), // layer
      i16(0), // alternate_group
      u16(isVideo ? 0 : 0x0100), // volume: 1.0 for audio, 0 for video
      u16(0),
      IDENTITY_MATRIX,
      // Display size is 16.16 fixed; square pixels, so it matches the coded
      // size and `pasp` below says 1:1.
      u32(isVideo ? t.width * 65536 : 0),
      u32(isVideo ? t.height * 65536 : 0),
    );

    const mdhd = fullBox(
      "mdhd",
      0,
      0,
      u32(0),
      u32(0),
      u32(t.timescale),
      u32(timing.durationTicks),
      u16(0x55c4), // ISO-639-2/T "und", packed 5 bits per letter
      u16(0),
    );

    const hdlr = fullBox(
      "hdlr",
      0,
      0,
      u32(0),
      fourcc(isVideo ? "vide" : "soun"),
      zeros(12),
      flatten([
        ...Array.from(isVideo ? "VideoHandler" : "SoundHandler", (ch) => u8(ch.charCodeAt(0))),
        u8(0),
      ]),
    );

    const mediaHeader = isVideo
      ? fullBox("vmhd", 0, 1, u16(0), u16(0), u16(0), u16(0))
      : fullBox("smhd", 0, 0, i16(0), u16(0));

    // A self-contained file: the one data reference is "this file".
    const dinf = box("dinf", box("dref", u8(0), u24(0), u32(1), fullBox("url ", 0, 1)));

    const stbl = box(
      "stbl",
      box("stsd", u8(0), u24(0), u32(1), this.sampleEntry(t, timing)),
      stts(timing),
      ...(timing.hasCtts ? [ctts(timing)] : []),
      ...(isVideo ? [stss(timing)] : []),
      stsc(t),
      stsz(t),
      co64(t, mdatStart),
    );

    const edts = buildEdts(t, timing);

    return box(
      "trak",
      tkhd,
      ...(edts ? [edts] : []),
      box("mdia", mdhd, hdlr, box("minf", mediaHeader, dinf, stbl)),
    );
  }

  private sampleEntry(t: TrackState, timing: Timing): Part {
    if (t.kind === "video") return this.videoSampleEntry(t);
    return this.audioSampleEntry(t, timing);
  }

  private videoSampleEntry(t: TrackState): Part {
    const codec = t.codec.toLowerCase();
    let format = "avc1";
    let config: Part;

    if (codec.startsWith("hvc1") || codec.startsWith("hev1")) {
      // hvc1 means parameter sets live here, in hvcC; hev1 allows them
      // in-band. WebCodecs' "avc"-style description is the hvc1 form.
      format = "hvc1";
      config = box("hvcC", t.description ?? new Uint8Array(0));
    } else if (codec.startsWith("vp09") || codec.startsWith("vp9")) {
      format = "vp09";
      config = box("vpcC", t.description ?? vpcCFromString(t.codec));
    } else if (codec.startsWith("vp08") || codec.startsWith("vp8")) {
      format = "vp08";
      config = box("vpcC", t.description ?? vpcCFromString("vp08.00.10.08"));
    } else if (codec.startsWith("av01")) {
      format = "av01";
      config = box("av1C", t.description ?? av1CFromString(t.codec));
    } else {
      format = "avc1";
      config = box("avcC", t.description ?? new Uint8Array(0));
    }

    return box(
      format,
      zeros(6),
      u16(1), // data_reference_index
      u16(0),
      u16(0),
      zeros(12),
      u16(t.width),
      u16(t.height),
      u32(0x0048_0000), // 72 dpi
      u32(0x0048_0000),
      u32(0),
      u16(1), // frame_count
      zeros(32), // compressorname
      u16(0x0018), // depth: colour, no alpha
      i16(-1), // pre_defined
      config,
      box("pasp", u32(1), u32(1)),
      // Without colr, players guess the matrix and the picture shifts hue on
      // some of them. bt709, limited range — what every browser encoder emits.
      box("colr", fourcc("nclx"), u16(1), u16(1), u16(1), u8(0)),
    );
  }

  private audioSampleEntry(t: TrackState, timing: Timing): Part {
    const rate = Math.max(1, Math.round(t.sampleRate));
    const header: Part[] = [
      zeros(6),
      u16(1),
      zeros(8), // version, revision, vendor
      u16(Math.max(1, t.channels)),
      u16(16), // sample size
      u16(0),
      u16(0),
      // 16.16 fixed; fine up to 65535 Hz, which covers every real rate.
      u32(Math.min(0xffff, rate) * 65536),
    ];

    if (t.codec.toLowerCase().startsWith("opus")) {
      const dops = dOpsFromOpusHead(t.description, Math.max(1, t.channels), rate);
      return box("Opus", header, box("dOps", dops));
    }

    const asc = t.description ?? buildAudioSpecificConfig(rate, Math.max(1, t.channels));
    const seconds = Math.max(0.001, timing.durationSeconds);
    const avgBitrate = Math.round((t.bytes * 8) / seconds);
    return box("mp4a", header, box("esds", buildEsdsPayload(asc, avgBitrate)));
  }
}

/* ---------------------------------------------------------------------------
   Timing
--------------------------------------------------------------------------- */

type Timing = {
  /** Decode timestamps in track ticks, starting at 0 as `stts` requires. */
  dts: number[];
  /** Composition offsets (cts - dts) in ticks, never negative. */
  cto: number[];
  /** Per-sample durations in ticks. */
  dur: number[];
  sync: number[];
  hasCtts: boolean;
  durationTicks: number;
  durationSeconds: number;
  /**
   * `elst` media_time, in track ticks: what a player must subtract from the
   * composition timeline in the file to recover the real presentation time.
   * Negative means the track starts late and needs an empty edit instead.
   */
  editMediaTime: number;
};

function timeTrack(t: TrackState, originUs: number, frameRate: number): Timing {
  const n = t.samples.length;
  const scale = t.timescale;
  // Each timestamp is rounded from its own absolute value, never accumulated
  // from deltas, so rounding error cannot build up over a long export.
  const pts = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    pts[i] = Math.round(((t.samples[i].ptsUs - originUs) * scale) / 1_000_000);
  }

  // Decode order is emission order; the decode *timestamps* are the same set
  // of values sorted, which is the only assignment that is both monotonic and
  // consistent with the presentation times.
  const sorted = pts.slice().sort((a, b) => a - b);

  // Sorted PTS alone does not guarantee dts[i] <= pts[i]: with an IPBB
  // pattern the third decoded frame is presented before the third-smallest
  // PTS. The fix is a constant composition delay — present everything
  // `delay` ticks later — which makes every ctts offset non-negative (so the
  // version-0 unsigned table is valid) and is then cancelled by the edit list
  // written from `editMediaTime`.
  let delay = 0;
  for (let i = 0; i < n; i++) delay = Math.max(delay, sorted[i] - pts[i]);

  // stts has no absolute origin: sample 0 decodes at time 0 by definition.
  const base = n > 0 ? sorted[0] : 0;
  const dts = new Array<number>(n);
  for (let i = 0; i < n; i++) dts[i] = sorted[i] - base;

  const cto = new Array<number>(n);
  let hasCtts = false;
  for (let i = 0; i < n; i++) {
    cto[i] = pts[i] + delay - sorted[i];
    if (cto[i] !== 0) hasCtts = true;
  }

  const fallback =
    t.kind === "video"
      ? Math.max(1, Math.round(scale / Math.max(1, frameRate)))
      : Math.max(1, Math.round(scale / 50));

  const dur = new Array<number>(n);
  for (let i = 0; i < n - 1; i++) dur[i] = Math.max(0, dts[i + 1] - dts[i]);
  if (n > 0) {
    const lastUs = t.samples[n - 1].durUs;
    dur[n - 1] =
      lastUs && lastUs > 0
        ? Math.max(1, Math.round((lastUs * scale) / 1_000_000))
        : n > 1
          ? Math.max(1, dur[n - 2])
          : fallback;
  }

  const sync: number[] = [];
  for (let i = 0; i < n; i++) if (t.samples[i].sync) sync.push(i + 1);

  const durationTicks = n > 0 ? dts[n - 1] + dur[n - 1] : 0;
  return {
    dts,
    cto,
    dur,
    sync,
    hasCtts,
    durationTicks,
    durationSeconds: durationTicks / scale,
    editMediaTime: delay - base,
  };
}

/* ---------------------------------------------------------------------------
   Sample tables
--------------------------------------------------------------------------- */

/** Wall-clock length of a track once its edit list is applied. */
function presentedSeconds(t: TrackState, timing: Timing): number {
  const lead = Math.max(0, -timing.editMediaTime) / t.timescale;
  const trimmed = Math.max(0, timing.editMediaTime) / t.timescale;
  return lead + Math.max(0, timing.durationSeconds - trimmed);
}

/**
 * The edit list that cancels the composition delay (and the track's own late
 * start, if it has one). Without it a file with B-frames plays a few frames
 * behind its audio — the classic "A/V drift at the start" bug.
 *
 * `segment_duration` is in movie ticks, `media_time` in track ticks: a
 * mismatch here is the single easiest thing to get wrong in the whole box.
 */
function buildEdts(t: TrackState, timing: Timing): Part | null {
  const m = timing.editMediaTime;
  if (m === 0 || timing.durationTicks === 0) return null;
  const segment = Math.round(
    ((timing.durationTicks - Math.max(0, m)) / t.timescale) * MOVIE_TIMESCALE,
  );
  if (m > 0) {
    return box(
      "edts",
      fullBox("elst", 0, 0, u32(1), u32(Math.max(0, segment)), i32(m), u16(1), u16(0)),
    );
  }
  // The track starts late: an empty edit holds the timeline back first.
  const lead = Math.round((-m / t.timescale) * MOVIE_TIMESCALE);
  return box(
    "edts",
    fullBox(
      "elst",
      0,
      0,
      u32(2),
      u32(lead),
      i32(-1), // media_time -1 marks an empty edit
      u16(1),
      u16(0),
      u32(Math.round((timing.durationTicks / t.timescale) * MOVIE_TIMESCALE)),
      i32(0),
      u16(1),
      u16(0),
    ),
  );
}

function stts(timing: Timing): Part {
  const runs: number[] = [];
  let count = 0;
  let delta = -1;
  for (const d of timing.dur) {
    if (d === delta) {
      count++;
    } else {
      if (delta >= 0) runs.push(count, delta);
      delta = d;
      count = 1;
    }
  }
  if (delta >= 0) runs.push(count, delta);

  const body: Part[] = [u32(runs.length / 2)];
  for (let i = 0; i < runs.length; i += 2) body.push(u32(runs[i]), u32(runs[i + 1]));
  return fullBox("stts", 0, 0, body);
}

function ctts(timing: Timing): Part {
  const runs: number[] = [];
  let count = 0;
  let offset = -1;
  for (const o of timing.cto) {
    if (o === offset) {
      count++;
    } else {
      if (offset >= 0) runs.push(count, offset);
      offset = o;
      count = 1;
    }
  }
  if (offset >= 0) runs.push(count, offset);

  const body: Part[] = [u32(runs.length / 2)];
  for (let i = 0; i < runs.length; i += 2) body.push(u32(runs[i]), u32(runs[i + 1]));
  // Version 0: offsets are unsigned, which is why `cto` is clamped at zero.
  return fullBox("ctts", 0, 0, body);
}

function stss(timing: Timing): Part {
  const body: Part[] = [u32(timing.sync.length)];
  for (const i of timing.sync) body.push(u32(i));
  return fullBox("stss", 0, 0, body);
}

function stsc(t: TrackState): Part {
  // One entry per *change* in samples-per-chunk, not per chunk.
  const entries: number[] = [];
  let previous = -1;
  for (let i = 0; i < t.runs.length; i++) {
    const n = t.runs[i].count;
    if (n !== previous) {
      entries.push(i + 1, n, 1);
      previous = n;
    }
  }
  const body: Part[] = [u32(entries.length / 3)];
  for (let i = 0; i < entries.length; i += 3) {
    body.push(u32(entries[i]), u32(entries[i + 1]), u32(entries[i + 2]));
  }
  return fullBox("stsc", 0, 0, body);
}

function stsz(t: TrackState): Part {
  const n = t.samples.length;
  let uniform = n > 0 ? t.samples[0].size : 0;
  for (const s of t.samples) {
    if (s.size !== uniform) {
      uniform = 0;
      break;
    }
  }
  const body: Part[] = [u32(uniform), u32(n)];
  if (uniform === 0) for (const s of t.samples) body.push(u32(s.size));
  return fullBox("stsz", 0, 0, body);
}

function co64(t: TrackState, mdatStart: number): Part {
  const body: Part[] = [u32(t.runs.length)];
  for (const r of t.runs) body.push(u64(mdatStart + r.offset));
  return fullBox("co64", 0, 0, body);
}

/* ---------------------------------------------------------------------------
   Misc
--------------------------------------------------------------------------- */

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
