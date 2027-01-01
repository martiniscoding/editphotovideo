/**
 * A complete, plausible, randomly generated tag set.
 *
 * The rest of this module's neighbours exist to remove metadata or to let
 * someone author it by hand. This one fills every field at once without asking
 * a single question, so a file comes out carrying a consistent story that is
 * not the one it arrived with.
 *
 * Two rules shape what it writes.
 *
 * **Internally consistent.** A file whose `©day` disagrees with the timestamp
 * in its `mvhd` reads as tampered with, which is the opposite of the point. So
 * one instant is drawn and everything that mentions a date derives from it:
 * the creation time, the `©day` string, the year in the copyright line.
 *
 * **Generic by construction.** The pools hold tool names that identify a
 * library rather than a person, and handles assembled from ordinary words. No
 * real person's name, no company, no product that anyone could be said to be
 * passing themselves off as. A random title is a random title; a random title
 * that names somebody real is a different thing, and nothing here can produce
 * one.
 *
 * Note that this writes no location. `©xyz` is the single field in a video
 * worth genuinely worrying about, and a plausible fake coordinate is worse
 * than none: it is a claim about where somebody was. Stripping it is the only
 * behaviour offered, in every mode.
 */

import type { Mp4Tags } from "./tags";

/* ---------------------------------------------------------------------------
   Randomness
--------------------------------------------------------------------------- */

/**
 * A uniform integer in [0, n), from the platform CSPRNG.
 *
 * `Math.random` would be defensible here — nothing depends on these values
 * being unguessable — but it is seeded per context and can repeat across
 * tabs. Two files rebuilt in two tabs getting the same "random" identity is
 * exactly the failure this feature exists to avoid, so it is not used.
 */
function below(n: number): number {
  const N = Math.floor(n);
  if (!Number.isFinite(N) || N <= 1) return 0;

  // Rejection sampling: take the largest multiple of N that fits in the draw
  // space and throw away anything above it, so the truncation favours nobody.
  if (N <= 0x1_0000_0000) {
    const limit = Math.floor(0x1_0000_0000 / N) * N;
    const buf = new Uint32Array(1);
    for (;;) {
      crypto.getRandomValues(buf);
      if (buf[0] < limit) return buf[0] % N;
    }
  }

  /*
   * Past 2^32 a single word cannot reach the top of the range, and the
   * 32-bit branch does not merely bias — `floor(2^32 / N)` is zero, so its
   * limit is zero, nothing is ever accepted and the loop never ends. A date
   * span in milliseconds is past that line (three years is about 9.5e10), so
   * this is the ordinary case rather than a guard against the absurd.
   *
   * Two words give 53 bits, the whole of the safe integer range.
   */
  const SPACE = 0x20_0000_0000_0000; // 2^53
  const limit = Math.floor(SPACE / N) * N;
  const buf = new Uint32Array(2);
  for (;;) {
    crypto.getRandomValues(buf);
    const v = (buf[0] >>> 11) * 0x1_0000_0000 + buf[1];
    if (v < limit) return v % N;
  }
}

function pick<T>(xs: readonly T[]): T {
  return xs[below(xs.length)];
}

/** An integer in [lo, hi], both ends included. */
function between(lo: number, hi: number): number {
  return lo + below(hi - lo + 1);
}

/* ---------------------------------------------------------------------------
   Pools
--------------------------------------------------------------------------- */

const ADJECTIVES = [
  "quiet", "golden", "soft", "late", "open", "still", "bright", "slow",
  "north", "river", "amber", "winter", "paper", "glass", "copper", "wide",
] as const;

const NOUNS = [
  "harbour", "meadow", "signal", "lantern", "orbit", "garden", "thread",
  "window", "avenue", "current", "pine", "atlas", "ember", "hollow",
] as const;

