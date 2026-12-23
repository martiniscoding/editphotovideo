/**
 * Reading the metadata out of a HEIC container.
 *
 * A HEIC is an ISO base media file: a tree of boxes, with the photo and its
 * metadata stored side by side as numbered "items". The Exif block an iPhone
 * writes — the one that holds the GPS coordinates of your front door — is an
 * item of type `Exif` whose payload is an ordinary TIFF structure, byte for
 * byte the same thing a JPEG carries in its APP1 segment.
 *
 * That last fact is what this module leans on. Rather than write a second EXIF
 * parser — and a privacy feature does not want two parsers that can disagree —
 * it lifts the TIFF block out of the container and wraps it in a minimal but
 * valid JPEG, which `exif.ts` then reads with exactly the code that has always
 * read JPEGs. `readExif` on the result is `readExif` on the real thing.
 *
 * Only reading happens here. Nothing in a HEIC can be rewritten in place: the
 * item offset table (`iloc`) points at absolute byte positions, so removing an
 * item shifts the pixel payload out from under its own pointers. Removing a
 * HEIC's metadata therefore means decoding and re-encoding it, which the
 * metadata tool does, and says it is doing.
 */

export type HeicMetadata = {
  /** Four-character item types found in the container, in file order. */
  itemTypes: string[];
  /** The TIFF block from the `Exif` item, ready for `exifTiffAsJpeg`. */
  exifTiff: Uint8Array<ArrayBuffer> | null;
  /** Size of the whole Exif item, including the header we skipped. */
  exifBytes: number;
  /** The XMP packet, if the container carries one as a `mime` item. */
  xmp: string | null;
  xmpBytes: number;
  /** Any embedded ICC colour profile, as bytes. */
  iccBytes: number;
  /** Everything above added up — what a strip would be removing. */
  totalBytes: number;
  /** Top-level image items (`hvc1`, `av01`, `grid`, …). More than one means a burst or Live Photo. */
  imageItems: number;
};

const EMPTY: HeicMetadata = {
  itemTypes: [],
  exifTiff: null,
  exifBytes: 0,
  xmp: null,
  xmpBytes: 0,
  iccBytes: 0,
  totalBytes: 0,
  imageItems: 0,
};

/* ---------------------------------------------------------------------------
   Box walking
--------------------------------------------------------------------------- */

type Box = { type: string; start: number; end: number; bodyStart: number };

function fourcc(b: Uint8Array, at: number): string {
  return String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);
}

/**
 * The children of one box. Sizes are not trusted: a truncated or hostile file
 * must stop the walk, never send it backwards into an endless loop.
 */
function boxes(b: Uint8Array, start: number, end: number): Box[] {
  const out: Box[] = [];
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let p = start;
  while (p + 8 <= end) {
    let size = dv.getUint32(p);
    const type = fourcc(b, p + 4);
    let header = 8;
    if (size === 1) {
      if (p + 16 > end) break;
      const big = dv.getBigUint64(p + 8);
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) break;
      size = Number(big);
      header = 16;
    } else if (size === 0) {
      size = end - p;
    }
    if (size < header || p + size > end) break;
    out.push({ type, start: p, end: p + size, bodyStart: p + header });
    p += size;
    // Guard against a zero-advance loop on a malformed box.
    if (size === 0) break;
  }
  return out;
}

function child(b: Uint8Array, parent: Box, type: string, fullBox = false): Box | null {
  const from = fullBox ? parent.bodyStart + 4 : parent.bodyStart;
  for (const box of boxes(b, from, parent.end)) if (box.type === type) return box;
  return null;
}

/* ---------------------------------------------------------------------------
   iinf: which item is which
--------------------------------------------------------------------------- */

function readItemTypes(b: Uint8Array, iinf: Box): Map<number, string> {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const version = b[iinf.bodyStart];
  // The entry count is 16 bit in version 0 and 32 bit from version 1.
  const listStart = iinf.bodyStart + 4 + (version === 0 ? 2 : 4);
  const out = new Map<number, string>();
  for (const infe of boxes(b, listStart, iinf.end)) {
    if (infe.type !== "infe") continue;
    const v = b[infe.bodyStart];
    let p = infe.bodyStart + 4;
    if (v < 2) continue; // version 0/1 entries do not carry an item type
    let id: number;
    if (v === 2) {
      id = dv.getUint16(p);
      p += 2;
    } else {
      id = dv.getUint32(p);
      p += 4;
    }
    p += 2; // protection index
    if (p + 4 > infe.end) continue;
    out.set(id, fourcc(b, p));
  }
  return out;
}

