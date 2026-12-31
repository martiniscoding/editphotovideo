/**
 * ISO BMFF (MP4/MOV) boxes: a cursor for reading them and a tiny tree for
 * writing them.
 *
 * The one non-obvious decision is on the writing side. A box cannot know its
 * own length until its children exist, and the naive fix — concatenate at
 * every level — copies the whole payload once per level of nesting, which for
 * a `moov` with ten thousand samples is several megabytes copied five times
 * over. So a written box is a *tree* of `Uint8Array` leaves (`Part`), lengths
 * are measured by walking the tree, and exactly one allocation happens at the
 * end in `flatten()`. The muxer leans on this hard: it builds `moov` twice
 * (once to learn its size, once with real chunk offsets folded in) and the
 * second build has to be cheap.
 *
 * Everything in ISO BMFF is big-endian, and sizes include the header, which is
 * the source of roughly every off-by-eight in this file's history.
 */

/* ---------------------------------------------------------------------------
   Reading
--------------------------------------------------------------------------- */

/** Thrown only when a file is not an ISO BMFF file at all. Parsing a *damaged*
 *  file returns whatever was readable instead — see `demux.ts`. */
export class Mp4ParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Mp4ParseError";
  }
}

/** A big-endian cursor over a slice of bytes. Bounds-checked: reading past the
 *  end throws, so a truncated file fails at a known point instead of silently
 *  producing garbage offsets. */
export class Cursor {
  readonly bytes: Uint8Array;
  readonly view: DataView;
  /** Absolute offset of `bytes[0]` inside the original file, so that offsets
   *  recorded in sample tables stay meaningful after sub-cursoring. */
  readonly base: number;
  offset: number;

  constructor(data: Uint8Array | ArrayBuffer, offset = 0, base = 0) {
    const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
    this.bytes = u8;
    this.view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    this.offset = offset;
    this.base = base;
  }

  get length(): number {
    return this.bytes.length;
  }
  get remaining(): number {
    return this.bytes.length - this.offset;
  }
  get absolute(): number {
    return this.base + this.offset;
  }
  get eof(): boolean {
    return this.offset >= this.bytes.length;
  }

  seek(o: number): this {
    this.offset = o;
    return this;
  }
  skip(n: number): this {
    this.offset += n;
    return this;
  }

  private need(n: number): number {
    const at = this.offset;
    if (at < 0 || at + n > this.bytes.length) {
      throw new Mp4ParseError(
        `read of ${n} at ${at} past end (${this.bytes.length})`,
      );
    }
    this.offset = at + n;
    return at;
  }

  u8(): number {
    return this.view.getUint8(this.need(1));
  }
  i8(): number {
    return this.view.getInt8(this.need(1));
  }
  u16(): number {
    return this.view.getUint16(this.need(2));
  }
  i16(): number {
    return this.view.getInt16(this.need(2));
  }
  u24(): number {
    const at = this.need(3);
    const b = this.bytes;
    return (b[at] << 16) | (b[at + 1] << 8) | b[at + 2];
  }
  u32(): number {
    return this.view.getUint32(this.need(4));
  }
  i32(): number {
    return this.view.getInt32(this.need(4));
  }

  /** 64-bit unsigned as a JS number. Exact below 2^53, which covers every real
   *  file offset and every plausible duration; BigInt is avoided because the
   *  project targets ES2017 and BigInt literals are not available. */
  u64(): number {
    const hi = this.u32();
    const lo = this.u32();
    return hi * 0x1_0000_0000 + lo;
  }
  i64(): number {
    const hi = this.i32();
    const lo = this.u32();
    return hi * 0x1_0000_0000 + lo;
  }

  /** 16.16 fixed point. */
  fixed16(): number {
    return this.i32() / 65536;
  }
  /** 8.8 fixed point. */
  fixed8(): number {
    return this.i16() / 256;
  }

