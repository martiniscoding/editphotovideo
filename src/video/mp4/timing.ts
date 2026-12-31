/**
 * Turning a track's WebCodecs timestamps into MP4 sample timing.
 *
 * Three things have to come out of this, and all three are easy to get
 * subtly wrong, which is why they sit together rather than scattered
 * through the muxer:
 *
 * 1. **Decode timestamps that rise.** WebCodecs hands over composition
 *    times. With B-frames, composition order is not decode order, and MP4
 *    needs decode timestamps that rise monotonically and never exceed the
 *    composition time. Taking the sorted list of PTS and assigning the i-th
 *    smallest to the i-th chunk in emission order satisfies both by
 *    construction, and the differences become the `ctts` offsets.
 *
 * 2. **Non-negative composition offsets**, so the version-0 `ctts` table is
 *    legal: one constant composition delay is added to everything.
 *
 * 3. **An edit list that cancels the lot** — that delay, the encoder's
 *    priming samples, and any late start — so the track presents exactly
 *    the material that was on the timeline and nothing else.
 */

import { type Part, box, fullBox, i32, u16, u32 } from "./boxes";

/** What timing a track needs to know about it. A `TrackState`, narrowed. */
export type TimedTrack = {
  kind: "video" | "audio";
  timescale: number;
  samples: { ptsUs: number; durUs: number | null; sync: boolean }[];
  /** Samples of encoder lead-in the edit list has to skip. Video: 0. */
  priming: number;
  /**
   * Track ticks to drop from the *end* of the presented segment.
   *
   * Only a remuxer sets this, and only from the source's own edit list. When
   * we encode a track ourselves there is no way to know how much the encoder
   * padded the final frame by, so the default of 0 presents all of it — a
   * few inaudible milliseconds, and the honest answer when nothing measured
   * says otherwise.
   */
  tailTrim: number;
};

/** Movie-header ticks per second, as `mvhd` declares it. */
const MOVIE_TIMESCALE = 1000;

export type Timing = {
  /** Decode timestamps in track ticks, starting at 0 as `stts` requires. */
  dts: number[];
  /** Composition offsets (cts - dts) in ticks, never negative. */
  cto: number[];
  /** Per-sample durations in ticks. */
  dur: number[];
  sync: number[];
  hasCtts: boolean;
  /** Media length in track ticks; equals the sum of the `stts` deltas. */
  durationTicks: number;
  /** Composition length: the media plus any B-frame composition delay. */
  presentedTicks: number;
  /** `presentedTicks` in seconds — what the track occupies on the timeline. */
  durationSeconds: number;
  /**
   * `elst` media_time, in track ticks: what a player must subtract from the
   * composition timeline in the file to recover the real presentation time.
   * Negative means the track starts late and needs an empty edit instead.
   */
  editMediaTime: number;
  /**
   * Further `media_time`, in track ticks, for the audio encoder's priming.
   * Separate from `editMediaTime` because that one can be negative and the
   * two add up: a track can start late *and* carry priming.
   */
  editSkip: number;
};

