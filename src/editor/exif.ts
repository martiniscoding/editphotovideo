/**
 * EXIF: read it, show it, and above all get rid of it.
 *
 * Every phone writes a small database into each photo: the camera body, the
 * exact second the shutter fired, and — the part that actually hurts people —
 * the GPS coordinates of where they were standing. Posting a picture of your
 * front door with that intact is a safety problem, not a tidiness problem.
 *
 * So this module has two halves, and they are not equally important:
 *
 *   readExif()  is a best-effort viewer. If a weird maker note defeats it, the
 *               worst case is a missing row in a table.
 *   stripExif() is the part that must be right. It re-muxes the container:
 *               it walks the JPEG segment list (or the PNG chunk list), copies
 *               the pixel-bearing parts byte for byte, and drops the metadata
 *               ones. Nothing is decoded, nothing is re-encoded, so the image
 *               that comes out is bit-identical in its compressed data to the
 *               one that went in. Quality loss from "removing EXIF" is a bug.
 *
 * Everything is hand-rolled over DataView — no parser dependency — because a
 * privacy feature should not ship a supply chain we cannot read.
 */

/* ---------------------------------------------------------------------------
   Public shape
--------------------------------------------------------------------------- */

export type ExifValue = string | number | number[];

export type ExifTag = {
  tag: number;
  name: string;
  value: ExifValue;
  group: "image" | "exif" | "gps" | "interop";
  /** A short rendering of the underlying bytes, for binary/undefined values. */
  raw?: string;
};

export type ExifData = {
  tags: ExifTag[];
  camera?: { make?: string; model?: string; lens?: string };
  shot?: {
    dateTaken?: string;
    iso?: number;
    fNumber?: number;
    exposureTime?: string;
    focalLength?: number;
    flash?: string;
  };
  gps?: { lat: number; lon: number; altitude?: number } | null;
  orientation?: number;
  hasThumbnail: boolean;
};

/** What a strip actually did, for an honest confirmation message. */
export type StripReport = {
  /** Bytes of metadata removed. */
  strippedBytes: number;
  /**
   * Set when the file was rotated by its EXIF Orientation tag and that tag is
   * now gone. Orientation cannot survive "remove all EXIF" — the tag IS EXIF —
   * so the CALLER must bake the rotation into the pixels (re-draw the image
   * through a canvas with the matching transform) before or instead of
   * stripping. We refuse to rotate silently here: this function promises not to
   * touch pixels, and quietly breaking that promise would be worse than the
   * missing tag. null means orientation was 1 (upright) or absent.
   */
  orientationDropped: number | null;
  keptIcc: boolean;
  /** False for containers we do not re-mux (WebP, AVIF, HEIC, GIF, TIFF). */
  supported: boolean;
};

/* ---------------------------------------------------------------------------
   Tag names

   Only the tags a person might actually want to see. Anything else falls back
   to its hex id, which is still more useful than hiding it — the point of the
   viewer is "here is everything that is in your file".
--------------------------------------------------------------------------- */

const IMAGE_TAGS: Record<number, string> = {
  0x00fe: "NewSubfileType",
  0x0100: "ImageWidth",
  0x0101: "ImageHeight",
  0x0102: "BitsPerSample",
  0x0103: "Compression",
  0x0106: "PhotometricInterpretation",
  0x010e: "ImageDescription",
  0x010f: "Make",
  0x0110: "Model",
  0x0111: "StripOffsets",
  0x0112: "Orientation",
  0x0115: "SamplesPerPixel",
  0x0116: "RowsPerStrip",
  0x0117: "StripByteCounts",
  0x011a: "XResolution",
  0x011b: "YResolution",
  0x011c: "PlanarConfiguration",
  0x0128: "ResolutionUnit",
  0x012d: "TransferFunction",
  0x0131: "Software",
  0x0132: "ModifyDate",
  0x013b: "Artist",
  0x013e: "WhitePoint",
  0x013f: "PrimaryChromaticities",
  0x0201: "ThumbnailOffset",
  0x0202: "ThumbnailLength",
  0x0211: "YCbCrCoefficients",
  0x0212: "YCbCrSubSampling",
  0x0213: "YCbCrPositioning",
  0x0214: "ReferenceBlackWhite",
  0x02bc: "XMP",
  0x4746: "Rating",
  0x4749: "RatingPercent",
  0x83bb: "IPTC-NAA",
  0x8298: "Copyright",
  0x8769: "ExifIFDPointer",
  0x8773: "ICCProfile",
  0x8825: "GPSInfoIFDPointer",
  0x9c9b: "XPTitle",
  0x9c9c: "XPComment",
  0x9c9d: "XPAuthor",
  0x9c9e: "XPKeywords",
  0x9c9f: "XPSubject",
  0xc4a5: "PrintIM",
};