  fourcc(): string {
    const at = this.need(4);
    const b = this.bytes;
    return String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);
  }

  /** `n` bytes as latin-1 text, stopping at the first NUL. */
  string(n: number): string {
    const at = this.need(n);
    let out = "";
    for (let i = 0; i < n; i++) {
      const c = this.bytes[at + i];
      if (c === 0) break;
      out += String.fromCharCode(c);
    }
    return out;
  }

  /** NUL-terminated string, consuming the terminator. */
  cstring(limit = 1024): string {
    let out = "";
    for (let i = 0; i < limit && !this.eof; i++) {
      const c = this.u8();
      if (c === 0) return out;
      out += String.fromCharCode(c);
    }
    return out;
  }

  /** A view (no copy) of the next `n` bytes. */
  bytesOf(n: number): Uint8Array {
    const at = this.need(n);
    return this.bytes.subarray(at, at + n);
  }

  /** A copy of the next `n` bytes, for data that outlives the source buffer. */
  copyOf(n: number): Uint8Array {
    return new Uint8Array(this.bytesOf(n));
  }

  /** A cursor over the next `n` bytes, keeping absolute offsets correct. */
  sub(n: number): Cursor {
    const at = this.offset;
    const slice = this.bytesOf(n);
    return new Cursor(slice, 0, this.base + at);
  }

  /** version + flags of a FullBox. */
  fullHeader(): { version: number; flags: number } {
    const version = this.u8();
    const flags = this.u24();
    return { version, flags };
  }
}

export type Box = {
  type: string;
  /** Absolute offset of the box header. */
  start: number;
  /** Total size, header included. */
  size: number;
  /** 8, 16 (largesize) or +16 again for a `uuid` box. */
  headerSize: number;
  /** Absolute offset of the first payload byte. */
  dataStart: number;
  /** Absolute offset one past the last payload byte. */
  dataEnd: number;
  /** Lowercase hex of the extended type, for `uuid` boxes. */
  uuid?: string;
  children?: Box[];
};

/**
 * Containers we recurse into, and how many payload bytes to step over before
 * the first child. `stsd` and `dref` are FullBoxes with an entry count in
 * front of their children; the rest are plain. Sample entries (`avc1`,
 * `mp4a`, …) are deliberately *not* here: their preamble length depends on
 * their own contents, so `demux.ts` walks them by hand.
 */
const CONTAINERS: Record<string, number> = {
  moov: 0,
  trak: 0,
  edts: 0,
  mdia: 0,
  minf: 0,
  dinf: 0,
  stbl: 0,
  mvex: 0,
  moof: 0,
  traf: 0,
  mfra: 0,
  udta: 0,
  tref: 0,
  trgr: 0,
  sinf: 0,
  schi: 0,
  wave: 0,
  stsd: 8,
  dref: 8,
};

/** `meta` is a FullBox in ISO BMFF but a plain container in QuickTime files.
 *  Decide by looking at whether a sane box header sits at +0 or at +4. */
function metaSkip(cursor: Cursor, dataStart: number, dataEnd: number): number {
  const looksLikeBox = (at: number): boolean => {
    if (at + 8 > dataEnd) return false;
    const rel = at - cursor.base;
    const size =
      (cursor.bytes[rel] << 24) |
      (cursor.bytes[rel + 1] << 16) |
      (cursor.bytes[rel + 2] << 8) |
      cursor.bytes[rel + 3];
    if (size < 8 || at + size > dataEnd + 8) return false;
    for (let i = 4; i < 8; i++) {
      const c = cursor.bytes[rel + i];
      if (c < 0x20 || c > 0x7e) return false;
    }
    return true;
  };
  return looksLikeBox(dataStart) ? 0 : 4;
}

/**
 * Parse the boxes in `[start, end)` of `cursor`, recursing into known
 * containers. Offsets in the result are absolute (`cursor.base` included).
 *
 * Defensive by design: a nonsense size stops the walk and returns what was
 * parsed so far rather than throwing, because half a moov is far more useful
 * than an exception.
 */
