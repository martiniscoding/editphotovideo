/**
 * The `stbl` sample tables, turned into one flat list of samples.
 *
 * Five run-length-coded tables have to be walked in lockstep to answer the
 * only question anyone ever asks — "where is sample N, how big is it, and
 * when does it play" — and getting any one of them subtly wrong produces a
 * file that decodes to green mush rather than an error. So this is written as
 * a single pass that materialises every sample up front: a 2-hour 60 fps clip
 * is ~430k entries, perfectly affordable, and it means seeking is an array
 * index instead of five binary searches.
 *
 * Times here are in media-timescale ticks; `demux.ts` converts to seconds.
 */

import type { Box, Cursor } from "./boxes";
import { findBox } from "./boxes";

export type RawSample = {
  index: number;
  offset: number;
  size: number;
  dtsTicks: number;
  ctsTicks: number;
  durationTicks: number;
  sync: boolean;
  /** 1-based index into `stsd`; matters only for files that switch config. */
  descriptionIndex: number;
};

function at(cursor: Cursor, box: Box, extra = 0): Cursor {
  return cursor.seek(box.dataStart - cursor.base + extra);
}

/** stts: run-length (count, delta) pairs covering every sample in order. */
function readStts(cursor: Cursor, box: Box | null): { count: number; delta: number }[] {
  if (!box) return [];
  const c = at(cursor, box);
  c.fullHeader();
  const n = c.u32();
  const out: { count: number; delta: number }[] = [];
  for (let i = 0; i < n && c.remaining >= 8; i++) {
    out.push({ count: c.u32(), delta: c.u32() });
  }
  return out;
}

/** ctts: composition offsets. Version 1 makes them signed, which is how
 *  modern encoders avoid shifting the whole presentation timeline forward. */
function readCtts(cursor: Cursor, box: Box | null): { count: number; offset: number }[] {
  if (!box) return [];
  const c = at(cursor, box);
  const { version } = c.fullHeader();
  const n = c.u32();
  const out: { count: number; offset: number }[] = [];
  for (let i = 0; i < n && c.remaining >= 8; i++) {
    const count = c.u32();
    const offset = version === 1 ? c.i32() : c.u32();
    out.push({ count, offset });
  }
  return out;
}

/** stss: 1-based sample numbers that are sync samples. Absent = all sync. */
function readStss(cursor: Cursor, box: Box | null): Set<number> | null {
  if (!box) return null;
  const c = at(cursor, box);
  c.fullHeader();
  const n = c.u32();
  const out = new Set<number>();
  for (let i = 0; i < n && c.remaining >= 4; i++) out.add(c.u32());
  return out;
}

type StscEntry = { firstChunk: number; samplesPerChunk: number; descriptionIndex: number };

function readStsc(cursor: Cursor, box: Box | null): StscEntry[] {
  if (!box) return [];
  const c = at(cursor, box);
  c.fullHeader();
  const n = c.u32();
  const out: StscEntry[] = [];
  for (let i = 0; i < n && c.remaining >= 12; i++) {
    out.push({
      firstChunk: c.u32(),
      samplesPerChunk: c.u32(),
      descriptionIndex: c.u32(),
    });
  }
  return out;
}

/** stsz, or stz2 with its 4/8/16-bit packed field. */
function readSizes(
  cursor: Cursor,
  stsz: Box | null,
  stz2: Box | null,
): { sizes: number[]; count: number } {
  if (stsz) {
    const c = at(cursor, stsz);
    c.fullHeader();
    const uniform = c.u32();
    const count = c.u32();
    if (uniform !== 0) return { sizes: [], count };
    const sizes: number[] = new Array(count);
    for (let i = 0; i < count; i++) sizes[i] = c.remaining >= 4 ? c.u32() : 0;
    return { sizes, count };
  }
  if (stz2) {
    const c = at(cursor, stz2);
    c.fullHeader();
    c.u24();
    const fieldSize = c.u8();
    const count = c.u32();
    const sizes: number[] = new Array(count);
    if (fieldSize === 4) {
      for (let i = 0; i < count; i += 2) {
        const b = c.remaining >= 1 ? c.u8() : 0;
        sizes[i] = (b >> 4) & 0xf;
        if (i + 1 < count) sizes[i + 1] = b & 0xf;
      }
    } else if (fieldSize === 8) {
      for (let i = 0; i < count; i++) sizes[i] = c.remaining >= 1 ? c.u8() : 0;
    } else {
      for (let i = 0; i < count; i++) sizes[i] = c.remaining >= 2 ? c.u16() : 0;
    }
    return { sizes, count };
  }
  return { sizes: [], count: 0 };
}

function readChunkOffsets(cursor: Cursor, stco: Box | null, co64: Box | null): number[] {
  const box = stco ?? co64;
  if (!box) return [];
  const c = at(cursor, box);
  c.fullHeader();
  const n = c.u32();
  const wide = box.type === "co64";
  const out: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = (wide ? c.remaining >= 8 : c.remaining >= 4) ? (wide ? c.u64() : c.u32()) : 0;
  }
  return out;
}

/** Uniform size from stsz, when the table is omitted (constant-size audio). */
function uniformSize(cursor: Cursor, stsz: Box | null): number {
  if (!stsz) return 0;
  const c = at(cursor, stsz);
  c.fullHeader();
  return c.u32();
}

