/**
 * Codec configuration records: turning `avcC`/`hvcC`/`vpcC`/`av1C`/`esds`/
 * `dOps` into the strings and `description` buffers WebCodecs wants, and back
 * again for the muxer.
 *
 * The non-obvious part is that a WebCodecs codec *string* is not decoration —
 * `VideoDecoder.isConfigSupported()` rejects a profile/level it cannot handle,
 * and Chrome will refuse `"avc1"` with no suffix outright. So every string
 * here is reconstructed from the real configuration record rather than
 * guessed from the sample-entry fourcc.
 */

import { flatten, u8, u16, u24, u32 } from "./boxes";

/* ---------------------------------------------------------------------------
   Bit reader (only AudioSpecificConfig needs sub-byte reads)
--------------------------------------------------------------------------- */

class Bits {
  private readonly b: Uint8Array;
  private at = 0; // bit position
  constructor(bytes: Uint8Array) {
    this.b = bytes;
  }
  get remaining(): number {
    return this.b.length * 8 - this.at;
  }
  read(n: number): number {
    let v = 0;
    for (let i = 0; i < n; i++) {
      const byte = this.b[this.at >> 3] ?? 0;
      const bit = (byte >> (7 - (this.at & 7))) & 1;
      v = v * 2 + bit;
      this.at++;
    }
    return v;
  }
}

/* ---------------------------------------------------------------------------
   Video
--------------------------------------------------------------------------- */

function hex2(n: number): string {
  return (n & 0xff).toString(16).padStart(2, "0");
}

/** `avc1.PPCCLL` — profile_idc, constraint flags, level_idc, straight from
 *  bytes 1..3 of the avcC record. */
export function avcCodecString(avcC: Uint8Array, fourcc = "avc1"): string {
  if (avcC.length < 4) return fourcc;
  return `${fourcc}.${hex2(avcC[1])}${hex2(avcC[2])}${hex2(avcC[3])}`;
}

/**
 * `hvc1.A.B.C.D` per ISO 14496-15 annex E:
 *   A = profile space letter + general_profile_idc
 *   B = general_profile_compatibility_flags, **bit-reversed**, hex, no padding
 *   C = tier ('L' or 'H') + general_level_idc in decimal
 *   D = the six constraint bytes, hex, trailing zero bytes dropped
 */
export function hevcCodecString(hvcC: Uint8Array, fourcc = "hvc1"): string {
  if (hvcC.length < 13) return fourcc;
  const b1 = hvcC[1];
  const profileSpace = (b1 >> 6) & 0x3;
  const tier = (b1 >> 5) & 0x1;
  const profileIdc = b1 & 0x1f;
  const compat = ((hvcC[2] << 24) | (hvcC[3] << 16) | (hvcC[4] << 8) | hvcC[5]) >>> 0;
  let reversed = 0;
  for (let i = 0; i < 32; i++) reversed = ((reversed << 1) | ((compat >>> i) & 1)) >>> 0;
  const level = hvcC[12];

  const constraints: string[] = [];
  // Upper case, matching how ffmpeg and Safari spell these.
  for (let i = 6; i < 12; i++) constraints.push(hex2(hvcC[i]).toUpperCase());
  while (constraints.length > 0 && constraints[constraints.length - 1] === "00") {
    constraints.pop();
  }

  const space = ["", "A", "B", "C"][profileSpace];
  const parts = [
    fourcc,
    `${space}${profileIdc}`,
    reversed.toString(16).toUpperCase(),
    `${tier === 1 ? "H" : "L"}${level}`,
    ...constraints,
  ];
  return parts.join(".");
}

export type VpcC = {
  profile: number;
  level: number;
  bitDepth: number;
  chromaSubsampling: number;
  fullRange: boolean;
  primaries: number;
  transfer: number;
  matrix: number;
};

/** vpcC is a FullBox, so its payload begins after version+flags. */
export function parseVpcC(payload: Uint8Array): VpcC | null {
  if (payload.length < 10) return null;
  const p = payload.subarray(4); // skip version + flags
  if (p.length < 6) return null;
  return {
    profile: p[0],
    level: p[1],
    bitDepth: (p[2] >> 4) & 0xf,
    chromaSubsampling: (p[2] >> 1) & 0x7,
    fullRange: (p[2] & 1) === 1,
    primaries: p[3],
    transfer: p[4],
    matrix: p[5],
  };
}

