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
 *    offsets to measure it, once for real. The offset table's width has to be
 *    settled *before* either pass, because `stco` and `co64` entries are
 *    different sizes: if the two passes disagreed the moov would change size
 *    between them and every offset in the file would be wrong. So a pass at
 *    maximum width runs first purely to bound the finished size, the width is
 *    fixed from that, and only then do the two sizing passes run. 32-bit
 *    (`stco`) for an ordinary file, because a 64-bit table on a 7 MB file is
 *    the single most unusual thing an MP4 can carry and simple parsers —
 *    the kind sitting behind an upload form — reject it.
 *
 * 2. **Timing lives next door.** Decode timestamps, composition offsets and
 *    the edit list are the subtle part and they are all in `timing.ts`; this
 *    file is the box layout. The one thing worth knowing here is that the
 *    audio track's priming delay is read at `finish()`, because only the
 *    encoder knows it and only it can measure it.
 *
 * 3. **No giant copy.** Payloads are kept as separate `Uint8Array`s and
 *    handed to the `Blob` constructor as parts. A 4 GB export never exists as
 *    one buffer.
 */

import { knownAudioPriming } from "../priming";
import type { AudioCodecId } from "../types";
import {
  IDENTITY_MATRIX,
  box,
  displayMatrix,
  flatten,
  fourcc,
  fullBox,
  i16,
  type Part,
  u16,
  u24,
  u32,
  u64,
  u8,
  zeros,
} from "./boxes";
import { av1CFromString, buildAudioSpecificConfig, buildEsdsPayload, dOpsFromOpusHead, vpcCFromString } from "./codecs";
import { type Mp4Tags, buildUdta, toMp4Time } from "./tags";
import { type Timing, buildEdts, presentedSeconds, timeTrack } from "./timing";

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
  /** Samples of encoder lead-in the edit list has to skip. Video: 0. */
  priming: number;
  tailTrim: number;
};

export type Mp4MuxerOptions = {
  width: number;
  height: number;
  frameRate: number;
  audio?: { sampleRate: number; channels: number; codec: AudioCodecId };
  /**
   * Which flavour of the same format to write. MP4 and MOV share a box tree
   * — a `.mov` is very nearly an MP4 that says `qt  ` — so this changes the
   * `ftyp` brands, the metadata layout and the MIME type, and nothing else.
   * Defaults to MP4.
   */
  brand?: "mp4" | "mov";
  /** Tags for the `udta` box. Omitted entirely when absent; see `tags.ts`. */
  tags?: Mp4Tags;
  /**
   * Quarter turns to declare in the video track's display matrix.
   *
   * A phone shooting in portrait records a landscape frame and a 90° matrix,
   * so a remuxer that copies the samples and drops the matrix hands back a
   * video that plays on its side. Our own encodes are always upright and
   * leave this at 0.
   */
  rotation?: 0 | 90 | 180 | 270;
  /**
   * Samples to drop from the tail of the audio track, from the source's own
   * edit list. Only a remuxer should set this; see `TimedTrack.tailTrim`.
   */
  audioTailTrim?: number;
  /**
   * Priming samples to trim at the head of the audio track, overriding the
   * measurement taken from this machine's own encoder.
   *
   * Only a remuxer should set this. `knownAudioPriming` answers "how much
   * lead-in does the encoder in *this browser* add", which is the right
   * question when we encoded the audio ourselves and the wrong one when the
   * samples came out of somebody else's file — Apple's AudioToolbox primes
   * 2112 and Chrome's bundled encoder 1024, so guessing locally about a
   * foreign file misplaces the audio by about 22 ms.
   */
  audioPriming?: number;
  /**
   * The date to stamp into the movie and track headers.
   *
   * Left unset the headers carry zero, which is what we want by default: a
   * creation time accurate to the second says when and therefore often where
   * a file was made, and nothing in a player needs it.
   */
  creationTime?: Date | null;
};

/**
 * The four-character sample-entry format a codec string maps to.
 *
 * Split out so the `ftyp` brand list and the sample entry are decided by one
 * function: when they were chosen in two places they drifted, and an HEVC
 * file ended up advertising `avc1` compatibility it did not have.
 */
