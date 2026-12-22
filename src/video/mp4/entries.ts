/**
 * Sample entries: the per-codec description boxes inside `stsd`.
 *
 * They are the one place ISO BMFF stops being a clean box tree — a sample
 * entry is a box whose payload begins with a fixed-size struct and only then
 * contains child boxes, and the size of that struct depends on the entry's
 * own version field. So the generic walker in `boxes.ts` deliberately leaves
 * them alone and they are measured by hand here.
 */

import type { Box, Cursor } from "./boxes";
import { findBox, parseBoxes } from "./boxes";
import {
  aacCodecString,
  av1CodecString,
  avcCodecString,
  decoderSpecificInfoFromEsds,
  esdsObjectTypeIndication,
  hevcCodecString,
  opusHeadFromDOps,
  parseAudioSpecificConfig,
  parseAv1C,
  parseVpcC,
  vp9CodecString,
} from "./codecs";

/* ---------------------------------------------------------------------------
   Sample entries
--------------------------------------------------------------------------- */

export type SampleEntryInfo = {
  format: string;
  codec: string;
  width: number;
  height: number;
  sampleRate: number;
  channels: number;
  description: Uint8Array | null;
};

/** Children of a sample entry, found behind its fixed-size preamble. */
function entryChildren(cursor: Cursor, entry: Box, preamble: number): Box[] {
  const start = entry.dataStart + preamble;
  if (start >= entry.dataEnd) return [];
  return parseBoxes(cursor, start, entry.dataEnd);
}

function payloadOf(cursor: Cursor, box: Box): Uint8Array {
  const from = box.dataStart - cursor.base;
  const to = box.dataEnd - cursor.base;
  if (from < 0 || to > cursor.length || to < from) return new Uint8Array(0);
  return cursor.bytes.subarray(from, to);
}

export function parseVisualEntry(cursor: Cursor, entry: Box): SampleEntryInfo {
  cursor.seek(entry.dataStart - cursor.base);
  cursor.skip(6); // reserved
  cursor.u16(); // data_reference_index
  cursor.skip(16); // pre_defined + reserved + pre_defined[3]
  const width = cursor.u16();
  const height = cursor.u16();
  // horizresolution, vertresolution, reserved, frame_count, compressorname[32],
  // depth, pre_defined — 46 more bytes, bringing the preamble to 78.
  const kids = entryChildren(cursor, entry, 78);

  const info: SampleEntryInfo = {
    format: entry.type,
    codec: entry.type,
    width,
    height,
    sampleRate: 0,
    channels: 0,
    description: null,
  };

  const avcC = findBox(kids, "avcC");
  if (avcC) {
    const bytes = new Uint8Array(payloadOf(cursor, avcC));
    info.description = bytes;
    info.codec = avcCodecString(bytes, entry.type === "avc3" ? "avc3" : "avc1");
    return info;
  }
  const hvcC = findBox(kids, "hvcC");
  if (hvcC) {
    const bytes = new Uint8Array(payloadOf(cursor, hvcC));
    info.description = bytes;
    info.codec = hevcCodecString(bytes, entry.type === "hev1" ? "hev1" : "hvc1");
    return info;
  }
  const vpcC = findBox(kids, "vpcC");
  if (vpcC) {
    // VP9 in MP4 is self-describing; WebCodecs wants no description for it.
    info.codec = vp9CodecString(parseVpcC(payloadOf(cursor, vpcC)));
    if (entry.type === "vp08") info.codec = "vp8";
    return info;
  }
  const av1C = findBox(kids, "av1C");
  if (av1C) {
    const bytes = new Uint8Array(payloadOf(cursor, av1C));
    info.description = bytes;
    info.codec = av1CodecString(parseAv1C(bytes));
    return info;
  }
  return info;
}

export function parseAudioEntry(cursor: Cursor, entry: Box): SampleEntryInfo {
  cursor.seek(entry.dataStart - cursor.base);
  cursor.skip(6);
  cursor.u16(); // data_reference_index
  const version = cursor.u16();
  cursor.u16(); // revision
  cursor.u32(); // vendor
  let channels = cursor.u16();
  cursor.u16(); // sample size
  cursor.u16(); // compression id
  cursor.u16(); // packet size
  let sampleRate = cursor.u32() / 65536;

  // QuickTime sound description v1 adds 4 u32s, v2 adds a 36-byte block whose
  // own fields carry the real rate and channel count.
  let preamble = 28;
  if (version === 1) {
    preamble += 16;
  } else if (version === 2) {
    cursor.u32(); // sizeOfStructOnly
    const f64 = new DataView(
      cursor.bytes.buffer,
      cursor.bytes.byteOffset + cursor.offset,
      8,
    ).getFloat64(0);
    cursor.skip(8);
    const ch = cursor.u32();
    if (f64 > 0) sampleRate = f64;
    if (ch > 0) channels = ch;
    preamble += 36;
  }

  let kids = entryChildren(cursor, entry, preamble);
  const wave = findBox(kids, "wave");
  if (wave?.children) kids = [...kids, ...wave.children];

  const info: SampleEntryInfo = {
    format: entry.type,
    codec: entry.type,
    width: 0,
    height: 0,
    sampleRate,
    channels,
    description: null,
  };

  const esds = findBox(kids, "esds");
  if (esds) {
    const payload = payloadOf(cursor, esds);
    const oti = esdsObjectTypeIndication(payload);
    const dsi = decoderSpecificInfoFromEsds(payload);
    if (oti === 0x69 || oti === 0x6b) {
      info.codec = "mp3";
      return info;
    }
    const asc = dsi ? parseAudioSpecificConfig(dsi) : null;
    info.codec = aacCodecString(asc);
    info.description = dsi ? new Uint8Array(dsi) : null;
    // The stsd fields lie for HE-AAC (they describe the core, not the output),
    // so trust the AudioSpecificConfig whenever we could read one.
    if (asc) {
      info.sampleRate = asc.sampleRate;
      info.channels = asc.channels;
    }
    return info;
  }

  const dops = findBox(kids, "dOps");
  if (dops) {
    const head = opusHeadFromDOps(payloadOf(cursor, dops));
    info.codec = "opus";
    info.description = head;
    if (head) info.channels = head[9];
    // Opus always decodes at 48 kHz regardless of what the entry claims.
    info.sampleRate = 48000;
    return info;
  }

  if (entry.type === ".mp3" || entry.type === "mp3 ") info.codec = "mp3";
  if (entry.type === "fLaC") info.codec = "flac";
  if (entry.type === "alac") info.codec = "alac";
  return info;
}