/**
 * Materialise every sample of one track. Returns an empty list rather than
 * throwing when the tables disagree, so one broken track cannot take the
 * whole file down.
 */
export function buildSampleTable(cursor: Cursor, stbl: Box): RawSample[] {
  const kids = stbl.children;
  const stszBox = findBox(kids, "stsz");
  const stz2Box = findBox(kids, "stz2");

  const stts = readStts(cursor, findBox(kids, "stts"));
  const ctts = readCtts(cursor, findBox(kids, "ctts"));
  const stss = readStss(cursor, findBox(kids, "stss"));
  const stsc = readStsc(cursor, findBox(kids, "stsc"));
  const { sizes, count } = readSizes(cursor, stszBox, stz2Box);
  const flat = sizes.length === 0 ? uniformSize(cursor, stszBox) : 0;
  const chunks = readChunkOffsets(
    cursor,
    findBox(kids, "stco"),
    findBox(kids, "co64"),
  );

  if (count === 0 || chunks.length === 0) return [];

  const out: RawSample[] = new Array(count);

  // Decode times: walk the stts runs, accumulating ticks.
  let sttsRun = 0;
  let sttsLeft = stts.length > 0 ? stts[0].count : count;
  let dts = 0;
  // Composition offsets: a parallel walk over the ctts runs.
  let cttsRun = 0;
  let cttsLeft = ctts.length > 0 ? ctts[0].count : 0;

  // Chunk walk: stsc gives, for a range of chunks, how many samples each has.
  let stscRun = 0;
  let chunkIndex = 0;
  let sampleInChunk = 0;
  let chunkOffset = chunks[0];
  let samplesPerChunk = stsc.length > 0 ? stsc[0].samplesPerChunk : count;
  let descriptionIndex = stsc.length > 0 ? stsc[0].descriptionIndex : 1;

  for (let i = 0; i < count; i++) {
    if (chunkIndex >= chunks.length) {
      // Fewer chunks than the sample count implies: salvage what we have.
      return out.slice(0, i);
    }

    const size = sizes.length > 0 ? (sizes[i] ?? 0) : flat;
    const delta = stts.length > 0 ? stts[sttsRun].delta : 0;
    const cto = ctts.length > 0 && cttsRun < ctts.length ? ctts[cttsRun].offset : 0;

    out[i] = {
      index: i,
      offset: chunkOffset,
      size,
      dtsTicks: dts,
      ctsTicks: dts + cto,
      durationTicks: delta,
      sync: stss === null ? true : stss.has(i + 1),
      descriptionIndex,
    };

    chunkOffset += size;
    dts += delta;

    if (stts.length > 0 && --sttsLeft <= 0 && sttsRun + 1 < stts.length) {
      sttsRun++;
      sttsLeft = stts[sttsRun].count;
    }
    if (ctts.length > 0 && --cttsLeft <= 0 && cttsRun + 1 < ctts.length) {
      cttsRun++;
      cttsLeft = ctts[cttsRun].count;
    }

    if (++sampleInChunk >= samplesPerChunk) {
      sampleInChunk = 0;
      chunkIndex++;
      // stsc entries are 1-based and describe chunks from firstChunk onward.
      while (
        stscRun + 1 < stsc.length &&
        chunkIndex + 1 >= stsc[stscRun + 1].firstChunk
      ) {
        stscRun++;
      }
      if (stsc.length > 0) {
        samplesPerChunk = Math.max(1, stsc[stscRun].samplesPerChunk);
        descriptionIndex = stsc[stscRun].descriptionIndex;
      }
      if (chunkIndex < chunks.length) chunkOffset = chunks[chunkIndex];
    }
  }

  return out;
}

/** elst, reduced to the one thing that matters for playback timing. */
export type EditInfo = {
  /** Seconds of blank to insert before the media starts. */
  emptyLead: number;
  /** Media time (seconds) the first real edit starts at. */
  mediaStart: number;
  /**
   * Seconds of media the first real edit presents, or 0 when there is no
   * edit list at all.
   *
   * The head of a track is trimmed by `mediaStart`; this is what bounds the
   * *tail*. An AAC encoder flushes a final partial frame, so the media runs a
   * few hundred samples past the real end and the edit list is what hides
   * them. Zero means "no edit list said otherwise, present everything".
   */
  presented: number;
};

export function readElst(
  cursor: Cursor,
  elst: Box | null,
  movieTimescale: number,
  mediaTimescale: number,
): EditInfo {
  const info: EditInfo = { emptyLead: 0, mediaStart: 0, presented: 0 };
  if (!elst || movieTimescale <= 0 || mediaTimescale <= 0) return info;
  const c = at(cursor, elst);
  const { version } = c.fullHeader();
  const n = c.u32();
  for (let i = 0; i < n; i++) {
    const need = version === 1 ? 20 : 12;
    if (c.remaining < need) break;
    const segDuration = version === 1 ? c.u64() : c.u32();
    const mediaTime = version === 1 ? c.i64() : c.i32();
    c.u16(); // media_rate_integer
    c.u16(); // media_rate_fraction
    if (mediaTime === -1) {
      // An empty edit: the track is silent/black for this long first.
      info.emptyLead += segDuration / movieTimescale;
      continue;
    }
    info.mediaStart = mediaTime / mediaTimescale;
    info.presented = segDuration / movieTimescale;
    break; // Only the first real edit is honoured; the rest need a full EDL.
  }
  return info;
}
