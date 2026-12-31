/**
 * What a video file says about you.
 *
 * The point of this module is not completeness, it is evidence. The photo
 * side of this app settled on a rule worth repeating here: never tell someone
 * a file was cleaned unless something measured says it was. So the same reader
 * runs twice — once on what they dropped in, once on what came out — and the
 * "nothing left" claim is a second measurement rather than a promise about
 * what the writer intended.
 *
 * What a phone actually puts in `udta` surprises people. A creation time
 * accurate to the second is the mild end. `©xyz` holds an ISO 6709 string —
 * the latitude and longitude where the camera was standing, to about a metre
 * — and both iOS and Android write it by default. None of it is visible in
 * any player, which is exactly why it gets shared.
 *
 * Only `moov` is read, never `mdat`, so inspecting a 4 GB file costs the same
 * as inspecting a small one.
 */

import { Cursor, type Box, findBox, findBoxes, parseBoxes, path } from "./boxes";
import { MP4_EPOCH_OFFSET, type Mp4Tags } from "./tags";

export type VideoFileInfo = {
  /** Which flavour the `ftyp` claims. */
  flavour: "mp4" | "mov";
  majorBrand: string;
  brands: string[];
  tags: Mp4Tags;
  /** The raw ISO 6709 string from `©xyz`, when the camera wrote one. */
  location: string | null;
  creationTime: Date | null;
  /**
   * Four-character codes seen in `udta` that this reader does not model.
   *
   * Listed rather than ignored: an atom we cannot name is still an atom that
   * travels with the file, and saying "and 3 others" is honest where showing
   * nothing would imply the file was bare.
   */
  extra: string[];
  /** True when nothing identifying was found. */
  clean: boolean;
  /**
   * How many `trak` boxes the file actually holds.
   *
   * Counted from the box tree rather than from the demuxer, which only
   * surfaces `vide` and `soun` and so cannot see a subtitle track, a chapter
   * track, or the timed-metadata track an iPhone writes alongside the
   * picture. A remux carries one video and one audio track; anything past
   * that is dropped, and the only honest way to say so is to have counted.
   */
  trackCount: number;
};

const EMPTY: VideoFileInfo = {
  flavour: "mp4",
  majorBrand: "",
  brands: [],
  tags: {},
  location: null,
  creationTime: null,
  extra: [],
  clean: true,
  trackCount: 0,
};

/** `©nam` and friends, mapped back to the field they mean. */
const BY_ATOM: Record<string, keyof Mp4Tags> = {
  "\u00A9nam": "title",
  "\u00A9ART": "artist",
  "\u00A9alb": "album",
  "\u00A9cmt": "comment",
  "\u00A9day": "date",
  "\u00A9gen": "genre",
  "\u00A9too": "encoder",
  cprt: "copyright",
  // Seen from ffmpeg and some cameras; same meaning, different spelling.
  "\u00A9wrt": "artist",
  desc: "comment",
};

const utf8 = new TextDecoder("utf-8", { fatal: false });

function fourccAt(bytes: Uint8Array, at: number): string {
  return String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
}

/** Walk the top-level boxes by header alone, so `mdat` is never read. */
async function findMoov(blob: Blob): Promise<{ start: number; size: number } | null> {
  let at = 0;
  for (let guard = 0; guard < 1024 && at + 8 <= blob.size; guard++) {
    const head = new Uint8Array(await blob.slice(at, at + 16).arrayBuffer());
    if (head.length < 8) return null;
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
    let size = view.getUint32(0);
    const type = fourccAt(head, 4);
    let headerSize = 8;
    if (size === 1) {
      if (head.length < 16) return null;
      size = view.getUint32(8) * 0x1_0000_0000 + view.getUint32(12);
      headerSize = 16;
    } else if (size === 0) {
      size = blob.size - at;
    }
    if (size < headerSize) return null;
    if (type === "moov") return { start: at, size };
    at += size;
  }
  return null;
}

/** The `ftyp` brands, read from the head of the file. */
async function readBrands(blob: Blob): Promise<{ major: string; brands: string[] }> {
  const head = new Uint8Array(await blob.slice(0, 64).arrayBuffer());
  if (head.length < 16 || fourccAt(head, 4) !== "ftyp") return { major: "", brands: [] };
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const size = Math.min(view.getUint32(0), head.length);
  const major = fourccAt(head, 8);
  const brands: string[] = [];
  for (let at = 16; at + 4 <= size; at += 4) brands.push(fourccAt(head, at));
  return { major, brands };
}