function sampleEntryFormat(codec: string): string {
  const c = codec.toLowerCase();
  if (c.startsWith("hvc1") || c.startsWith("hev1")) return "hvc1";
  if (c.startsWith("vp09") || c.startsWith("vp9")) return "vp09";
  if (c.startsWith("vp08") || c.startsWith("vp8")) return "vp08";
  if (c.startsWith("av01")) return "av01";
  return "avc1";
}

export class Mp4Muxer {
  private readonly opts: Mp4MuxerOptions;
  private readonly video: TrackState;
  private readonly audio: TrackState | null;
  private readonly payloads: Uint8Array[] = [];
  private mdatLength = 0;
  /** Offset-table width, settled before the sizing passes so both agree. */
  private use64 = false;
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
      priming: 0,
      tailTrim: 0,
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
          priming: 0,
          tailTrim: 0,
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
    // The encoder measured its own lead-in before it could emit a chunk, so
    // this read is always warm; chunks from elsewhere get 0 and no trim.
    if (this.audio) {
      this.audio.priming =
        this.opts.audioPriming !== undefined
          ? Math.max(0, Math.round(this.opts.audioPriming))
          : knownAudioPriming(this.audio.codec, this.audio.sampleRate, this.audio.channels);
      this.audio.tailTrim = Math.max(0, Math.round(this.opts.audioTailTrim ?? 0));
    }
    const tracks = [this.video, this.audio].filter(
      (t): t is TrackState => t !== null && t.samples.length > 0,
    );

    // The brand list is a claim about what is inside the file, and readers
    // act on it. It used to be hardcoded to include `avc1` on every export,
    // so an HEVC file advertised AVC compatibility, contained none, and never
    // declared `hvc1` — a file that lies about itself, which plays in Chrome
    // and gets refused by anything that checks. ffmpeg drops `avc1` for HEVC;
    // so do we now. An audio-only file is an M4A and should say so.
    const videoFormat =
      this.video && this.video.samples.length > 0 ? sampleEntryFormat(this.video.codec) : null;
    // A QuickTime file lists only its own brand: the ISO brands would claim
    // a conformance the QuickTime `udta` layout deliberately does not meet.
    const mov = this.opts.brand === "mov";
    const brands: string[] = mov ? ["qt  "] : ["isom", "iso2"];
    if (mov) {
      // No further brands.
    } else if (videoFormat === "avc1") brands.push("avc1");
    else if (videoFormat === "hvc1") brands.push("hvc1", "iso4");
    else if (videoFormat === "av01") brands.push("av01");
    // VP9/VP8 in MP4 is unreachable today — `containerFor` sends both to
    // WebM, and the only other muxer caller (`proxy.ts`) hardcodes H.264 —
    // but a format the brand list does not know about would otherwise write
    // a file declaring no video codec at all. Cheaper to cover than to
    // rediscover.
    else if (videoFormat === "vp09" || videoFormat === "vp08") brands.push("iso6");
    else if (!videoFormat) brands.push("M4A ", "mp42");
    if (!mov) brands.push("mp41");
    const ftyp = flatten(
      box(
        "ftyp",
        fourcc(mov ? "qt  " : videoFormat ? "isom" : "M4A "),
        // QuickTime's minor version is a date-shaped constant, not 0x200.
        u32(mov ? 0x2005_0300 : 0x200),
        ...brands.map((b) => fourcc(b)),
      ),
    );