/** `vp09.PP.LL.DD` (profile, level, bit depth), all zero-padded to two. */
export function vp9CodecString(c: VpcC | null): string {
  if (!c) return "vp09.00.10.08";
  const p = String(c.profile).padStart(2, "0");
  const l = String(c.level).padStart(2, "0");
  const d = String(c.bitDepth).padStart(2, "0");
  return `vp09.${p}.${l}.${d}`;
}

/** Build a vpcC payload (version+flags included) from a vp09.* string. */
export function vpcCFromString(codec: string): Uint8Array {
  const parts = codec.split(".");
  const profile = Number(parts[1] ?? 0) || 0;
  const level = Number(parts[2] ?? 10) || 10;
  const depth = Number(parts[3] ?? 8) || 8;
  // 4:2:0 colocated (1), limited range; bt709 primaries/transfer/matrix.
  const byte2 = ((depth & 0xf) << 4) | ((1 & 0x7) << 1) | 0;
  return flatten([u8(1), u24(0), u8(profile), u8(level), u8(byte2), u8(1), u8(1), u8(1), u16(0)]);
}

export type Av1C = { profile: number; level: number; tier: number; bitDepth: number };

export function parseAv1C(payload: Uint8Array): Av1C | null {
  if (payload.length < 3) return null;
  const profile = (payload[1] >> 5) & 0x7;
  const level = payload[1] & 0x1f;
  const tier = (payload[2] >> 7) & 1;
  const high = (payload[2] >> 6) & 1;
  const twelve = (payload[2] >> 5) & 1;
  const bitDepth = high ? (twelve ? 12 : 10) : 8;
  return { profile, level, tier, bitDepth };
}

/** `av01.P.LLT.DD` — level is two digits, tier is the letter right after. */
export function av1CodecString(c: Av1C | null): string {
  if (!c) return "av01.0.04M.08";
  const lvl = String(c.level).padStart(2, "0");
  const tier = c.tier === 1 ? "H" : "M";
  const depth = String(c.bitDepth).padStart(2, "0");
  return `av01.${c.profile}.${lvl}${tier}.${depth}`;
}

/** Build an av1C payload from an av01.* string, for when the encoder gives
 *  us no `description` (the box is mandatory in MP4, so we cannot skip it). */
export function av1CFromString(codec: string): Uint8Array {
  const m = /^av01\.(\d)\.(\d{2})([MH])\.(\d{2})/.exec(codec);
  const profile = m ? Number(m[1]) : 0;
  const level = m ? Number(m[2]) : 4;
  const tier = m && m[3] === "H" ? 1 : 0;
  const depth = m ? Number(m[4]) : 8;
  const high = depth > 8 ? 1 : 0;
  const twelve = depth === 12 ? 1 : 0;
  const marker = 0x81; // marker=1, version=1
  const b1 = ((profile & 0x7) << 5) | (level & 0x1f);
  // tier, high_bitdepth, twelve_bit, monochrome=0, 4:2:0 (x=1,y=1), csp=0
  const b2 = (tier << 7) | (high << 6) | (twelve << 5) | (0 << 4) | (1 << 3) | (1 << 2) | 0;
  return new Uint8Array([marker, b1, b2, 0x00]);
}

/* ---------------------------------------------------------------------------
   Audio
--------------------------------------------------------------------------- */

const AAC_RATES = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025,
  8000, 7350, 0, 0, 0,
];
const AAC_CHANNELS = [0, 1, 2, 3, 4, 5, 6, 8];

export type AudioSpecificConfig = {
  objectType: number;
  /** Output sample rate: the SBR extension rate when the stream signals one,
   *  because that — not the rate in `stsd` — is what the decoder emits. */
  sampleRate: number;
  channels: number;
  bytes: Uint8Array;
};

export function parseAudioSpecificConfig(
  bytes: Uint8Array,
): AudioSpecificConfig | null {
  if (bytes.length < 2) return null;
  const bits = new Bits(bytes);
  const readType = (): number => {
    const t = bits.read(5);
    return t === 31 ? 32 + bits.read(6) : t;
  };
  const objectType = readType();
  let freqIndex = bits.read(4);
  let sampleRate = freqIndex === 15 ? bits.read(24) : AAC_RATES[freqIndex];
  const chanConfig = bits.read(4);
  let channels = AAC_CHANNELS[chanConfig] ?? 2;

  // Explicit SBR/PS signalling: the real output rate is doubled and the
  // payload carries a second object type behind the extension.
  if (objectType === 5 || objectType === 29) {
    freqIndex = bits.read(4);
    const extRate = freqIndex === 15 ? bits.read(24) : AAC_RATES[freqIndex];
    if (extRate > 0) sampleRate = extRate;
    const inner = readType();
    if (inner === 22 && bits.remaining >= 4) bits.read(4);
    if (objectType === 29 && channels === 1) channels = 2; // parametric stereo
  }

  if (!sampleRate) sampleRate = 44100;
  if (!channels) channels = 2;
  return { objectType, sampleRate, channels, bytes };
}