export function parseBoxes(cursor: Cursor, start: number, end: number): Box[] {
  const out: Box[] = [];
  const limit = Math.min(end, cursor.base + cursor.length);
  let at = start;

  while (at + 8 <= limit) {
    const rel = at - cursor.base;
    if (rel < 0) break;
    let size: number;
    let type: string;
    try {
      cursor.seek(rel);
      size = cursor.u32();
      type = cursor.fourcc();
    } catch {
      break;
    }
    let headerSize = 8;
    if (size === 1) {
      // largesize: the real 64-bit size follows the type.
      try {
        size = cursor.u64();
      } catch {
        break;
      }
      headerSize = 16;
    } else if (size === 0) {
      // "to the end of the file" — legal for the last box only.
      size = limit - at;
    }
    if (size < headerSize || at + size > limit) {
      // Truncated or corrupt. Salvage the box if its header was sane.
      if (size >= headerSize && at + headerSize <= limit) {
        out.push({
          type,
          start: at,
          size: limit - at,
          headerSize,
          dataStart: at + headerSize,
          dataEnd: limit,
        });
      }
      break;
    }

    let uuid: string | undefined;
    if (type === "uuid" && at + headerSize + 16 <= limit) {
      let hex = "";
      for (let i = 0; i < 16; i++) hex += cursor.u8().toString(16).padStart(2, "0");
      uuid = hex;
      headerSize += 16;
    }

    const box: Box = {
      type,
      start: at,
      size,
      headerSize,
      dataStart: at + headerSize,
      dataEnd: at + size,
      uuid,
    };

    let skip: number | undefined = CONTAINERS[type];
    if (type === "meta") skip = metaSkip(cursor, box.dataStart, box.dataEnd);
    if (skip !== undefined && box.dataStart + skip < box.dataEnd) {
      box.children = parseBoxes(cursor, box.dataStart + skip, box.dataEnd);
    }

    out.push(box);
    at += size;
  }

  return out;
}

/** First direct child of `type`, or null. */
export function findBox(boxes: Box[] | undefined, type: string): Box | null {
  if (!boxes) return null;
  for (const b of boxes) if (b.type === type) return b;
  return null;
}

/** All direct children of `type`. */
export function findBoxes(boxes: Box[] | undefined, type: string): Box[] {
  if (!boxes) return [];
  return boxes.filter((b) => b.type === type);
}

/** Walk a slash path, e.g. `path(moov, "trak/mdia/minf/stbl")`. */
export function path(root: Box | Box[] | null, p: string): Box | null {
  let boxes = Array.isArray(root) ? root : root?.children;
  let found: Box | null = null;
  for (const part of p.split("/")) {
    found = findBox(boxes, part);
    if (!found) return null;
    boxes = found.children;
  }
  return found;
}

/** A cursor positioned at a box's payload. */
export function boxCursor(cursor: Cursor, box: Box): Cursor {
  cursor.seek(box.dataStart - cursor.base);
  return cursor;
}

/* ---------------------------------------------------------------------------
   Writing
--------------------------------------------------------------------------- */

/** A tree of byte runs. Flattened exactly once, by `flatten()`. */
export type Part = Uint8Array | Part[];

export function partLength(p: Part): number {
  if (p instanceof Uint8Array) return p.length;
  let n = 0;
  for (const c of p) n += partLength(c);
  return n;
}

export function flatten(p: Part): Uint8Array {
  const out = new Uint8Array(partLength(p));
  let at = 0;
  const walk = (q: Part): void => {
    if (q instanceof Uint8Array) {
      out.set(q, at);
      at += q.length;
      return;
    }
    for (const c of q) walk(c);
  };
  walk(p);
  return out;
}

export function u8(n: number): Uint8Array {
  return new Uint8Array([n & 0xff]);
}

export function u16(n: number): Uint8Array {
  return new Uint8Array([(n >>> 8) & 0xff, n & 0xff]);
}

export function i16(n: number): Uint8Array {
  return u16(n < 0 ? n + 0x10000 : n);
}

