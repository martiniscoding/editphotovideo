/**
 * Container metadata: the tags a file carries about itself.
 *
 * Two jobs, and they pull in opposite directions.
 *
 * The first is removal. A video off a phone can carry the camera body, the
 * recording app, a creation timestamp accurate to the second and — on iOS and
 * Android both — a `©xyz` atom holding the latitude and longitude where it was
 * shot. None of that is visible in a player, so people share it without ever
 * knowing it is there. Our normal export path drops all of it for free, since
 * it rebuilds the file from decoded frames and writes only what `mux.ts` puts
 * in. The remux path is the one that needs care: it copies the media untouched
 * and would happily copy the identifying atoms too, so it has to be told not
 * to. The default here is therefore "write nothing" — tags appear in the output
 * only when a caller explicitly asks for them.
 *
 * The second is authoring: letting someone set a title, an author, a copyright
 * line on their own work.
 *
 * MP4 and MOV disagree about how to store these, and the disagreement is a
 * genuine trap rather than a detail. QuickTime's `udta` holds text atoms
 * directly, each a 16-bit length and 16-bit language code followed by the
 * bytes. The MP4 world nests `meta` > `hdlr` + `ilst` and wraps every value in
 * a `data` box. Worse, `meta` is a FullBox in ISO BMFF and a plain box in
 * QuickTime, so a writer that picks one layout and uses it for both produces a
 * file that one of the two readers sees as corrupt — four bytes of version and
 * flags either present where nothing is expected or absent where something is.
 * Rather than guess, this module writes each flavour the way its own readers
 * expect, chosen by the `flavour` argument.
 */

import { type Part, box, flatten, fourcc, fullBox, u8, u16, u32 } from "./boxes";

/* ---------------------------------------------------------------------------
   The tag set
--------------------------------------------------------------------------- */

/**
 * The tags we read and write. Deliberately small: these are the fields that
 * survive a round trip through QuickTime, ffmpeg, VLC and Finder's Get Info.
 *
 * Every field is optional and every absent field is written as nothing at all,
 * never as an empty string — an empty `©nam` is a tag that exists and says the
 * title is blank, which is not the same as a file with no title.
 */
export type Mp4Tags = {
  title?: string;
  /** `©ART`. Shown as "Author" by Finder and "artist" by ffmpeg. */
  artist?: string;
  album?: string;
  comment?: string;
  /** `©day`. Free text by spec; an ISO date is what tools expect. */
  date?: string;
  genre?: string;
  /** `©too`. The app that wrote the file. */
  encoder?: string;
  copyright?: string;
};

/** True when there is at least one tag worth writing a `udta` for. */
export function hasTags(tags: Mp4Tags | undefined): tags is Mp4Tags {
  if (!tags) return false;
  return Object.values(tags).some((v) => typeof v === "string" && v.length > 0);
}

/* ---------------------------------------------------------------------------
   Time
--------------------------------------------------------------------------- */

/**
 * Seconds between the MP4 epoch (1904-01-01 UTC) and the Unix epoch.
 *
 * 1904 rather than 1970 because QuickTime predates the format it became, and
 * the field was never widened. It is unsigned, so dates before 1904 cannot be
 * represented at all and are clamped to zero rather than wrapping into the
 * distant future.
 */
export const MP4_EPOCH_OFFSET = 2_082_844_800;

/** A `Date` as MP4 seconds. Null, undefined and pre-1904 dates all give 0. */
export function toMp4Time(date: Date | null | undefined): number {
  if (!date) return 0;
  const unix = date.getTime();
  if (!Number.isFinite(unix)) return 0;
  const secs = Math.floor(unix / 1000) + MP4_EPOCH_OFFSET;
  if (secs <= 0) return 0;
  // The field is 32 bits unsigned. Past 2040 a version-1 header is required;
  // we clamp instead of silently writing a wrapped, wrong date.
  return Math.min(secs, 0xffff_ffff);
}

/* ---------------------------------------------------------------------------
   Writing
--------------------------------------------------------------------------- */

const utf8 = new TextEncoder();