/** `mp4a.40.N`, where N is the AudioSpecificConfig object type. */
export function aacCodecString(asc: AudioSpecificConfig | null): string {
  return `mp4a.40.${asc ? asc.objectType : 2}`;
}

/** Minimal AudioSpecificConfig for plain AAC-LC, used when an encoder hands
 *  us no description (rare, but Safari has done it). */
export function buildAudioSpecificConfig(
  sampleRate: number,
  channels: number,
  objectType = 2,
): Uint8Array {
  let index = AAC_RATES.indexOf(sampleRate);
  const chanConfig = AAC_CHANNELS.indexOf(channels) >= 0 ? AAC_CHANNELS.indexOf(channels) : 2;
  if (index < 0) {
    // Escape value 15 + an explicit 24-bit rate: 5+4+24+4 = 37 bits.
    const bitsOut = new Uint8Array(5);
    let acc = 0;
    let n = 0;
    let at = 0;
    const push = (v: number, w: number): void => {
      acc = acc * Math.pow(2, w) + v;
      n += w;
      while (n >= 8) {
        n -= 8;
        const div = Math.pow(2, n);
        bitsOut[at++] = Math.floor(acc / div) & 0xff;
        acc -= Math.floor(acc / div) * div;
      }
    };
    push(objectType, 5);
    push(15, 4);
    push(sampleRate, 24);
    push(chanConfig, 4);
    if (n > 0) bitsOut[at++] = (acc << (8 - n)) & 0xff;
    return bitsOut.subarray(0, at);
  }
  index = index < 0 ? 4 : index;
  const b0 = ((objectType & 0x1f) << 3) | ((index >> 1) & 0x7);
  const b1 = ((index & 0x1) << 7) | ((chanConfig & 0xf) << 3);
  return new Uint8Array([b0, b1]);
}

/* -- esds ------------------------------------------------------------------ */

/** Pull the DecoderSpecificInfo (tag 0x05) out of an esds payload. */
export function decoderSpecificInfoFromEsds(payload: Uint8Array): Uint8Array | null {
  // payload starts at the FullBox version+flags of `esds`.
  let at = 4;
  const readLen = (): number => {
    let len = 0;
    for (let i = 0; i < 4; i++) {
      const b = payload[at++];
      if (b === undefined) return len;
      len = (len << 7) | (b & 0x7f);
      if ((b & 0x80) === 0) break;
    }
    return len;
  };
  while (at < payload.length) {
    const tag = payload[at++];
    const len = readLen();
    if (len < 0 || at + len > payload.length) return null;
    if (tag === 0x03) {
      // ES_Descriptor: ES_ID (2) + flags (1), plus optional fields we skip.
      const flags = payload[at + 2];
      let inner = at + 3;
      if (flags & 0x80) inner += 2; // dependsOn_ES_ID
      if (flags & 0x40) inner += 1 + payload[inner]; // URL
      if (flags & 0x20) inner += 2; // OCR_ES_Id
      at = inner;
      continue; // descend into the children in place
    }
    if (tag === 0x04) {
      // DecoderConfigDescriptor: 13 bytes then nested descriptors.
      at += 13;
      continue;
    }
    if (tag === 0x05) return payload.subarray(at, at + len);
    at += len;
  }
  return null;
}

/** Object type indication from a DecoderConfigDescriptor, e.g. 0x40 = AAC. */
export function esdsObjectTypeIndication(payload: Uint8Array): number | null {
  let at = 4;
  const readLen = (): number => {
    let len = 0;
    for (let i = 0; i < 4; i++) {
      const b = payload[at++];
      if (b === undefined) return len;
      len = (len << 7) | (b & 0x7f);
      if ((b & 0x80) === 0) break;
    }
    return len;
  };
  while (at < payload.length) {
    const tag = payload[at++];
    readLen();
    if (tag === 0x03) {
      const flags = payload[at + 2];
      let inner = at + 3;
      if (flags & 0x80) inner += 2;
      if (flags & 0x40) inner += 1 + payload[inner];
      if (flags & 0x20) inner += 2;
      at = inner;
      continue;
    }
    if (tag === 0x04) return payload[at] ?? null;
    return null;
  }
  return null;
}

