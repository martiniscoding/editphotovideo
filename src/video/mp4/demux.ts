/**
 * MP4/MOV/M4V/M4A demuxing: a Blob in, a list of tracks and samples out,
 * described exactly the way `VideoDecoder.configure()` and
 * `new EncodedVideoChunk()` want them.
 *
 * Two decisions shape this file.
 *
 * First, nothing is read eagerly. Only the top-level box headers, the `moov`
 * and any `moof` boxes are fetched; sample payloads stay on disk until
 * `readSample`/`readSamples` asks for them. Opening a 2 GB screen recording
 * therefore costs a few hundred kilobytes of reads, which is the difference
 * between an editor that opens a file and a tab that is killed for memory.
 *
 * Second, every parse step is allowed to fail locally. A trak whose sample
 * tables contradict each other is dropped; a fragment that runs off the end
 * of the file is ignored; a file with no `moov` at all is the only case that
 * raises `Mp4ParseError`. Partial recovery is worth a great deal here —
 * phone recordings interrupted mid-write are extremely common.
 */

import type { Box } from "./boxes";
import { Cursor, Mp4ParseError, findBox, findBoxes, parseBoxes } from "./boxes";
import {
  type SampleEntryInfo,
  parseAudioEntry,
  parseVisualEntry,
} from "./entries";
import { buildSampleTable, readElst, type RawSample } from "./tables";

export { Mp4ParseError };

export type Mp4Sample = {
  index: number;
  /** Absolute byte offset in the file. */
  offset: number;
  size: number;
  /** Decode time, seconds. */
  dts: number;
  /** Composition (presentation) time, seconds, edit-list corrected. */
  cts: number;
  /** Seconds. */
  duration: number;
  sync: boolean;
};

export type Mp4Track = {
  id: number;
  kind: "video" | "audio";
  /** A WebCodecs codec string, e.g. "avc1.640028" or "mp4a.40.2". */
  codec: string;
  timescale: number;
  /** Seconds. */
  duration: number;
  width: number;
  height: number;
  frameRate: number;
  sampleRate: number;
  channels: number;
  /** avcC / hvcC / AudioSpecificConfig / OpusHead bytes, or null. */
  description: Uint8Array | null;
  /**
   * What the edit list said, in seconds. Already folded into every `cts`, so
   * a decoder needs nothing here — but a *remuxer* does: to rebuild an
   * equivalent `elst` it has to know how much head the source trimmed
   * (`mediaStart`, an AAC encoder's priming) and how long it stayed silent
   * first (`emptyLead`). Without them the two corrections get applied twice
   * or not at all, and the audio lands tens of milliseconds out.
   */
  edit: { emptyLead: number; mediaStart: number; presented: number };
  samples: Mp4Sample[];
  rotation: 0 | 90 | 180 | 270;
};

export type Mp4File = {
  /** Seconds. */
  duration: number;
  /** Movie timescale. */
  timescale: number;
  tracks: Mp4Track[];
  /** True when samples came from `moof` fragments rather than `stbl`. */
  fragmented: boolean;
  /** `ftyp` brands, useful for telling MOV from MP4 in the UI. */
  brands: string[];
};

/* ---------------------------------------------------------------------------
   Blob plumbing
--------------------------------------------------------------------------- */

async function readRange(blob: Blob, start: number, length: number): Promise<Uint8Array> {
  const from = Math.max(0, Math.min(blob.size, start));
  const to = Math.max(from, Math.min(blob.size, start + length));
  if (to <= from) return new Uint8Array(0);
  return new Uint8Array(await blob.slice(from, to).arrayBuffer());
}

/** Walk the file's top-level boxes by header alone: two small reads per box. */
async function scanTopLevel(blob: Blob): Promise<Box[]> {
  const out: Box[] = [];
  let at = 0;
  let guard = 0;
  while (at + 8 <= blob.size && guard++ < 2_000_000) {
    const head = await readRange(blob, at, 16);
    if (head.length < 8) break;
    const c = new Cursor(head, 0, at);
    let size: number;
    let type: string;
    try {
      size = c.u32();
      type = c.fourcc();
    } catch {
      break;
    }
    let headerSize = 8;
    if (size === 1) {
      if (head.length < 16) break;
      size = c.u64();
      headerSize = 16;
    } else if (size === 0) {
      size = blob.size - at;
    }
    if (size < headerSize) break;
    out.push({
      type,
      start: at,
      size,
      headerSize,
      dataStart: at + headerSize,
      dataEnd: Math.min(at + size, blob.size),
    });
    at += size;
  }
  return out;
}