/** Filename-shaped titles, the kind a camera or an editor leaves behind. */
function title(stamp: Date): string {
  const y = stamp.getFullYear();
  const mm = String(stamp.getMonth() + 1).padStart(2, "0");
  const dd = String(stamp.getDate()).padStart(2, "0");
  const hh = String(stamp.getHours()).padStart(2, "0");
  const mi = String(stamp.getMinutes()).padStart(2, "0");
  const ss = String(stamp.getSeconds()).padStart(2, "0");
  return pick([
    `VID_${y}${mm}${dd}_${hh}${mi}${ss}`,
    `MVI_${between(1000, 9999)}`,
    `clip_${between(100, 999)}`,
    `${pick(ADJECTIVES)}_${pick(NOUNS)}`,
    `sequence_${between(1, 48).toString().padStart(2, "0")}`,
    `export_${y}${mm}${dd}`,
    `REC_${between(10000, 99999)}`,
  ]);
}

function handle(): string {
  return pick([
    `${pick(ADJECTIVES)}.${pick(NOUNS)}`,
    `${pick(ADJECTIVES)}_${pick(NOUNS)}`,
    `${pick(NOUNS)}${between(10, 99)}`,
    `${pick(ADJECTIVES)}${pick(NOUNS)}`,
  ]);
}

const ALBUMS = [
  "Untitled Project", "Camera Roll", "Exports", "Rough Cuts", "Session",
  "B Roll", "Archive", "Footage", "Selects", "Working Files",
] as const;

const GENRES = [
  "Short", "Documentary", "Personal", "Travel", "Music", "Home Video",
  "Interview", "Nature", "Sport", "Tutorial",
] as const;

const COMMENTS = [
  "", "", "", // most files carry no comment, and that is the commonest truth
  "draft", "final", "reviewed", "v2", "for upload", "colour pass done",
  "no notes", "approved",
] as const;

/**
 * Library identifiers, not products with a brand to borrow.
 *
 * `©too` names whatever wrote the file, and in the wild it is nearly always a
 * muxing library's version string. Those name a codebase, so a random one
 * claims nothing about a company or a person.
 */
function encoder(): string {
  return pick([
    `Lavf${between(58, 62)}.${between(1, 40)}.100`,
    `libavformat ${between(58, 62)}.${between(1, 40)}.100`,
    `MP4Box - GPAC version 2.${between(0, 4)}.${between(0, 9)}`,
    `mp4v2 2.${between(0, 1)}.${between(0, 3)}`,
    `isobmff ${between(1, 3)}.${between(0, 9)}`,
  ]);
}

/* ---------------------------------------------------------------------------
   The draw
--------------------------------------------------------------------------- */

export type RandomMeta = {
  tags: Mp4Tags;
  /** Written into `mvhd`, `tkhd` and `mdhd`; the same instant the tags describe. */
  creationTime: Date;
};

/**
 * Draw one complete identity.
 *
 * The instant comes first and everything dated hangs off it, so the file tells
 * one story rather than several. Call it again for a different one: nothing is
 * cached and no two calls are related.
 */
export function randomMeta(now: Date = new Date()): RandomMeta {
  // Somewhere in the last three years, to the second. A timestamp in the
  // future is the one value that reads as obviously wrong, so the window ends
  // a day back rather than today.
  const end = now.getTime() - 24 * 60 * 60 * 1000;
  const span = 3 * 365 * 24 * 60 * 60 * 1000;
  const stamp = new Date(end - below(span));

  const iso = `${stamp.getFullYear()}-${String(stamp.getMonth() + 1).padStart(2, "0")}-${String(
    stamp.getDate(),
  ).padStart(2, "0")}`;

  const who = handle();
  const comment = pick(COMMENTS);

  return {
    creationTime: stamp,
    tags: {
      title: title(stamp),
      artist: who,
      album: pick(ALBUMS),
      // Absent rather than empty: `tags.ts` treats "" as a tag that exists and
      // says nothing, which is not the same as a file without the field.
      ...(comment ? { comment } : {}),
      date: iso,
      genre: pick(GENRES),
      encoder: encoder(),
      copyright: `© ${stamp.getFullYear()} ${who}`,
    },
  };
}