const EXIF_TAGS: Record<number, string> = {
  0x829a: "ExposureTime",
  0x829d: "FNumber",
  0x8822: "ExposureProgram",
  0x8824: "SpectralSensitivity",
  0x8827: "ISO",
  0x8828: "OECF",
  0x8830: "SensitivityType",
  0x8831: "StandardOutputSensitivity",
  0x8832: "RecommendedExposureIndex",
  0x8833: "ISOSpeed",
  0x9000: "ExifVersion",
  0x9003: "DateTimeOriginal",
  0x9004: "CreateDate",
  0x9010: "OffsetTime",
  0x9011: "OffsetTimeOriginal",
  0x9012: "OffsetTimeDigitized",
  0x9101: "ComponentsConfiguration",
  0x9102: "CompressedBitsPerPixel",
  0x9201: "ShutterSpeedValue",
  0x9202: "ApertureValue",
  0x9203: "BrightnessValue",
  0x9204: "ExposureCompensation",
  0x9205: "MaxApertureValue",
  0x9206: "SubjectDistance",
  0x9207: "MeteringMode",
  0x9208: "LightSource",
  0x9209: "Flash",
  0x920a: "FocalLength",
  0x9214: "SubjectArea",
  0x927c: "MakerNote",
  0x9286: "UserComment",
  0x9290: "SubSecTime",
  0x9291: "SubSecTimeOriginal",
  0x9292: "SubSecTimeDigitized",
  0xa000: "FlashpixVersion",
  0xa001: "ColorSpace",
  0xa002: "ImageWidth",
  0xa003: "ImageHeight",
  0xa004: "RelatedSoundFile",
  0xa005: "InteropIFDPointer",
  0xa20b: "FlashEnergy",
  0xa20e: "FocalPlaneXResolution",
  0xa20f: "FocalPlaneYResolution",
  0xa210: "FocalPlaneResolutionUnit",
  0xa214: "SubjectLocation",
  0xa215: "ExposureIndex",
  0xa217: "SensingMethod",
  0xa300: "FileSource",
  0xa301: "SceneType",
  0xa302: "CFAPattern",
  0xa401: "CustomRendered",
  0xa402: "ExposureMode",
  0xa403: "WhiteBalance",
  0xa404: "DigitalZoomRatio",
  0xa405: "FocalLengthIn35mmFormat",
  0xa406: "SceneCaptureType",
  0xa407: "GainControl",
  0xa408: "Contrast",
  0xa409: "Saturation",
  0xa40a: "Sharpness",
  0xa40b: "DeviceSettingDescription",
  0xa40c: "SubjectDistanceRange",
  0xa420: "ImageUniqueID",
  0xa430: "CameraOwnerName",
  0xa431: "BodySerialNumber",
  0xa432: "LensSpecification",
  0xa433: "LensMake",
  0xa434: "LensModel",
  0xa435: "LensSerialNumber",
  0xa460: "CompositeImage",
};

const GPS_TAGS: Record<number, string> = {
  0x0000: "GPSVersionID",
  0x0001: "GPSLatitudeRef",
  0x0002: "GPSLatitude",
  0x0003: "GPSLongitudeRef",
  0x0004: "GPSLongitude",
  0x0005: "GPSAltitudeRef",
  0x0006: "GPSAltitude",
  0x0007: "GPSTimeStamp",
  0x0008: "GPSSatellites",
  0x0009: "GPSStatus",
  0x000a: "GPSMeasureMode",
  0x000b: "GPSDOP",
  0x000c: "GPSSpeedRef",
  0x000d: "GPSSpeed",
  0x000e: "GPSTrackRef",
  0x000f: "GPSTrack",
  0x0010: "GPSImgDirectionRef",
  0x0011: "GPSImgDirection",
  0x0012: "GPSMapDatum",
  0x0013: "GPSDestLatitudeRef",
  0x0014: "GPSDestLatitude",
  0x0015: "GPSDestLongitudeRef",
  0x0016: "GPSDestLongitude",
  0x0017: "GPSDestBearingRef",
  0x0018: "GPSDestBearing",
  0x0019: "GPSDestDistanceRef",
  0x001a: "GPSDestDistance",
  0x001b: "GPSProcessingMethod",
  0x001c: "GPSAreaInformation",
  0x001d: "GPSDateStamp",
  0x001e: "GPSDifferential",
  0x001f: "GPSHPositioningError",
};

const INTEROP_TAGS: Record<number, string> = {
  0x0001: "InteropIndex",
  0x0002: "InteropVersion",
  0x1000: "RelatedImageFileFormat",
  0x1001: "RelatedImageWidth",
  0x1002: "RelatedImageHeight",
};

type Group = ExifTag["group"];

function hex4(n: number): string {
  return "0x" + n.toString(16).padStart(4, "0").toUpperCase();
}

function tagName(tag: number, group: Group): string {
  const table =
    group === "gps" ? GPS_TAGS : group === "exif" ? EXIF_TAGS : group === "interop" ? INTEROP_TAGS : IMAGE_TAGS;
  return table[tag] ?? `Unknown (${hex4(tag)})`;
}