/* ---------------------------------------------------------------------------
   tkhd matrix -> rotation
--------------------------------------------------------------------------- */

function rotationFromMatrix(a: number, b: number): 0 | 90 | 180 | 270 {
  // The display matrix is a plain 2x2 rotation for the four cases players
  // actually honour; anything else we round to the nearest quarter turn.
  const deg = (Math.atan2(b, a) * 180) / Math.PI;
  const q = ((Math.round(deg / 90) % 4) + 4) % 4;
  return ([0, 90, 180, 270] as const)[q];
}

/* ---------------------------------------------------------------------------
   Track assembly
--------------------------------------------------------------------------- */

type Working = {
  track: Mp4Track;
  mediaTimescale: number;
  editOffset: number;
  /** Fragment defaults from trex. */
  defaults: { duration: number; size: number; flags: number };
  /** Running decode time for fragments with no tfdt. */
  fragmentTime: number;
  raw: RawSample[];
};

function parseTrak(
  cursor: Cursor,
  trak: Box,
  movieTimescale: number,
): Working | null {
  const tkhd = findBox(trak.children, "tkhd");
  const mdia = findBox(trak.children, "mdia");
  if (!tkhd || !mdia) return null;

  cursor.seek(tkhd.dataStart - cursor.base);
  const { version } = cursor.fullHeader();
  if (version === 1) {
    cursor.u64();
    cursor.u64();
  } else {
    cursor.u32();
    cursor.u32();
  }
  const trackId = cursor.u32();
  cursor.u32(); // reserved
  if (version === 1) cursor.u64();
  else cursor.u32(); // duration, in movie timescale
  cursor.skip(8); // reserved
  cursor.i16(); // layer
  cursor.i16(); // alternate group
  cursor.i16(); // volume
  cursor.u16(); // reserved
  const m0 = cursor.fixed16();
  const m1 = cursor.fixed16();
  cursor.skip(28); // rest of the matrix
  const displayW = cursor.fixed16();
  const displayH = cursor.fixed16();
  const rotation = rotationFromMatrix(m0, m1);

  const mdhd = findBox(mdia.children, "mdhd");
  let mediaTimescale = movieTimescale;
  let mediaDurationTicks = 0;
  if (mdhd) {
    cursor.seek(mdhd.dataStart - cursor.base);
    const h = cursor.fullHeader();
    if (h.version === 1) {
      cursor.u64();
      cursor.u64();
      mediaTimescale = cursor.u32();
      mediaDurationTicks = cursor.u64();
    } else {
      cursor.u32();
      cursor.u32();
      mediaTimescale = cursor.u32();
      mediaDurationTicks = cursor.u32();
    }
  }
  if (!mediaTimescale || mediaTimescale < 1) mediaTimescale = 1000;

  const hdlr = findBox(mdia.children, "hdlr");
  let handler = "";
  if (hdlr) {
    cursor.seek(hdlr.dataStart - cursor.base);
    cursor.fullHeader();
    cursor.u32(); // pre_defined
    handler = cursor.fourcc();
  }
  const kind: "video" | "audio" | null =
    handler === "vide" ? "video" : handler === "soun" ? "audio" : null;
  if (!kind) return null;

  const stbl = findBox(findBox(mdia.children, "minf")?.children, "stbl");
  const stsd = findBox(stbl?.children, "stsd");
  const entry = stsd?.children?.[0] ?? null;

  let info: SampleEntryInfo | null = null;
  if (entry) {
    try {
      info = kind === "video" ? parseVisualEntry(cursor, entry) : parseAudioEntry(cursor, entry);
    } catch {
      info = null;
    }
  }

  const edits = readElst(
    cursor,
    findBox(findBox(trak.children, "edts")?.children, "elst"),
    movieTimescale,
    mediaTimescale,
  );

  let raw: RawSample[] = [];
  if (stbl) {
    try {
      raw = buildSampleTable(cursor, stbl);
    } catch {
      raw = [];
    }
  }

  const width = info?.width || Math.round(displayW) || 0;
  const height = info?.height || Math.round(displayH) || 0;

  const track: Mp4Track = {
    id: trackId,
    kind,
    codec: info?.codec ?? "",
    timescale: mediaTimescale,
    duration: mediaDurationTicks / mediaTimescale,
    width,
    height,
    frameRate: 0,
    sampleRate: info?.sampleRate ?? 0,
    channels: info?.channels ?? 0,
    description: info?.description ?? null,
    samples: [],
    rotation,
    edit: {
      emptyLead: edits.emptyLead,
      mediaStart: edits.mediaStart,
      presented: edits.presented,
    },
  };

  return {
    track,
    mediaTimescale,
    editOffset: edits.emptyLead - edits.mediaStart,
    defaults: { duration: 0, size: 0, flags: 0 },
    fragmentTime: 0,
    raw,
  };
}