/** MPEG-4 descriptor length: 7 bits per byte, high bit = "more follows". */
function descriptorLength(n: number): Uint8Array {
  if (n < 0x80) return new Uint8Array([n]);
  if (n < 0x4000) return new Uint8Array([0x80 | (n >> 7), n & 0x7f]);
  if (n < 0x200000) {
    return new Uint8Array([0x80 | (n >> 14), 0x80 | ((n >> 7) & 0x7f), n & 0x7f]);
  }
  return new Uint8Array([
    0x80 | (n >> 21),
    0x80 | ((n >> 14) & 0x7f),
    0x80 | ((n >> 7) & 0x7f),
    n & 0x7f,
  ]);
}

/** Full `esds` payload (version+flags first) wrapping an AudioSpecificConfig. */
export function buildEsdsPayload(asc: Uint8Array, avgBitrate: number): Uint8Array {
  const dsi = flatten([u8(0x05), descriptorLength(asc.length), asc]);
  const sl = new Uint8Array([0x06, 0x01, 0x02]); // SLConfigDescriptor, predefined=2
  const dcdBody = flatten([
    u8(0x40), // objectTypeIndication: MPEG-4 Audio
    u8(0x15), // streamType 5 (audio) << 2 | upStream 0 | reserved 1
    u24(0), // bufferSizeDB
    u32(avgBitrate), // maxBitrate
    u32(avgBitrate), // avgBitrate
    dsi,
  ]);
  const dcd = flatten([u8(0x04), descriptorLength(dcdBody.length), dcdBody]);
  const esBody = flatten([u16(0), u8(0), dcd, sl]);
  const es = flatten([u8(0x03), descriptorLength(esBody.length), esBody]);
  return flatten([u8(0), u24(0), es]);
}

/* -- Opus ------------------------------------------------------------------ */

/**
 * `dOps` and the Ogg `OpusHead` carry the same fields with different framing:
 * dOps drops the 8-byte magic and stores the multi-byte fields big-endian,
 * OpusHead keeps them little-endian. WebCodecs wants OpusHead, so convert.
 */
export function opusHeadFromDOps(dops: Uint8Array): Uint8Array | null {
  if (dops.length < 11) return null;
  const channels = dops[1];
  const preSkip = (dops[2] << 8) | dops[3];
  const rate = ((dops[4] << 24) | (dops[5] << 16) | (dops[6] << 8) | dops[7]) >>> 0;
  const gain = ((dops[8] << 8) | dops[9]) << 16 >> 16;
  const family = dops[10];
  const tail = family === 0 ? new Uint8Array(0) : dops.subarray(11);
  const head = new Uint8Array(19 + tail.length);
  const dv = new DataView(head.buffer);
  head.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64], 0); // "OpusHead"
  head[8] = 1; // version
  head[9] = channels;
  dv.setUint16(10, preSkip, true);
  dv.setUint32(12, rate, true);
  dv.setInt16(16, gain, true);
  head[18] = family;
  head.set(tail, 19);
  return head.subarray(0, family === 0 ? 19 : 19 + tail.length);
}

/** The reverse, for the muxer. Falls back to sane defaults when the encoder
 *  gave no description (pre-skip 312 is libopus' value at 48 kHz). */
export function dOpsFromOpusHead(
  head: Uint8Array | null,
  channels: number,
  sampleRate: number,
): Uint8Array {
  if (head && head.length >= 19) {
    const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
    const ch = head[9];
    const preSkip = dv.getUint16(10, true);
    const rate = dv.getUint32(12, true);
    const gain = dv.getInt16(16, true);
    const family = head[18];
    const tail = family === 0 ? new Uint8Array(0) : head.subarray(19);
    return flatten([
      u8(0),
      u8(ch),
      u16(preSkip),
      u32(rate),
      u16(gain < 0 ? gain + 0x10000 : gain),
      u8(family),
      tail,
    ]);
  }
  return flatten([u8(0), u8(channels), u16(312), u32(sampleRate), u16(0), u8(0)]);
}