/* ---------------------------------------------------------------------------
   Byte helpers
--------------------------------------------------------------------------- */

async function bytesOf(file: Blob): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer());
}

function ascii(bytes: Uint8Array, start: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) out += String.fromCharCode(bytes[start + i]);
  return out;
}

function hexPreview(bytes: Uint8Array, start: number, length: number): string {
  const n = Math.min(length, 16);
  const parts: string[] = [];
  for (let i = 0; i < n; i++) parts.push(bytes[start + i].toString(16).padStart(2, "0"));
  return parts.join(" ") + (length > n ? ` … (${length} bytes)` : "");
}

/** Decode a NUL-terminated ASCII run, which is how TIFF stores every string. */
function tiffString(bytes: Uint8Array, start: number, count: number): string {
  let end = start + count;
  for (let i = start; i < start + count; i++) {
    if (bytes[i] === 0) {
      end = i;
      break;
    }
  }
  let out = "";
  for (let i = start; i < end; i++) {
    const c = bytes[i];
    // Keep it printable: stray control bytes turn a table row into mojibake.
    out += c >= 0x20 || c === 0x09 ? String.fromCharCode(c) : " ";
  }
  return out.trim();
}

/** UTF-16 strings, as Windows writes into XPTitle/XPComment and friends. */
function utf16String(bytes: Uint8Array, start: number, count: number, little: boolean): string {
  let out = "";
  for (let i = 0; i + 1 < count; i += 2) {
    const a = bytes[start + i];
    const b = bytes[start + i + 1];
    const code = little ? a | (b << 8) : (a << 8) | b;
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out.trim();
}

/* ---------------------------------------------------------------------------
   TIFF / IFD parsing

   An APP1 Exif payload is a complete little TIFF file. Every offset inside it
   is measured from the start of that TIFF header, NOT from the start of the
   JPEG — mixing the two up is the classic way to read garbage.
--------------------------------------------------------------------------- */

type Tiff = {
  bytes: Uint8Array;
  dv: DataView;
  /** Offset within `bytes` where the TIFF header ("II"/"MM") begins. */
  base: number;
  little: boolean;
  /** Last valid byte index + 1 of the TIFF block. */
  limit: number;
};

const TYPE_SIZE: Record<number, number> = {
  1: 1, // BYTE
  2: 1, // ASCII
  3: 2, // SHORT
  4: 4, // LONG
  5: 8, // RATIONAL
  6: 1, // SBYTE
  7: 1, // UNDEFINED
  8: 2, // SSHORT
  9: 4, // SLONG
  10: 8, // SRATIONAL
  11: 4, // FLOAT
  12: 8, // DOUBLE
};

function openTiff(bytes: Uint8Array, base: number, limit: number): Tiff | null {
  if (base + 8 > limit) return null;
  const mark = ascii(bytes, base, 2);
  if (mark !== "II" && mark !== "MM") return null;
  const little = mark === "II";
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint16(base + 2, little) !== 42) return null;
  return { bytes, dv, base, little, limit };
}

type Entry = { tag: number; type: number; count: number; valuePos: number; byteCount: number };

/** Read one IFD; returns its entries and the offset of the next IFD (0 = none). */
function readIfd(t: Tiff, ifdOffset: number): { entries: Entry[]; next: number } | null {
  const at = t.base + ifdOffset;
  if (at < t.base || at + 2 > t.limit) return null;
  const count = t.dv.getUint16(at, t.little);
  // A sane IFD is small; a huge count means we are not looking at an IFD.
  if (count > 4096 || at + 2 + count * 12 + 4 > t.limit) return null;

  const entries: Entry[] = [];
  for (let i = 0; i < count; i++) {
    const e = at + 2 + i * 12;
    const tag = t.dv.getUint16(e, t.little);
    const type = t.dv.getUint16(e + 2, t.little);
    const n = t.dv.getUint32(e + 4, t.little);
    const size = TYPE_SIZE[type];
    if (!size) continue; // unknown type: skip rather than mis-seek
    const byteCount = size * n;
    // THE distinction that trips every hand-written parser: up to four bytes
    // live inside the entry itself; five or more live at an offset from the
    // TIFF header. The entry never tells you which — the size does.
    const valuePos = byteCount <= 4 ? e + 8 : t.base + t.dv.getUint32(e + 8, t.little);
    if (valuePos < 0 || valuePos + byteCount > t.limit) continue;
    entries.push({ tag, type, count: n, valuePos, byteCount });
  }
  const next = t.dv.getUint32(at + 2 + count * 12, t.little);
  return { entries, next };
}