/* ---------------------------------------------------------------------------
   iloc: where each item's bytes are
--------------------------------------------------------------------------- */

type Extent = { offset: number; length: number };

function readItemLocations(b: Uint8Array, iloc: Box): Map<number, Extent[]> {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out = new Map<number, Extent[]>();
  const version = b[iloc.bodyStart];
  let p = iloc.bodyStart + 4;
  if (p + 2 > iloc.end) return out;

  const offsetSize = b[p] >> 4;
  const lengthSize = b[p] & 0x0f;
  const baseOffsetSize = b[p + 1] >> 4;
  const indexSize = version >= 1 ? b[p + 1] & 0x0f : 0;
  p += 2;

  let count: number;
  if (version < 2) {
    count = dv.getUint16(p);
    p += 2;
  } else {
    count = dv.getUint32(p);
    p += 4;
  }

  const readInt = (at: number, size: number): number => {
    if (size === 0) return 0;
    let v = 0;
    for (let i = 0; i < size; i++) v = v * 256 + b[at + i];
    return v;
  };

  for (let i = 0; i < count && p < iloc.end; i++) {
    let id: number;
    if (version < 2) {
      id = dv.getUint16(p);
      p += 2;
    } else {
      id = dv.getUint32(p);
      p += 4;
    }
    let method = 0;
    if (version >= 1) {
      method = dv.getUint16(p) & 0x0f;
      p += 2;
    }
    p += 2; // data_reference_index
    const base = readInt(p, baseOffsetSize);
    p += baseOffsetSize;
    const extentCount = dv.getUint16(p);
    p += 2;
    const extents: Extent[] = [];
    for (let e = 0; e < extentCount; e++) {
      p += indexSize;
      const offset = readInt(p, offsetSize);
      p += offsetSize;
      const length = readInt(p, lengthSize);
      p += lengthSize;
      // construction_method 0 means "offset into this file", which is what
      // every camera writes for Exif. 1 (into an `idat` box) and 2 (into
      // another item) are left alone rather than guessed at.
      if (method === 0) extents.push({ offset: base + offset, length });
    }
    if (extents.length) out.set(id, extents);
  }
  return out;
}

function gather(
  b: Uint8Array<ArrayBuffer>,
  extents: Extent[],
): Uint8Array<ArrayBuffer> | null {
  let total = 0;
  for (const e of extents) {
    if (e.offset < 0 || e.length < 0 || e.offset + e.length > b.length) return null;
    total += e.length;
  }
  if (total === 0) return null;
  const out = new Uint8Array(total);
  let at = 0;
  for (const e of extents) {
    out.set(b.subarray(e.offset, e.offset + e.length), at);
    at += e.length;
  }
  return out;
}

/* ---------------------------------------------------------------------------
   Payload shapes
--------------------------------------------------------------------------- */

function looksLikeTiff(b: Uint8Array, at: number): boolean {
  if (at + 4 > b.length) return false;
  const le = b[at] === 0x49 && b[at + 1] === 0x49 && b[at + 2] === 0x2a && b[at + 3] === 0x00;
  const be = b[at] === 0x4d && b[at + 1] === 0x4d && b[at + 2] === 0x00 && b[at + 3] === 0x2a;
  return le || be;
}

/**
 * An `Exif` item starts with a four-byte count of padding before the TIFF
 * header. Some writers get that field wrong, so the header is looked for
 * directly when the declared position does not hold one.
 */
function exifPayloadToTiff(
  payload: Uint8Array<ArrayBuffer>,
): Uint8Array<ArrayBuffer> | null {
  if (payload.length < 8) return null;
  const skip =
    (payload[0] << 24) | (payload[1] << 16) | (payload[2] << 8) | payload[3];
  const declared = 4 + skip;
  if (skip >= 0 && declared < payload.length && looksLikeTiff(payload, declared)) {
    return payload.subarray(declared);
  }
  for (let i = 0; i < Math.min(payload.length - 4, 64); i++) {
    if (looksLikeTiff(payload, i)) return payload.subarray(i);
  }
  return null;
}