export function timeTrack(t: TimedTrack, originUs: number, frameRate: number): Timing {
  const n = t.samples.length;
  const scale = t.timescale;
  // Each timestamp is rounded from its own absolute value, never accumulated
  // from deltas, so rounding error cannot build up over a long export.
  const pts = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    pts[i] = Math.round(((t.samples[i].ptsUs - originUs) * scale) / 1_000_000);
  }

  // Decode order is emission order; the decode *timestamps* are the same set
  // of values sorted, which is the only assignment that is both monotonic and
  // consistent with the presentation times.
  const sorted = pts.slice().sort((a, b) => a - b);

  // Sorted PTS alone does not guarantee dts[i] <= pts[i]: with an IPBB
  // pattern the third decoded frame is presented before the third-smallest
  // PTS. The fix is a constant composition delay — present everything
  // `delay` ticks later — which makes every ctts offset non-negative (so the
  // version-0 unsigned table is valid) and is then cancelled by the edit list
  // written from `editMediaTime`.
  let delay = 0;
  for (let i = 0; i < n; i++) delay = Math.max(delay, sorted[i] - pts[i]);

  // stts has no absolute origin: sample 0 decodes at time 0 by definition.
  const base = n > 0 ? sorted[0] : 0;
  const dts = new Array<number>(n);
  for (let i = 0; i < n; i++) dts[i] = sorted[i] - base;

  const cto = new Array<number>(n);
  let hasCtts = false;
  for (let i = 0; i < n; i++) {
    cto[i] = pts[i] + delay - sorted[i];
    if (cto[i] !== 0) hasCtts = true;
  }

  const fallback =
    t.kind === "video"
      ? Math.max(1, Math.round(scale / Math.max(1, frameRate)))
      : Math.max(1, Math.round(scale / 50));

  const dur = new Array<number>(n);
  // Floor of one tick, matching the clamp the final sample already gets. Two
  // chunks landing on the same tick would otherwise write a zero `stts`
  // sample_delta, which is a frame of no duration — legal to write, and a
  // thing strict readers object to.
  for (let i = 0; i < n - 1; i++) dur[i] = Math.max(1, dts[i + 1] - dts[i]);
  if (n > 0) {
    const lastUs = t.samples[n - 1].durUs;
    dur[n - 1] =
      lastUs && lastUs > 0
        ? Math.max(1, Math.round((lastUs * scale) / 1_000_000))
        : n > 1
          ? Math.max(1, dur[n - 2])
          : fallback;
  }

  const sync: number[] = [];
  for (let i = 0; i < n; i++) if (t.samples[i].sync) sync.push(i + 1);

  // Two different lengths, and conflating them is how this box goes wrong.
  //
  // `durationTicks` is the media's own length and goes in `mdhd`. It must be
  // the sum of the `stts` deltas, because that is what `stts` encodes and a
  // validator compares the two. Taking it from the last DTS instead happens
  // to telescope to the same number for evenly spaced frames, but it drifts
  // the moment any delta is clamped.
  //
  // `presentedTicks` is how long the track occupies the composition timeline.
  // With B-frames every CTS carries a constant composition `delay`, so the
  // final frame is presented `delay` ticks after its decode time ends; a
  // length that ignores it leaves that frame exactly on the edit's boundary,
  // where no player shows it, and a ten-frame clip reports nine.
  let durationTicks = 0;
  for (let i = 0; i < n; i++) durationTicks += dur[i];
  const presentedTicks = n > 0 ? durationTicks + delay : 0;
  return {
    dts,
    cto,
    dur,
    sync,
    hasCtts,
    durationTicks,
    presentedTicks,
    durationSeconds: presentedTicks / scale,
    editMediaTime: delay - base,
    // Clamped: priming longer than the media would make segment_duration
    // negative and the file unplayable.
    editSkip: Math.max(0, Math.min(t.priming, durationTicks)),
  };
}

/** Wall-clock length of a track once its edit list is applied. */
export function presentedSeconds(t: TimedTrack, timing: Timing): number {
  const lead = editLead(timing) / t.timescale;
  const trimmed = (editTrim(timing) + editTail(t)) / t.timescale;
  return lead + Math.max(0, timing.durationSeconds - trimmed);
}

/** Ticks of empty timeline in front of the track, because it starts late. */
function editLead(timing: Timing): number {
  return Math.max(0, -timing.editMediaTime);
}

/** Ticks of media to skip: composition delay plus any encoder priming. */
function editTrim(timing: Timing): number {
  return Math.max(0, timing.editMediaTime) + timing.editSkip;
}

/** Ticks to drop from the tail, never more than the track holds. */
function editTail(t: TimedTrack): number {
  return Math.max(0, Math.round(t.tailTrim));
}

/**
 * The edit list that hides everything in the track that is not content: the
 * B-frame composition delay, the audio encoder's priming samples, and the
 * empty timeline in front of a track that starts late. Without the first a
 * file with B-frames plays behind its audio; without the second every AAC
 * export is 44 ms late for its picture, which reads as bad lip sync.
 *
 * `segment_duration` is in movie ticks, `media_time` in track ticks: a
 * mismatch here is the single easiest thing to get wrong in the whole box.
 */
export function buildEdts(t: TimedTrack, timing: Timing): Part | null {
  const lead = editLead(timing);
  const trim = editTrim(timing);
  const tail = editTail(t);
  if (timing.presentedTicks === 0 || (lead === 0 && trim === 0 && tail === 0)) return null;
  const segment = Math.max(
    0,
    Math.round(((timing.presentedTicks - trim - tail) / t.timescale) * MOVIE_TIMESCALE),
  );
  if (lead === 0) {
    return box(
      "edts",
      fullBox("elst", 0, 0, u32(1), u32(segment), i32(trim), u16(1), u16(0)),
    );
  }
  // The track starts late: an empty edit holds the timeline back first, and
  // the entry after it still has to skip whatever the codec padded on.
  const leadTicks = Math.round((lead / t.timescale) * MOVIE_TIMESCALE);
  return box(
    "edts",
    fullBox(
      "elst",
      0,
      0,
      u32(2),
      u32(leadTicks),
      i32(-1), // media_time -1 marks an empty edit
      u16(1),
      u16(0),
      u32(segment),
      i32(trim),
      u16(1),
      u16(0),
    ),
  );
}