function readNumbers(t: Tiff, e: Entry): number[] {
  const out: number[] = [];
  const { dv, little } = t;
  const p = e.valuePos;
  for (let i = 0; i < e.count; i++) {
    switch (e.type) {
      case 1:
      case 7:
        out.push(dv.getUint8(p + i));
        break;
      case 6:
        out.push(dv.getInt8(p + i));
        break;
      case 3:
        out.push(dv.getUint16(p + i * 2, little));
        break;
      case 8:
        out.push(dv.getInt16(p + i * 2, little));
        break;
      case 4:
        out.push(dv.getUint32(p + i * 4, little));
        break;
      case 9:
        out.push(dv.getInt32(p + i * 4, little));
        break;
      case 11:
        out.push(dv.getFloat32(p + i * 4, little));
        break;
      case 12:
        out.push(dv.getFloat64(p + i * 8, little));
        break;
      case 5: {
        const num = dv.getUint32(p + i * 8, little);
        const den = dv.getUint32(p + i * 8 + 4, little);
        out.push(den === 0 ? 0 : num / den);
        break;
      }
      case 10: {
        const num = dv.getInt32(p + i * 8, little);
        const den = dv.getInt32(p + i * 8 + 4, little);
        out.push(den === 0 ? 0 : num / den);
        break;
      }
      default:
        break;
    }
  }
  return out;
}

/** UserComment and GPSProcessingMethod prefix their text with a charset id. */
function decodeCharsetBlob(t: Tiff, e: Entry): string {
  if (e.count <= 8) return "";
  const id = ascii(t.bytes, e.valuePos, 8).replace(/\0/g, "").trim().toUpperCase();
  const start = e.valuePos + 8;
  const len = e.count - 8;
  if (id === "UNICODE") return utf16String(t.bytes, start, len, t.little);
  return tiffString(t.bytes, start, len);
}

function entryToTag(t: Tiff, e: Entry, group: Group): ExifTag {
  const name = tagName(e.tag, group);

  if (e.type === 2) {
    return { tag: e.tag, name, value: tiffString(t.bytes, e.valuePos, e.count), group };
  }

  // Windows XP* tags are UTF-16 stored as BYTE, not ASCII.
  if (group === "image" && e.tag >= 0x9c9b && e.tag <= 0x9c9f) {
    return { tag: e.tag, name, value: utf16String(t.bytes, e.valuePos, e.count, true), group };
  }

  if (e.type === 7 || e.type === 1) {
    if (e.tag === 0x9286 && group === "exif") {
      return {
        tag: e.tag,
        name,
        value: decodeCharsetBlob(t, e),
        group,
        raw: hexPreview(t.bytes, e.valuePos, e.byteCount),
      };
    }
    if (e.tag === 0x001b && group === "gps") {
      return { tag: e.tag, name, value: decodeCharsetBlob(t, e), group };
    }
    // Version tags are four ASCII digits dressed up as UNDEFINED ("0231").
    if ((e.tag === 0x9000 || e.tag === 0xa000) && e.count === 4) {
      const s = ascii(t.bytes, e.valuePos, 4);
      return { tag: e.tag, name, value: s, group };
    }
    if (group === "interop" && e.tag === 0x0002 && e.count === 4) {
      return { tag: e.tag, name, value: readNumbers(t, e).join("."), group };
    }
    // Maker notes are megabytes of undocumented vendor binary. Do not expand
    // them into the UI; just say how big the blob is. They still get stripped.
    if (e.byteCount > 64) {
      return {
        tag: e.tag,
        name,
        value: `[${e.byteCount} bytes]`,
        group,
        raw: hexPreview(t.bytes, e.valuePos, e.byteCount),
      };
    }
    const nums = readNumbers(t, e);
    return {
      tag: e.tag,
      name,
      value: nums.length === 1 ? nums[0] : nums,
      group,
      raw: hexPreview(t.bytes, e.valuePos, e.byteCount),
    };
  }

  const nums = readNumbers(t, e);
  return { tag: e.tag, name, value: nums.length === 1 ? nums[0] : nums, group };
}

const SUB_IFD: { tag: number; group: Group }[] = [
  { tag: 0x8769, group: "exif" },
  { tag: 0x8825, group: "gps" },
  { tag: 0xa005, group: "interop" },
];

type Parsed = { tags: ExifTag[]; hasThumbnail: boolean };

function parseTiff(t: Tiff): Parsed {
  const tags: ExifTag[] = [];
  const seen = new Set<number>();
  let hasThumbnail = false;

  const walk = (offset: number, group: Group): void => {
    if (offset === 0 || seen.has(offset * 8 + (group === "image" ? 0 : 1))) return;
    seen.add(offset * 8 + (group === "image" ? 0 : 1));
    const ifd = readIfd(t, offset);
    if (!ifd) return;

    for (const e of ifd.entries) {
      const sub = group === "image" ? SUB_IFD.find((s) => s.tag === e.tag) : undefined;
      if (sub) {
        // Pointer tags are plumbing; record them anyway so the viewer is honest
        // about what is in the file, then follow them.
        tags.push(entryToTag(t, e, group));
        const nums = readNumbers(t, e);
        if (nums.length > 0) walk(nums[0], sub.group);
        continue;
      }
      tags.push(entryToTag(t, e, group));
    }

    // IFD1 holds the embedded thumbnail. Only IFD0 has one.
    if (group === "image" && ifd.next !== 0 && !seen.has(ifd.next * 8)) {
      const ifd1 = readIfd(t, ifd.next);
      if (ifd1) {
        for (const e of ifd1.entries) {
          if (e.tag === 0x0202 || e.tag === 0x0201) hasThumbnail = true;
        }
        if (ifd1.entries.length > 0) hasThumbnail = true;
      }
    }
  };

  walk(t.dv.getUint32(t.base + 4, t.little), "image");
  return { tags, hasThumbnail };
}