/** The four-character atom name for each tag, `©` being 0xA9. */
const ATOMS: ReadonlyArray<readonly [keyof Mp4Tags, string]> = [
  ["title", "\u00A9nam"],
  ["artist", "\u00A9ART"],
  ["album", "\u00A9alb"],
  ["comment", "\u00A9cmt"],
  ["date", "\u00A9day"],
  ["genre", "\u00A9gen"],
  ["encoder", "\u00A9too"],
  // Copyright is the one without a © prefix: it predates the convention.
  ["copyright", "cprt"],
];

/**
 * An iTunes-style value: a `data` box whose flags say what the bytes mean.
 *
 * The 1 is the well-known-type indicator for UTF-8, carried in the flags where
 * a FullBox would put them, and the second word is a locale we always leave
 * unset. Readers that do not understand a type skip the atom rather than
 * guessing, which is why writing the right 1 matters more than it looks.
 */
function dataBox(value: string): Part {
  return box("data", u32(1), u32(0), utf8.encode(value));
}

/**
 * Packed ISO 639-2 for "und", undetermined: 0x55C4.
 *
 * Three lowercase letters at five bits each, biased by 0x60 —
 * `('u'-0x60) << 10 | ('n'-0x60) << 5 | ('d'-0x60)`.
 */
const LANG_UND = 0x55c4;

/**
 * A QuickTime-style value: length, language, bytes.
 *
 * The length counts only the text, not the four-byte header. The language
 * field is where the encoding is decided, and getting it wrong corrupts text
 * silently rather than failing.
 *
 * Codes below 0x400 are Macintosh language codes, and for those QuickTime
 * reads the bytes as MacRoman. Zero is one of them — it means Macintosh
 * English. Writing UTF-8 under language 0 therefore hands MacRoman bytes to
 * the reader: "©" goes out as C2 A9 and comes back as "¬©", and every
 * accented or non-Latin character is mangled the same way. ASCII survives,
 * which is exactly what makes the bug easy to miss.
 *
 * A code of 0x400 or more is a packed ISO 639-2 triplet and the text is read
 * as UTF-8. "und" is what ffmpeg's own mov muxer writes, verified against its
 * output byte for byte, so that is what goes here.
 */
function qtText(value: string): Part {
  const bytes = utf8.encode(value);
  return [u16(bytes.length), u16(LANG_UND), bytes];
}

/**
 * The `udta` box for a set of tags, or null when there is nothing to say.
 *
 * Null rather than an empty box on purpose: an empty `udta` is legal but it is
 * a container that exists to hold nothing, and some older parsers trip on it.
 * A file with no metadata should have no metadata box.
 */
export function buildUdta(tags: Mp4Tags | undefined, flavour: "mp4" | "mov"): Part | null {
  if (!hasTags(tags)) return null;

  const present = ATOMS.filter(([key]) => {
    const v = tags[key];
    return typeof v === "string" && v.length > 0;
  });
  if (present.length === 0) return null;

  if (flavour === "mov") {
    // QuickTime: text atoms sit straight in `udta`, no `meta` wrapper.
    return box("udta", ...present.map(([key, atom]) => box(atom, qtText(tags[key] as string))));
  }

  // MP4: `meta` is a FullBox, and `ilst` needs an `mdir`/`appl` handler ahead
  // of it or iTunes and Finder both ignore everything inside.
  const hdlr = fullBox(
    "hdlr",
    0,
    0,
    u32(0), // pre_defined
    fourcc("mdir"), // handler_type — metadata directory
    fourcc("appl"), // reserved[0], by convention the vendor
    u32(0),
    u32(0),
    u8(0), // name: empty, NUL-terminated
  );
  const ilst = box("ilst", ...present.map(([key, atom]) => box(atom, dataBox(tags[key] as string))));
  return box("udta", fullBox("meta", 0, 0, hdlr, ilst));
}

/** Byte length of the `udta` a tag set would produce. 0 when there is none. */
export function udtaLength(tags: Mp4Tags | undefined, flavour: "mp4" | "mov"): number {
  const u = buildUdta(tags, flavour);
  return u ? flatten(u).length : 0;
}