/** A QuickTime text atom: 16-bit length, 16-bit language, then the bytes. */
function qtValue(bytes: Uint8Array, box: Box, base: number): string | null {
  const from = box.dataStart - base;
  const to = box.dataEnd - base;
  if (to - from < 4) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const len = view.getUint16(from);
  const start = from + 4;
  const end = Math.min(to, start + len);
  if (end <= start) return null;
  return utf8.decode(bytes.subarray(start, end)).replace(/\0+$/, "") || null;
}

/** An iTunes value: a `data` box whose first word says the type. */
function ilstValue(bytes: Uint8Array, box: Box, base: number): string | null {
  const children = parseBoxes(new Cursor(bytes, 0, base), box.dataStart, box.dataEnd);
  const data = findBox(children, "data");
  if (!data) return null;
  const from = data.dataStart - base + 8; // 4 type + 4 locale
  const to = data.dataEnd - base;
  if (to <= from) return null;
  return utf8.decode(bytes.subarray(from, to)).replace(/\0+$/, "") || null;
}

export async function inspectFile(blob: Blob): Promise<VideoFileInfo> {
  const { major, brands } = await readBrands(blob);
  const flavour: "mp4" | "mov" =
    major.trim().toLowerCase() === "qt" || brands.some((b) => b.trim().toLowerCase() === "qt")
      ? "mov"
      : "mp4";

  const found = await findMoov(blob);
  if (!found) return { ...EMPTY, flavour, majorBrand: major, brands };

  const bytes = new Uint8Array(
    await blob.slice(found.start, found.start + found.size).arrayBuffer(),
  );
  const base = found.start;
  let boxes: Box[];
  try {
    const cursor = new Cursor(bytes, 0, base);
    boxes = parseBoxes(cursor, base, base + bytes.length);
  } catch {
    return { ...EMPTY, flavour, majorBrand: major, brands };
  }

  const moov = findBox(boxes, "moov");
  const tags: Mp4Tags = {};
  let location: string | null = null;
  let creationTime: Date | null = null;
  const extra: string[] = [];

  // Creation time from `mvhd`. Version 1 widens both fields to 64 bits.
  const mvhd = findBox(moov?.children, "mvhd");
  if (mvhd) {
    const at = mvhd.dataStart - base;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (at + 12 <= bytes.length) {
      const version = bytes[at];
      const secs =
        version === 1
          ? view.getUint32(at + 4) * 0x1_0000_0000 + view.getUint32(at + 8)
          : view.getUint32(at + 4);
      if (secs > 0) creationTime = new Date((secs - MP4_EPOCH_OFFSET) * 1000);
    }
  }

  const take = (atom: string, value: string | null): void => {
    if (!value) return;
    if (atom === "\u00A9xyz") {
      location = value;
      return;
    }
    const key = BY_ATOM[atom];
    if (key) {
      if (!tags[key]) tags[key] = value;
    } else if (!extra.includes(atom)) {
      extra.push(atom);
    }
  };

  const udta = findBox(moov?.children, "udta");
  if (udta) {
    for (const child of udta.children ?? []) {
      if (child.type === "meta") continue; // handled below
      take(child.type, qtValue(bytes, child, base));
    }
    // `meta` is a FullBox in MP4 and a plain box in QuickTime; `parseBoxes`
    // already worked out which, so `ilst` is simply a child either way.
    const ilst = path(udta, "meta/ilst") ?? findBox(findBox(udta.children, "meta")?.children, "ilst");
    if (ilst) {
      for (const item of parseBoxes(new Cursor(bytes, 0, base), ilst.dataStart, ilst.dataEnd)) {
        take(item.type, ilstValue(bytes, item, base));
      }
    }
  }

  const clean =
    Object.keys(tags).length === 0 && !location && !creationTime && extra.length === 0;
  const trackCount = findBoxes(moov?.children, "trak").length;

  return {
    flavour,
    majorBrand: major,
    brands,
    tags,
    location,
    creationTime,
    extra,
    clean,
    trackCount,
  };
}