/* ---------------------------------------------------------------------------
   Fragments
--------------------------------------------------------------------------- */

function readTrex(cursor: Cursor, mvex: Box | null, byId: Map<number, Working>): void {
  if (!mvex) return;
  for (const trex of findBoxes(mvex.children, "trex")) {
    try {
      cursor.seek(trex.dataStart - cursor.base);
      cursor.fullHeader();
      const id = cursor.u32();
      cursor.u32(); // default_sample_description_index
      const duration = cursor.u32();
      const size = cursor.u32();
      const flags = cursor.u32();
      const w = byId.get(id);
      if (w) w.defaults = { duration, size, flags };
    } catch {
      /* a broken trex just means no defaults */
    }
  }
}

function readMoof(cursor: Cursor, moof: Box, byId: Map<number, Working>): void {
  for (const traf of findBoxes(moof.children, "traf")) {
    const tfhd = findBox(traf.children, "tfhd");
    if (!tfhd) continue;
    let trackId = 0;
    let baseDataOffset = moof.start;
    let defaultDuration = 0;
    let defaultSize = 0;
    let defaultFlags = 0;
    let baseIsMoof = false;
    try {
      cursor.seek(tfhd.dataStart - cursor.base);
      const { flags } = cursor.fullHeader();
      trackId = cursor.u32();
      if (flags & 0x000001) baseDataOffset = cursor.u64();
      if (flags & 0x000002) cursor.u32(); // sample_description_index
      if (flags & 0x000008) defaultDuration = cursor.u32();
      if (flags & 0x000010) defaultSize = cursor.u32();
      if (flags & 0x000020) defaultFlags = cursor.u32();
      baseIsMoof = (flags & 0x020000) !== 0;
      if (baseIsMoof && (flags & 0x000001) === 0) baseDataOffset = moof.start;
    } catch {
      continue;
    }

    const work = byId.get(trackId);
    if (!work) continue;
    if (!defaultDuration) defaultDuration = work.defaults.duration;
    if (!defaultSize) defaultSize = work.defaults.size;
    if (!defaultFlags) defaultFlags = work.defaults.flags;

    let decodeTime = work.fragmentTime;
    const tfdt = findBox(traf.children, "tfdt");
    if (tfdt) {
      try {
        cursor.seek(tfdt.dataStart - cursor.base);
        const h = cursor.fullHeader();
        decodeTime = h.version === 1 ? cursor.u64() : cursor.u32();
      } catch {
        /* keep the running time */
      }
    }

    // Without an explicit data_offset, a trun's data continues where the
    // previous trun in this traf stopped.
    let runCursorPos = baseDataOffset;
    let first = true;

    for (const trun of findBoxes(traf.children, "trun")) {
      try {
        cursor.seek(trun.dataStart - cursor.base);
        const { version, flags } = cursor.fullHeader();
        const sampleCount = cursor.u32();
        if (flags & 0x000001) runCursorPos = baseDataOffset + cursor.i32();
        else if (first) runCursorPos = baseDataOffset;
        const firstSampleFlags = flags & 0x000004 ? cursor.u32() : null;
        first = false;

        for (let i = 0; i < sampleCount; i++) {
          const duration = flags & 0x000100 ? cursor.u32() : defaultDuration;
          const size = flags & 0x000200 ? cursor.u32() : defaultSize;
          const sflags =
            flags & 0x000400
              ? cursor.u32()
              : i === 0 && firstSampleFlags !== null
                ? firstSampleFlags
                : defaultFlags;
          // Version 1 makes the composition offset signed, as in ctts v1.
          const cto =
            flags & 0x000800 ? (version === 1 ? cursor.i32() : cursor.u32()) : 0;

          work.raw.push({
            index: work.raw.length,
            offset: runCursorPos,
            size,
            dtsTicks: decodeTime,
            ctsTicks: decodeTime + cto,
            durationTicks: duration,
            // bit 16 of sample_flags is sample_is_non_sync_sample
            sync: ((sflags >> 16) & 1) === 0,
            descriptionIndex: 1,
          });
          runCursorPos += size;
          decodeTime += duration;
        }
      } catch {
        break; // a truncated trun ends this traf, not the file
      }
    }
    work.fragmentTime = decodeTime;
  }
}