const XMP_MARK = "<x:xmpmeta";

function asText(b: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: false }).decode(b);
}

/* ---------------------------------------------------------------------------
   Public
--------------------------------------------------------------------------- */

/** Read what a HEIC container is carrying besides pixels. Never throws. */
export async function readHeicMetadata(file: Blob): Promise<HeicMetadata> {
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return EMPTY;
  }
  try {
    const top = boxes(bytes, 0, bytes.length);
    const meta = top.find((x) => x.type === "meta");
    if (!meta) return EMPTY;

    // `meta` is a full box: four bytes of version and flags before its children.
    const iinf = child(bytes, meta, "iinf", true);
    const iloc = child(bytes, meta, "iloc", true);
    if (!iinf || !iloc) return EMPTY;

    const types = readItemTypes(bytes, iinf);
    const locations = readItemLocations(bytes, iloc);

    let exifTiff: Uint8Array<ArrayBuffer> | null = null;
    let exifBytes = 0;
    let xmp: string | null = null;
    let xmpBytes = 0;
    let imageItems = 0;
    const itemTypes: string[] = [];

    for (const [id, type] of types) {
      itemTypes.push(type);
      if (type === "hvc1" || type === "av01" || type === "grid" || type === "jpeg") {
        imageItems++;
      }
      const extents = locations.get(id);
      if (!extents) continue;

      if (type === "Exif" && !exifTiff) {
        const payload = gather(bytes, extents);
        if (payload) {
          exifBytes = payload.length;
          exifTiff = exifPayloadToTiff(payload);
        }
      } else if (type === "mime" && !xmp) {
        const payload = gather(bytes, extents);
        if (payload) {
          const text = asText(payload);
          if (text.includes(XMP_MARK)) {
            xmp = text;
            xmpBytes = payload.length;
          }
        }
      }
    }

    // An ICC profile lives in a `colr` property rather than an item.
    let iccBytes = 0;
    const iprp = child(bytes, meta, "iprp", true);
    const ipco = iprp ? child(bytes, iprp, "ipco") : null;
    if (ipco) {
      for (const prop of boxes(bytes, ipco.bodyStart, ipco.end)) {
        if (prop.type !== "colr") continue;
        const kind = fourcc(bytes, prop.bodyStart);
        if (kind === "prof" || kind === "rICC") iccBytes += prop.end - prop.bodyStart - 4;
      }
    }

    return {
      itemTypes,
      exifTiff,
      exifBytes,
      xmp,
      xmpBytes,
      iccBytes,
      totalBytes: exifBytes + xmpBytes + iccBytes,
      imageItems,
    };
  } catch {
    // A file we cannot parse must not be reported as a file with no metadata.
    return EMPTY;
  }
}

/** The largest APP1 payload a JPEG segment can declare, minus its own length field. */
const APP1_LIMIT = 0xffff - 2 - 6;

/**
 * Wrap a TIFF block in the smallest valid JPEG that can carry it, so the
 * existing `readExif` can parse it. The result is never shown to anyone and
 * never written to disk; it exists for exactly one function call.
 */
export function exifTiffAsJpeg(tiff: Uint8Array<ArrayBuffer>): Blob | null {
  if (tiff.length === 0 || tiff.length > APP1_LIMIT) return null;
  // SOI(2) + marker(2) + length(2) + "Exif\0\0"(6)
  const header = new Uint8Array(12);
  header[0] = 0xff;
  header[1] = 0xd8; // SOI
  header[2] = 0xff;
  header[3] = 0xe1; // APP1
  const segmentLength = 2 + 6 + tiff.length;
  header[4] = (segmentLength >> 8) & 0xff;
  header[5] = segmentLength & 0xff;
  header.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 6); // "Exif\0\0"
  const tail = new Uint8Array([0xff, 0xd9]); // EOI
  return new Blob([header, tiff, tail], { type: "image/jpeg" });
}