/* ---------------------------------------------------------------------------
   Derived, human-facing values
--------------------------------------------------------------------------- */

function find(tags: ExifTag[], group: Group, name: string): ExifValue | undefined {
  for (const t of tags) if (t.group === group && t.name === name) return t.value;
  return undefined;
}

function asNumber(v: ExifValue | undefined): number | undefined {
  if (typeof v === "number") return v;
  if (Array.isArray(v) && v.length > 0 && typeof v[0] === "number") return v[0];
  if (typeof v === "string") {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function asString(v: ExifValue | undefined): string | undefined {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

/**
 * EXIF writes coordinates as degrees / minutes / seconds plus a separate
 * N|S / E|W reference character. The sign lives ONLY in that reference, so a
 * parser that forgets it happily reports the southern hemisphere as northern.
 */
function toDecimal(dms: ExifValue | undefined, ref: ExifValue | undefined): number | null {
  if (!Array.isArray(dms) || dms.length < 2) return null;
  const deg = dms[0];
  const min = dms[1];
  const sec = dms.length > 2 ? dms[2] : 0;
  if (!Number.isFinite(deg) || !Number.isFinite(min) || !Number.isFinite(sec)) return null;

  // Take the magnitude first: some writers already sign the degrees field, and
  // applying the reference on top of that would flip it back.
  const magnitude = Math.abs(deg) + Math.abs(min) / 60 + Math.abs(sec) / 3600;
  const r = typeof ref === "string" ? ref.trim().charAt(0).toUpperCase() : "";
  const negative = r === "S" || r === "W";
  return negative ? -magnitude : magnitude;
}

function flashText(v: number): string {
  const fired = (v & 0x01) !== 0;
  const parts: string[] = [fired ? "Fired" : "Did not fire"];
  const mode = (v >> 3) & 0x03;
  if (mode === 1) parts.push("forced on");
  else if (mode === 2) parts.push("forced off");
  else if (mode === 3) parts.push("auto");
  if ((v & 0x20) !== 0) parts.push("no flash function");
  if ((v & 0x40) !== 0) parts.push("red-eye reduction");
  return parts.join(", ");
}

/** "1/250" reads like a camera; "0.004" does not. */
function exposureText(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return String(v);
  if (v >= 1) return `${Number(v.toFixed(2))}s`;
  return `1/${Math.round(1 / v)}`;
}

function derive(tags: ExifTag[], hasThumbnail: boolean): ExifData {
  const make = asString(find(tags, "image", "Make"));
  const model = asString(find(tags, "image", "Model"));
  const lens = asString(find(tags, "exif", "LensModel"));

  const rawDate = asString(find(tags, "exif", "DateTimeOriginal")) ?? asString(find(tags, "image", "ModifyDate"));
  // EXIF dates look like "2024:05:17 09:30:00" — only the date half uses colons.
  const dateTaken = rawDate ? rawDate.replace(/^(\d{4}):(\d{2}):(\d{2})/, "$1-$2-$3") : undefined;

  const iso = asNumber(find(tags, "exif", "ISO")) ?? asNumber(find(tags, "exif", "ISOSpeed"));
  const fNumber = asNumber(find(tags, "exif", "FNumber"));
  const expRaw = asNumber(find(tags, "exif", "ExposureTime"));
  const focalLength = asNumber(find(tags, "exif", "FocalLength"));
  const flashRaw = asNumber(find(tags, "exif", "Flash"));

  const lat = toDecimal(find(tags, "gps", "GPSLatitude"), find(tags, "gps", "GPSLatitudeRef"));
  const lon = toDecimal(find(tags, "gps", "GPSLongitude"), find(tags, "gps", "GPSLongitudeRef"));
  let gps: ExifData["gps"] = null;
  if (lat !== null && lon !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
    const altRaw = asNumber(find(tags, "gps", "GPSAltitude"));
    // GPSAltitudeRef is 0 for above sea level, 1 for below.
    const belowSea = asNumber(find(tags, "gps", "GPSAltitudeRef")) === 1;
    gps = {
      lat,
      lon,
      altitude: altRaw === undefined ? undefined : belowSea ? -Math.abs(altRaw) : altRaw,
    };
  }

  const camera = make || model || lens ? { make, model, lens } : undefined;
  const shotFilled =
    dateTaken !== undefined ||
    iso !== undefined ||
    fNumber !== undefined ||
    expRaw !== undefined ||
    focalLength !== undefined ||
    flashRaw !== undefined;

  return {
    tags,
    camera,
    shot: shotFilled
      ? {
          dateTaken,
          iso,
          fNumber,
          exposureTime: expRaw === undefined ? undefined : exposureText(expRaw),
          focalLength,
          flash: flashRaw === undefined ? undefined : flashText(flashRaw),
        }
      : undefined,
    gps,
    orientation: asNumber(find(tags, "image", "Orientation")),
    hasThumbnail,
  };
}

/* ---------------------------------------------------------------------------
   Container walking: JPEG segments
--------------------------------------------------------------------------- */

type Segment = {
  marker: number;
  /** Index of the leading 0xFF. */
  start: number;
  /** Exclusive end of the whole segment. */
  end: number;
  /** Payload bounds (after the 2-byte length), empty for markers without one. */
  dataStart: number;
  dataEnd: number;
};

const SOI = 0xd8;
const SOS = 0xda;
const EOI = 0xd9;
const COM = 0xfe;

function isJpeg(b: Uint8Array): boolean {
  return b.length > 3 && b[0] === 0xff && b[1] === SOI && b[2] === 0xff;
}

function isPng(b: Uint8Array): boolean {
  return (
    b.length > 8 &&
    b[0] === 0x89 &&
    b[1] === 0x50 &&
    b[2] === 0x4e &&
    b[3] === 0x47 &&
    b[4] === 0x0d &&
    b[5] === 0x0a &&
    b[6] === 0x1a &&
    b[7] === 0x0a
  );
}

/**
 * Walk the marker segments up to (and not into) the entropy-coded scan.
 * Returns the segments and the index where the scan begins — everything from
 * there to EOF is compressed pixel data we copy without looking at it.
 */
function jpegSegments(b: Uint8Array): { segments: Segment[]; scanStart: number } {
  const segments: Segment[] = [];
  let i = 2;
  while (i + 1 < b.length) {
    if (b[i] !== 0xff) {
      i++; // tolerate padding junk between segments
      continue;
    }
    let m = b[i + 1];
    while (m === 0xff && i + 2 < b.length) {
      i++;
      m = b[i + 1];
    }
    if (m === SOI || m === EOI || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
      segments.push({ marker: m, start: i, end: i + 2, dataStart: i + 2, dataEnd: i + 2 });
      i += 2;
      continue;
    }
    if (i + 3 >= b.length) break;
    const len = (b[i + 2] << 8) | b[i + 3];
    const end = Math.min(i + 2 + len, b.length);
    segments.push({ marker: m, start: i, end, dataStart: i + 4, dataEnd: end });
    if (m === SOS) return { segments, scanStart: end };
    i = end;
  }
  return { segments, scanStart: b.length };
}

function segmentId(b: Uint8Array, s: Segment, n: number): string {
  return ascii(b, s.dataStart, Math.min(n, s.dataEnd - s.dataStart));
}

const EXIF_ID = "Exif\0\0";
const XMP_ID = "http://ns.adobe.com/xap/1.0/\0";
const XMP_EXT_ID = "http://ns.adobe.com/xmp/extension/\0";
const ICC_ID = "ICC_PROFILE\0";

function isExifSegment(b: Uint8Array, s: Segment): boolean {
  return s.marker === 0xe1 && segmentId(b, s, 6) === EXIF_ID;
}

function isXmpSegment(b: Uint8Array, s: Segment): boolean {
  if (s.marker !== 0xe1) return false;
  const id = segmentId(b, s, XMP_EXT_ID.length);
  return id.indexOf(XMP_ID) === 0 || id.indexOf(XMP_EXT_ID) === 0;
}

function isIccSegment(b: Uint8Array, s: Segment): boolean {
  return s.marker === 0xe2 && segmentId(b, s, ICC_ID.length) === ICC_ID;
}

/* ---------------------------------------------------------------------------
   Container walking: PNG chunks
--------------------------------------------------------------------------- */

type Chunk = { type: string; start: number; end: number; dataStart: number; dataEnd: number };

function pngChunks(b: Uint8Array): Chunk[] {
  const out: Chunk[] = [];
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let i = 8;
  while (i + 8 <= b.length) {
    const len = dv.getUint32(i);
    const type = ascii(b, i + 4, 4);
    const end = i + 12 + len;
    if (len < 0 || end > b.length) break;
    out.push({ type, start: i, end, dataStart: i + 8, dataEnd: i + 8 + len });
    if (type === "IEND") break;
    i = end;
  }
  return out;
}

/** tEXt/zTXt/iTXt all begin with a NUL-terminated keyword. */
function pngKeyword(b: Uint8Array, c: Chunk): string {
  let end = c.dataEnd;
  for (let i = c.dataStart; i < c.dataEnd && i < c.dataStart + 80; i++) {
    if (b[i] === 0) {
      end = i;
      break;
    }
  }
  return ascii(b, c.dataStart, end - c.dataStart);
}

const PNG_TEXT = ["tEXt", "zTXt", "iTXt"];
/** Chunks that carry metadata, never pixels. `iCCP` is handled separately. */
const PNG_META = ["eXIf", "tEXt", "zTXt", "iTXt", "tIME", "dSIG"];

/* ---------------------------------------------------------------------------
   readExif
--------------------------------------------------------------------------- */

/** Returns null when the file carries no EXIF at all. */
export async function readExif(file: Blob): Promise<ExifData | null> {
  const b = await bytesOf(file);

  if (isJpeg(b)) {
    const { segments } = jpegSegments(b);
    for (const s of segments) {
      if (!isExifSegment(b, s)) continue;
      const t = openTiff(b, s.dataStart + 6, s.dataEnd);
      if (!t) continue;
      const parsed = parseTiff(t);
      if (parsed.tags.length === 0) continue;
      return derive(parsed.tags, parsed.hasThumbnail);
    }
    return null;
  }

  if (isPng(b)) {
    const chunks = pngChunks(b);
    let tags: ExifTag[] = [];
    let hasThumbnail = false;

    for (const c of chunks) {
      if (c.type === "eXIf") {
        // PNG stores the TIFF block raw, with no "Exif\0\0" lead-in.
        const t = openTiff(b, c.dataStart, c.dataEnd);
        if (!t) continue;
        const parsed = parseTiff(t);
        tags = tags.concat(parsed.tags);
        hasThumbnail = hasThumbnail || parsed.hasThumbnail;
      } else if (PNG_TEXT.indexOf(c.type) >= 0) {
        // Text chunks are not TIFF tags, but they are metadata a person wants
        // to see before stripping — surface them with a synthetic tag id of 0.
        const key = pngKeyword(b, c);
        tags.push({
          tag: 0,
          name: key || c.type,
          value: `[${c.dataEnd - c.dataStart} bytes]`,
          group: "image",
          raw: `PNG ${c.type} chunk`,
        });
      }
    }
    return tags.length > 0 ? derive(tags, hasThumbnail) : null;
  }

  return null;
}

/* ---------------------------------------------------------------------------
   describeMetadata
--------------------------------------------------------------------------- */

/** Which metadata-bearing segments a file actually has, for an honest "what will be removed" list. */
export async function describeMetadata(file: Blob): Promise<{
  exif: boolean;
  gps: boolean;
  iccProfile: boolean;
  xmp: boolean;
  comment: boolean;
  thumbnail: boolean;
  bytes: number;
}> {
  const b = await bytesOf(file);
  const out = { exif: false, gps: false, iccProfile: false, xmp: false, comment: false, thumbnail: false, bytes: 0 };

  if (isJpeg(b)) {
    const { segments } = jpegSegments(b);
    for (const s of segments) {
      const size = s.end - s.start;
      if (isExifSegment(b, s)) {
        out.exif = true;
        out.bytes += size;
        const t = openTiff(b, s.dataStart + 6, s.dataEnd);
        if (t) {
          const parsed = parseTiff(t);
          const d = derive(parsed.tags, parsed.hasThumbnail);
          if (d.gps) out.gps = true;
          if (parsed.hasThumbnail) out.thumbnail = true;
        }
      } else if (isXmpSegment(b, s)) {
        out.xmp = true;
        out.bytes += size;
      } else if (isIccSegment(b, s)) {
        out.iccProfile = true;
        out.bytes += size;
      } else if (s.marker === COM) {
        out.comment = true;
        out.bytes += size;
      } else if (s.marker === 0xed) {
        // APP13 = Photoshop IRB, which is where IPTC captions and credits live.
        out.comment = true;
        out.bytes += size;
      } else if (s.marker === 0xe0 && segmentId(b, s, 5) === "JFXX\0") {
        out.thumbnail = true;
        out.bytes += size;
      } else if (s.marker >= 0xe2 && s.marker <= 0xef && s.marker !== 0xee) {
        out.bytes += size;
      }
    }
    return out;
  }

  if (isPng(b)) {
    for (const c of pngChunks(b)) {
      const size = c.end - c.start;
      if (c.type === "eXIf") {
        out.exif = true;
        out.bytes += size;
        const t = openTiff(b, c.dataStart, c.dataEnd);
        if (t) {
          const parsed = parseTiff(t);
          if (derive(parsed.tags, parsed.hasThumbnail).gps) out.gps = true;
          if (parsed.hasThumbnail) out.thumbnail = true;
        }
      } else if (c.type === "iCCP") {
        out.iccProfile = true;
        out.bytes += size;
      } else if (PNG_TEXT.indexOf(c.type) >= 0) {
        out.bytes += size;
        if (pngKeyword(b, c) === "XML:com.adobe.xmp") out.xmp = true;
        else out.comment = true;
      } else if (c.type === "tIME" || c.type === "dSIG") {
        out.bytes += size;
      }
    }
    return out;
  }

  return out;
}

/* ---------------------------------------------------------------------------
   stripExif

   Rebuild, never re-encode. We copy the structural segments (quantisation and
   Huffman tables, frame header, the scan) verbatim and simply omit the ones
   that carry metadata, so the decoded pixels are identical to the original's.
--------------------------------------------------------------------------- */

const ADOBE_ID = "Adobe";

/**
 * Keep? APP0/JFIF carries pixel density and costs nothing. APP14/Adobe carries
 * the YCCK/CMYK colour-transform flag — drop it and some JPEGs decode with
 * inverted colours, which would be exactly the "don't touch pixels" promise
 * broken. Everything else in APPn is metadata.
 */
function jpegSegmentIsMetadata(b: Uint8Array, s: Segment, keepIcc: boolean): boolean {
  if (s.marker === COM) return true;
  if (s.marker === 0xe0) return segmentId(b, s, 5) === "JFXX\0"; // JFXX = embedded thumbnail
  if (s.marker === 0xee && segmentId(b, s, 5) === ADOBE_ID) return false;
  if (isIccSegment(b, s)) return !keepIcc;
  if (s.marker >= 0xe1 && s.marker <= 0xef) return true;
  return false;
}

function concat(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Remove metadata without touching pixels, and say what happened. */
export async function stripExifWithReport(
  file: Blob,
  opts?: { keepOrientation?: boolean; keepIcc?: boolean },
): Promise<{ blob: Blob; report: StripReport }> {
  const keepIcc = opts?.keepIcc ?? false;
  const b = await bytesOf(file);
  const report: StripReport = { strippedBytes: 0, orientationDropped: null, keptIcc: false, supported: false };

  if (isJpeg(b)) {
    report.supported = true;
    const { segments } = jpegSegments(b);
    const parts: Uint8Array[] = [b.subarray(0, 2)]; // SOI
    let sosStart = b.length;

    for (const s of segments) {
      if (s.marker === SOI) continue;
      if (s.marker === SOS) {
        sosStart = s.start; // the scan header and everything after it is pixels
        break;
      }

      if (isExifSegment(b, s)) {
        // Note the orientation before it disappears. See StripReport.
        const t = openTiff(b, s.dataStart + 6, s.dataEnd);
        if (t) {
          const o = derive(parseTiff(t).tags, false).orientation;
          if (o !== undefined && o !== 1) report.orientationDropped = o;
        }
      }

      if (jpegSegmentIsMetadata(b, s, keepIcc)) {
        report.strippedBytes += s.end - s.start;
        continue;
      }
      if (isIccSegment(b, s)) report.keptIcc = true;
      parts.push(b.subarray(s.start, s.end));
    }

    // The scan header plus every compressed byte after it, copied untouched.
    // This is the whole reason the output is bit-identical in its pixel data.
    parts.push(b.subarray(sosStart, b.length));

    // `keepOrientation` cannot be honoured inside the file: the Orientation tag
    // IS EXIF, so keeping it would mean keeping an EXIF block. The caller
    // should bake the rotation into the pixels (render through a canvas with
    // the matching transform) and then strip. We only report it in
    // `report.orientationDropped`; we never rotate behind the caller's back.
    return { blob: new Blob([concat(parts)], { type: "image/jpeg" }), report };
  }

  if (isPng(b)) {
    report.supported = true;
    const parts: Uint8Array[] = [b.subarray(0, 8)];
    for (const c of pngChunks(b)) {
      const drop = PNG_META.indexOf(c.type) >= 0 || (c.type === "iCCP" && !keepIcc);
      if (c.type === "eXIf") {
        const t = openTiff(b, c.dataStart, c.dataEnd);
        if (t) {
          const o = derive(parseTiff(t).tags, false).orientation;
          if (o !== undefined && o !== 1) report.orientationDropped = o;
        }
      }
      if (drop) {
        report.strippedBytes += c.end - c.start;
        continue;
      }
      if (c.type === "iCCP") report.keptIcc = true;
      // Chunks carry their own CRC over their own bytes, so copying a chunk
      // whole keeps it valid; dropping one needs no recomputation anywhere.
      parts.push(b.subarray(c.start, c.end));
    }
    return { blob: new Blob([concat(parts)], { type: "image/png" }), report };
  }

  // Unknown container (WebP, AVIF, HEIC, GIF, bare TIFF): we will not pretend.
  return { blob: file, report };
}

/** Remove metadata without touching pixels. Re-muxes the JPEG, it does NOT re-encode. */
export async function stripExif(file: Blob, opts?: { keepOrientation?: boolean; keepIcc?: boolean }): Promise<Blob> {
  const { blob } = await stripExifWithReport(file, opts);
  return blob;
}