export function u24(n: number): Uint8Array {
  return new Uint8Array([(n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
}

export function u32(n: number): Uint8Array {
  // `>>> 0` first: bitwise ops on values above 2^31 would go negative.
  const v = n >>> 0;
  return new Uint8Array([(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]);
}

export function i32(n: number): Uint8Array {
  return u32(n < 0 ? n + 0x1_0000_0000 : n);
}

/** 64-bit big-endian from a JS number (exact below 2^53). */
export function u64(n: number): Uint8Array {
  const hi = Math.floor(n / 0x1_0000_0000);
  const lo = n >>> 0 === n ? n : n - hi * 0x1_0000_0000;
  return new Uint8Array([...u32(hi), ...u32(lo >>> 0)]);
}

/** 16.16 fixed point. */
export function fixed16(n: number): Uint8Array {
  return i32(Math.round(n * 65536));
}

/** 8.8 fixed point. */
export function fixed8(n: number): Uint8Array {
  return i16(Math.round(n * 256));
}

export function fourcc(s: string): Uint8Array {
  const out = new Uint8Array(4);
  for (let i = 0; i < 4; i++) out[i] = i < s.length ? s.charCodeAt(i) & 0xff : 0x20;
  return out;
}

export function ascii(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

/** NUL-terminated latin-1 string. */
export function cstring(s: string): Uint8Array {
  return flatten([ascii(s), u8(0)]);
}

export function zeros(n: number): Uint8Array {
  return new Uint8Array(n);
}

/** The 3x3 display matrix, as nine 16.16 values (the last column is 2.30). */
export const IDENTITY_MATRIX: Uint8Array = flatten([
  u32(0x0001_0000), u32(0), u32(0),
  u32(0), u32(0x0001_0000), u32(0),
  u32(0), u32(0), u32(0x4000_0000),
]);

/**
 * The `tkhd` display matrix for a quarter-turn rotation.
 *
 * Nine values laid out as `a b u / c d v / x y w`, the first six in 16.16 and
 * the last three in 2.30. Rotation only touches `a b c d`, which hold
 * `cos sin -sin cos`, so each quarter turn is one of four exact integer sets
 * and there is no trigonometry to round.
 *
 * The coded width and height in `tkhd` stay as they are: a portrait phone
 * video is a landscape frame plus a quarter turn, and that is how every
 * player expects to be told. Rewriting the dimensions instead would describe
 * a frame the samples do not contain.
 */
export function displayMatrix(rotation: 0 | 90 | 180 | 270): Uint8Array {
  const ONE = 0x0001_0000;
  const W = 0x4000_0000;
  if (rotation === 90) {
    return flatten([i32(0), i32(ONE), u32(0), i32(-ONE), i32(0), u32(0), u32(0), u32(0), u32(W)]);
  }
  if (rotation === 180) {
    return flatten([i32(-ONE), i32(0), u32(0), i32(0), i32(-ONE), u32(0), u32(0), u32(0), u32(W)]);
  }
  if (rotation === 270) {
    return flatten([i32(0), i32(-ONE), u32(0), i32(ONE), i32(0), u32(0), u32(0), u32(0), u32(W)]);
  }
  return IDENTITY_MATRIX;
}

/** `size type payload…`, with largesize when the payload needs it. */
export function box(type: string, ...parts: Part[]): Part {
  let len = 8;
  for (const p of parts) len += partLength(p);
  if (len > 0xffff_fffe) {
    return [u32(1), fourcc(type), u64(len + 8), parts];
  }
  return [u32(len), fourcc(type), parts];
}

/** A box whose payload begins with a one-byte version and 24-bit flags. */
export function fullBox(
  type: string,
  version: number,
  flags: number,
  ...parts: Part[]
): Part {
  return box(type, u8(version), u24(flags), parts);
}

/* ---------------------------------------------------------------------------
   Sniffing
--------------------------------------------------------------------------- */

function tag(bytes: Uint8Array, at: number, s: string): boolean {
  if (at + s.length > bytes.length) return false;
  for (let i = 0; i < s.length; i++) {
    if (bytes[at + i] !== s.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * Identify a container from its first bytes. Cheap and allocation-free: pass
 * the first ~64 bytes of the file, nothing more is read.
 */
export function sniffContainer(
  bytes: Uint8Array,
): "mp4" | "webm" | "ogg" | "unknown" {
  if (bytes.length >= 4) {
    // EBML magic — Matroska and WebM share it; we report "webm" for both.
    if (
      bytes[0] === 0x1a &&
      bytes[1] === 0x45 &&
      bytes[2] === 0xdf &&
      bytes[3] === 0xa3
    ) {
      return "webm";
    }
    if (tag(bytes, 0, "OggS")) return "ogg";
  }
  // An ISO BMFF file starts with some box; `ftyp` is near-universal but MOV
  // files in the wild lead with `moov`, `mdat`, `free`, `skip` or `wide`.
  for (const t of ["ftyp", "styp", "moov", "mdat", "free", "skip", "wide", "pnot"]) {
    if (tag(bytes, 4, t)) return "mp4";
  }
  return "unknown";
}