    if (tracks.length === 0) {
      // This used to hand back `ftyp` plus an empty `mdat` and call it "a
      // valid, empty file". It is not valid — it has no `moov`, so every
      // reader rejects it — and handing the user an unopenable download is a
      // worse failure than an error message saying nothing was encoded.
      throw new Error("Nothing was encoded, so there is no video to save.");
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

    // Pass zero: measure moov at its widest (64-bit offsets) to get an upper
    // bound on the finished file, and from that decide the offset width. A
    // 32-bit table is never larger, so the bound stays a bound either way.
    this.use64 = true;
    const widest = flatten(this.buildMoov(tracks, timings, 0));
    const upperBound = ftyp.length + widest.length + mdatHeader.length + this.mdatLength;
    this.use64 = upperBound > 0xffff_fffe;

    // Pass one: measure moov with placeholder offsets. The entries are fixed
    // width and the width is now settled, so the real build below is exactly
    // the same size.
    const probe = flatten(this.buildMoov(tracks, timings, 0));
    const mdatPayloadStart = ftyp.length + probe.length + mdatHeader.length;
    const moov = flatten(this.buildMoov(tracks, timings, mdatPayloadStart));

    const parts = [ftyp, moov, mdatHeader, ...this.payloads];
    return new Blob(asBlobParts(parts), {
      type: mov ? "video/quicktime" : "video/mp4",
    });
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

    // Zero unless a caller asked for a date: see `creationTime` above.
    const stamp = toMp4Time(this.opts.creationTime);

    const mvhd = fullBox(
      "mvhd",
      0,
      0,
      u32(stamp), // creation time
      u32(stamp), // modification time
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

    const udta = buildUdta(this.opts.tags, this.opts.brand === "mov" ? "mov" : "mp4");
    return box("moov", mvhd, traks, ...(udta ? [udta] : []));
  }

  private buildTrak(
    t: TrackState,
    timing: Timing,
    trackId: number,
    mdatStart: number,
    movieDuration: number,
  ): Part {
    const isVideo = t.kind === "video";
    const stamp = toMp4Time(this.opts.creationTime);
    const tkhd = fullBox(
      "tkhd",
      0,
      0x3, // track_enabled | track_in_movie
      u32(stamp),
      u32(stamp),
      u32(trackId),
      u32(0),
      u32(Math.min(movieDuration, Math.round(presentedSeconds(t, timing) * MOVIE_TIMESCALE))),
      zeros(8),
      i16(0), // layer
      i16(0), // alternate_group
      u16(isVideo ? 0 : 0x0100), // volume: 1.0 for audio, 0 for video
      u16(0),
      // Only the video track carries the rotation; `mvhd` stays upright.
      isVideo ? displayMatrix(this.opts.rotation ?? 0) : IDENTITY_MATRIX,
      // Display size is 16.16 fixed; square pixels, so it matches the coded
      // size and `pasp` below says 1:1.
      u32(isVideo ? t.width * 65536 : 0),
      u32(isVideo ? t.height * 65536 : 0),
    );

    const mdhd = fullBox(
      "mdhd",
      0,
      0,
      u32(stamp),
      u32(stamp),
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
      chunkOffsets(t, mdatStart, this.use64),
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
    const format = sampleEntryFormat(t.codec);
    let config: Part;

    if (codec.startsWith("hvc1") || codec.startsWith("hev1")) {
      // hvc1 means parameter sets live here, in hvcC; hev1 allows them
      // in-band. WebCodecs' "avc"-style description is the hvc1 form.
      // An empty hvcC makes the file unreadable — MP4Box calls the whole
      // thing invalid — so failing the export is the kinder outcome.
      if (!t.description) throw new Error("The encoder gave no HEVC configuration.");
      config = box("hvcC", t.description);
    } else if (codec.startsWith("vp09") || codec.startsWith("vp9")) {
      config = box("vpcC", t.description ?? vpcCFromString(t.codec));
    } else if (codec.startsWith("vp08") || codec.startsWith("vp8")) {
      config = box("vpcC", t.description ?? vpcCFromString("vp08.00.10.08"));
    } else if (codec.startsWith("av01")) {
      config = box("av1C", t.description ?? av1CFromString(t.codec));
    } else {
      // Same reasoning as hvcC: an 8-byte empty avcC is a file nothing opens.
      if (!t.description) throw new Error("The encoder gave no H.264 configuration.");
      config = box("avcC", t.description);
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
    const channels = Math.max(1, t.channels);

    // 16.16 fixed, so this field tops out at 65535 Hz. Every export this
    // app produces is 48 kHz (`quality.ts` offers 44100 and 48000 only), so
    // the ceiling is unreachable from the UI.
    const rate1616 = u32(Math.min(0xffff, rate) * 65536);

    const common = (version: number, compressionId: Part): Part[] => [
      zeros(6),
      u16(1), // data_reference_index
      u16(version),
      u16(0), // revision
      zeros(4), // vendor
      u16(channels),
      u16(16), // sample size
      compressionId,
      u16(0), // packet size
      rate1616,
    ];

    if (t.codec.toLowerCase().startsWith("opus")) {
      const dops = dOpsFromOpusHead(t.description, channels, rate);
      return box("Opus", common(0, u16(0)), box("dOps", dops));
    }

    const asc = t.description ?? buildAudioSpecificConfig(rate, channels);
    const seconds = Math.max(0.001, timing.durationSeconds);
    const avgBitrate = Math.round((t.bytes * 8) / seconds);
    const esds = box("esds", buildEsdsPayload(asc, avgBitrate));

    if (this.opts.brand !== "mov") {
      return box("mp4a", common(0, u16(0)), esds);
    }

    /*
     * QuickTime will not accept the ISO form.
     *
     * A version-0 sound sample description with a bare `esds` child is exactly
     * right in an MP4, and QuickTime reads the same file as having an audio
     * track of zero length: CoreAudio reports `audio bytes: 0` and refuses the
     * whole movie as damaged, even though the samples are all present and
     * ffmpeg decodes it without complaint. Version 0 describes uncompressed
     * audio, so nothing in it can express "this packet holds 1024 frames in a
     * variable number of bytes", and QuickTime computes a zero-length track
     * rather than guessing from `stsz`.
     *
     * So a `qt  ` file gets the QuickTime form instead: a version-1 entry
     * carrying the four packet fields, with the decoder config wrapped in a
     * `wave` atom behind an `frma` that names the format again. This is what
     * ffmpeg's own mov muxer writes, and it is matched field for field here.
     */
    const framesPerPacket = timing.dur.find((d) => d > 0) ?? 1024;

    return box(
      "mp4a",
      // -2 is kQTAudioCompressionID_Variable: the packet sizes live in `stsz`.
      common(1, i16(-2)),
      u32(framesPerPacket),
      u32(0), // bytesPerPacket — 0, because compressed packets vary
      u32(0), // bytesPerFrame  — likewise
      u32(2), // bytesPerSample, uncompressed-equivalent
      box(
        "wave",
        box("frma", fourcc("mp4a")),
        // An empty `mp4a` sub-atom sits between `frma` and the config. It
        // carries nothing; QuickTime expects the slot to be there.
        box("mp4a", u32(0)),
        esds,
        // Terminator: an 8-byte box of size 8 and type zero.
        u32(8),
        u32(0),
      ),
      ...channelLayout(channels),
    );
  }
}

/**
 * A `chan` atom naming the speaker layout, for mono and stereo only.
 *
 * Without one QuickTime still opens the file but reports no channel layout.
 * Past two channels the ordering stops being guessable from the count alone,
 * and a wrong layout is worse than none, so nothing is written.
 */
function channelLayout(channels: number): Part[] {
  const MONO = (100 << 16) | 1;
  const STEREO = (101 << 16) | 2;
  const tag = channels === 1 ? MONO : channels === 2 ? STEREO : null;
  if (tag === null) return [];
  return [
    box(
      "chan",
      u32(0), // version and flags
      u32(tag),
      u32(0), // channel bitmap, unused with a layout tag
      u32(0), // channel descriptions, none
    ),
  ];
}

/* ---------------------------------------------------------------------------
   Sample tables
--------------------------------------------------------------------------- */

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

/**
 * The chunk offset table, 32-bit (`stco`) or 64-bit (`co64`).
 *
 * This was `co64` unconditionally, which is legal but is the single most
 * unusual thing about our output: no mainstream encoder writes a 64-bit
 * offset table for a 13 KB file, and a simple in-house parser that only
 * implements `stco` — the kind sitting in front of an upload form — chokes on
 * it. The width is chosen once, before either sizing pass, so the two-pass
 * invariant that both passes measure the same bytes still holds.
 */
function chunkOffsets(t: TrackState, mdatStart: number, use64: boolean): Part {
  const body: Part[] = [u32(t.runs.length)];
  if (use64) {
    for (const r of t.runs) body.push(u64(mdatStart + r.offset));
    return fullBox("co64", 0, 0, body);
  }
  for (const r of t.runs) body.push(u32(mdatStart + r.offset));
  return fullBox("stco", 0, 0, body);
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