/* ---------------------------------------------------------------------------
   Entry point
--------------------------------------------------------------------------- */

export async function demuxMp4(blob: Blob): Promise<Mp4File> {
  const top = await scanTopLevel(blob);
  if (top.length === 0) throw new Mp4ParseError("no ISO BMFF boxes at the start of the file");

  const brands: string[] = [];
  const ftyp = top.find((b) => b.type === "ftyp");
  if (ftyp) {
    const bytes = await readRange(
      blob,
      ftyp.dataStart,
      Math.min(256, Math.max(0, ftyp.dataEnd - ftyp.dataStart)),
    );
    const c = new Cursor(bytes, 0, ftyp.dataStart);
    try {
      brands.push(c.fourcc());
      c.u32();
      while (c.remaining >= 4) brands.push(c.fourcc());
    } catch {
      /* brands are advisory */
    }
  }

  const moovBox = top.find((b) => b.type === "moov");
  if (!moovBox) throw new Mp4ParseError("no moov box: the file is not a readable MP4");

  const moovBytes = await readRange(blob, moovBox.start, moovBox.size);
  const moovCursor = new Cursor(moovBytes, 0, moovBox.start);
  const moovTree = parseBoxes(moovCursor, moovBox.start, moovBox.start + moovBytes.length);
  const moov = findBox(moovTree, "moov");
  if (!moov) throw new Mp4ParseError("moov box could not be parsed");

  let timescale = 1000;
  let duration = 0;
  const mvhd = findBox(moov.children, "mvhd");
  if (mvhd) {
    try {
      moovCursor.seek(mvhd.dataStart - moovCursor.base);
      const h = moovCursor.fullHeader();
      if (h.version === 1) {
        moovCursor.u64();
        moovCursor.u64();
        timescale = moovCursor.u32();
        duration = moovCursor.u64() / Math.max(1, timescale);
      } else {
        moovCursor.u32();
        moovCursor.u32();
        timescale = moovCursor.u32();
        duration = moovCursor.u32() / Math.max(1, timescale);
      }
    } catch {
      /* fall back to per-track durations below */
    }
  }
  if (!timescale || timescale < 1) timescale = 1000;

  const works: Working[] = [];
  const byId = new Map<number, Working>();
  for (const trak of findBoxes(moov.children, "trak")) {
    let w: Working | null = null;
    try {
      w = parseTrak(moovCursor, trak, timescale);
    } catch {
      w = null;
    }
    if (w) {
      works.push(w);
      byId.set(w.track.id, w);
    }
  }

  readTrex(moovCursor, findBox(moov.children, "mvex"), byId);

  // Fragments. Each moof is small, so one slice per fragment is fine; the
  // alternative (one big read) would defeat the whole point of not loading
  // the file.
  const moofs = top.filter((b) => b.type === "moof");
  let fragmented = false;
  for (const moofBox of moofs) {
    try {
      const bytes = await readRange(blob, moofBox.start, moofBox.size);
      if (bytes.length < 8) continue;
      const c = new Cursor(bytes, 0, moofBox.start);
      const tree = parseBoxes(c, moofBox.start, moofBox.start + bytes.length);
      const moof = findBox(tree, "moof");
      if (!moof) continue;
      readMoof(c, moof, byId);
      fragmented = true;
    } catch {
      break; // the first unreadable fragment ends the usable part of the file
    }
  }

  const tracks: Mp4Track[] = [];
  for (const w of works) {
    const t = w.track;
    const ts = w.mediaTimescale;
    const samples: Mp4Sample[] = new Array(w.raw.length);
    for (let i = 0; i < w.raw.length; i++) {
      const r = w.raw[i];
      samples[i] = {
        index: i,
        offset: r.offset,
        size: r.size,
        dts: r.dtsTicks / ts + w.editOffset,
        cts: r.ctsTicks / ts + w.editOffset,
        duration: r.durationTicks / ts,
        sync: r.sync,
      };
    }
    t.samples = samples;

    if (samples.length > 0) {
      const last = samples[samples.length - 1];
      const span = last.dts + last.duration - samples[0].dts;
      if (t.duration <= 0) t.duration = Math.max(0, span + w.editOffset);
      if (t.kind === "video" && span > 0) t.frameRate = samples.length / span;
    }
    if (t.kind === "audio" && t.sampleRate <= 0) t.sampleRate = ts;
    if (duration <= 0) duration = Math.max(duration, t.duration);
    tracks.push(t);
  }

  return { duration, timescale, tracks, fragmented, brands };
}

/* ---------------------------------------------------------------------------
   Reading sample payloads
--------------------------------------------------------------------------- */

export async function readSample(blob: Blob, s: Mp4Sample): Promise<Uint8Array> {
  return readRange(blob, s.offset, s.size);
}

export type ReadSamplesOptions = {
  /** Bytes of unwanted data we will happily read to avoid a second slice. */
  maxGap?: number;
  /** Ceiling on one coalesced read, so a GOP of huge frames cannot blow up. */
  maxChunk?: number;
  signal?: AbortSignal;
};

/**
 * Read many samples with as few `Blob.slice()` calls as possible.
 *
 * One slice per sample is pathological on large files — each one is a fresh
 * read request, and a 300-frame GOP becomes 300 of them. Samples in a GOP are
 * almost always contiguous, so sorting by offset and merging neighbours turns
 * that into one or two reads. The returned array is in the *input* order.
 */
export async function readSamples(
  blob: Blob,
  samples: Mp4Sample[],
  options: ReadSamplesOptions = {},
): Promise<Uint8Array[]> {
  const maxGap = options.maxGap ?? 1 << 16;
  const maxChunk = options.maxChunk ?? 32 << 20;
  const out: Uint8Array[] = new Array(samples.length);
  if (samples.length === 0) return out;

  const order = samples.map((s, i) => i).sort((a, b) => samples[a].offset - samples[b].offset);

  let group: number[] = [];
  let from = 0;
  let to = 0;

  const flush = async (): Promise<void> => {
    if (group.length === 0) return;
    const bytes = await readRange(blob, from, to - from);
    for (const i of group) {
      const s = samples[i];
      const at = s.offset - from;
      out[i] =
        at >= 0 && at + s.size <= bytes.length
          ? bytes.subarray(at, at + s.size)
          : new Uint8Array(0);
    }
    group = [];
  };

  for (const i of order) {
    const s = samples[i];
    if (group.length === 0) {
      from = s.offset;
      to = s.offset + s.size;
      group.push(i);
      continue;
    }
    const gap = s.offset - to;
    const grown = Math.max(to, s.offset + s.size) - from;
    if (gap >= 0 && gap <= maxGap && grown <= maxChunk) {
      to = Math.max(to, s.offset + s.size);
      group.push(i);
      continue;
    }
    await flush();
    if (options.signal?.aborted) throw new DOMException("aborted", "AbortError");
    from = s.offset;
    to = s.offset + s.size;
    group.push(i);
  }
  await flush();

  for (let i = 0; i < out.length; i++) if (!out[i]) out[i] = new Uint8Array(0);
  return out;
}

/** The sync sample at or before `time` (seconds) — where a seek must start. */
export function syncSampleBefore(track: Mp4Track, time: number): number {
  let best = 0;
  for (let i = 0; i < track.samples.length; i++) {
    const s = track.samples[i];
    if (s.cts > time) break;
    if (s.sync) best = i;
  }
  return best;
}

/**
 * The sample whose presentation interval contains `time`, by decode index.
 *
 * Deliberately a linear scan: with B-frames `cts` is *not* monotonic in
 * decode order, so a binary search over it silently returns the wrong frame
 * on exactly the files that are hardest to debug.
 */
export function sampleIndexAt(track: Mp4Track, time: number): number {
  let best = 0;
  let bestCts = -Infinity;
  for (let i = 0; i < track.samples.length; i++) {
    const cts = track.samples[i].cts;
    if (cts <= time && cts > bestCts) {
      bestCts = cts;
      best = i;
    }
  }
  return best;
}
