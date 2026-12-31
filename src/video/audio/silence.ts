/**
 * Finding the dead air, and taking it out.
 *
 * A paid product category exists for this one button (Descript, TimeBolt,
 * Recut), which is the clearest possible evidence that mainstream editors do
 * it badly. The complaint in their reviews is never "it did not work"; it is
 * *"it cut my laughter and I could not get it back"*. So this file is
 * deliberately split in three, and only the third part changes anything:
 *
 *   `scanLevels`        reads the file once and produces a level track.
 *   `planSilences`      turns a level track plus settings into a *proposal*.
 *                       Pure and instant, so a slider can re-plan on every
 *                       frame without touching the file again.
 *   `applySilencePlan`  turns a proposal into a new Project, in one step.
 *
 * ## The detector
 *
 * Short-window RMS with hysteresis, which is what every tool in this category
 * actually does underneath whatever it is marketed as:
 *
 *   - 20 ms windows, 10 ms apart, taken from the 8 kHz mono envelope the
 *     waveform code already knows how to produce. 8 kHz is plenty — speech
 *     energy lives under 4 kHz — and it is the difference between 58 MB and
 *     a gigabyte on a 30-minute podcast.
 *   - The threshold is **measured, not assumed**: the 10th percentile of the
 *     window levels is the noise floor, and the gate sits 8 dB above it.
 *     Published advice is a fixed -30 to -45 dBFS, which works on exactly the
 *     recording it was written for. A tenth-percentile floor is right on a
 *     quiet treated room and on a laptop mic next to a fan.
 *   - 3 dB of hysteresis and a 30 ms exit run, so one keyboard tap in the
 *     middle of a pause does not split it into two pauses.
 *   - A pause has to last 400 ms. Below that you are cutting breath, and
 *     cutting breath is exactly how edited speech starts sounding robotic.
 *   - 250 ms of every pause is kept at each end. The published range is
 *     100-400 ms and "padding too tight" is the named cause of clipped words.
 *
 * ## Where it refuses
 *
 * If the quiet parts are not meaningfully quieter than the speech — a music
 * bed, continuous traffic, a noisy room — there is nothing to find, and the
 * honest answer is to say so rather than to report zero pauses or, worse, to
 * start cutting words. `problem: "never-quiet"` is that answer.
 *
 * ## Why the apply step lives here
 *
 * It is a document edit rather than DSP, and it is in this file because the
 * cut list and the edit have to agree about padding, crossfades and reversed
 * clips, and splitting them across two modules is how they stop agreeing. It
 * goes through `normalize()` like every other edit, so it cannot leave the
 * timeline in a state the renderer has to defend against.
 */
import { monoEnvelope } from "./decode";
import { clamp, throwIfAborted, yieldToUi } from "./util";
import type { Span } from "./mix";
import {
  clipDuration,
  clipEnd,
  uid,
  type Caption,
  type Clip,
  type Overlay,
  type Project,
} from "../types";
import { EPS, MIN_CLIP, normalize } from "../timeline.core";
import { sliceKeys } from "../timeline.keyframes";

export type { Span };

/* ---------------------------------------------------------------------------
   The level track
--------------------------------------------------------------------------- */

/** Seconds between window starts. */
const HOP = 0.01;
/** Seconds each window covers. */
const WINDOW = 0.02;
/** Hand the main thread back when a slice has taken longer than this, ms. */
const SLICE_MS = 20;

export type LevelTrack = {
  /** Window level in dBFS, floored at -120. One entry every `hop` seconds. */
  db: Float32Array;
  /** Largest absolute sample in each window, 0..1. For drawing. */
  peak: Float32Array;
  hop: number;
  window: number;
  /** Media seconds the scan covers. */
  duration: number;
  /** Rate the levels were measured at, Hz. */
  rate: number;
};

export type ScanOptions = {
  signal?: AbortSignal | null;
  onProgress?: (f: number) => void;
};

function now(): number {
  return typeof performance === "object" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

const dbOf = (x: number): number => (x > 1e-6 ? 20 * Math.log10(x) : -120);

/**
 * Reads a media file and returns its window levels. Null when the file holds
 * no audio the browser can read — callers treat that as "nothing to do"
 * rather than as an error.
 *
 * Cancellable at every slice and progress-reporting throughout, because a
 * 30-minute podcast is tens of seconds of decoding and a frozen tab is not an
 * acceptable way to spend them.
 */
export async function scanLevels(
  blob: Blob,
  opts: ScanOptions = {},
): Promise<LevelTrack | null> {
  const { signal, onProgress } = opts;
  throwIfAborted(signal);
  // Decoding at 8 kHz mono is the memory-safe path and already exists; the
  // peak decimation it uses biases quiet windows slightly upward, but the
  // threshold is measured from the same windows, so the bias cancels.
  const track = await monoEnvelope(blob, signal, (f) => onProgress?.(f * 0.85));
  if (!track || track.data.length === 0) return null;
  throwIfAborted(signal);

  const rate = track.sampleRate;
  const data = track.data;
  const n = data.length;
  const hopN = Math.max(1, Math.round(HOP * rate));
  const winN = Math.max(hopN, Math.round(WINDOW * rate));
  const frames = Math.max(1, Math.floor((n - winN) / hopN) + 1);

  const db = new Float32Array(frames);
  const peak = new Float32Array(frames);
  let mark = now();
  for (let f = 0; f < frames; f++) {
    const base = f * hopN;
    const stop = Math.min(n, base + winN);
    let acc = 0;
    let hi = 0;
    for (let i = base; i < stop; i++) {
      const v = data[i];
      acc += v * v;
      const a = v < 0 ? -v : v;
      if (a > hi) hi = a;
    }
    const len = Math.max(1, stop - base);
    db[f] = dbOf(Math.sqrt(acc / len));
    peak[f] = hi;
    if ((f & 255) === 0 && now() - mark > SLICE_MS) {
      throwIfAborted(signal);
      onProgress?.(0.85 + (f / frames) * 0.15);
      await yieldToUi();
      mark = now();
    }
  }
  onProgress?.(1);
  return {
    db,
    peak,
    hop: hopN / rate,
    window: winN / rate,
    duration: track.duration || n / rate,
    rate,
  };
}

/* ---------------------------------------------------------------------------
   The plan
--------------------------------------------------------------------------- */

export type SilenceOptions = {
  /** dB above the measured noise floor that counts as sound. */
  overFloor: number;
  /** Seconds. A quiet run shorter than this is a breath, not a pause. */
  minSilence: number;
  /** Seconds of each pause kept next to the speech. */
  padding: number;
  /** Leave more room at every cut and dissolve the joins. */
  gentle: boolean;
};

export const DEFAULT_SILENCE: SilenceOptions = {
  overFloor: 8,
  minSilence: 0.4,
  padding: 0.25,
  gentle: true,
};

/** How much roomier "avoid harsh cuts" makes everything. */
const GENTLE_PADDING = 1.6;
const GENTLE_MIN_SILENCE = 1.25;
/** Dissolve at each join when gentle is on, seconds. */
export const GENTLE_CROSSFADE = 0.04;
/** A cut shorter than this is not worth the join it costs. */
const MIN_CUT = 0.12;
/** dB a window must clear the threshold by before a pause counts as over. */
const HYSTERESIS = 3;
/** How long the level must stay up before a pause is over, seconds. */
const EXIT_RUN = 0.03;
/** Speech must clear the gate by this much or there is nothing to find, dB. */
const MIN_HEADROOM = 10;

export type SilenceProblem =
  | null
  /** Nothing is ever quiet enough: music, traffic, a loud room. */
  | "never-quiet"
  /** The whole clip is below the noise floor of anything audible. */
  | "all-quiet"
  /** A speed-ramped clip: the media-to-timeline map is not linear. */
  | "ramped"
  /** Too little audio to measure anything from. */
  | "too-short";

export type SilencePlan = {
  clipId: string;
  /** Timeline ranges that will be lifted out. Sorted and disjoint. */
  cuts: Span[];
  /** Seconds of timeline the cuts remove. */
  removed: number;
  /** Dissolve applied at each join, seconds. 0 for hard cuts. */
  crossfade: number;
  /** dBFS the gate sat at. */
  thresholdDb: number;
  noiseFloorDb: number;
  speechDb: number;
  problem: SilenceProblem;
  options: SilenceOptions;
};

/** The settings as the detector actually applies them. */
export function effectiveOptions(o: SilenceOptions): {
  padding: number;
  minSilence: number;
  crossfade: number;
} {
  return {
    padding: Math.max(0, o.padding) * (o.gentle ? GENTLE_PADDING : 1),
    minSilence: Math.max(0.05, o.minSilence) * (o.gentle ? GENTLE_MIN_SILENCE : 1),
    crossfade: o.gentle ? GENTLE_CROSSFADE : 0,
  };
}

/** What a stretch of a level track sounds like. Independent of the settings. */
export type RangeStats = {
  /** 10th-percentile window level: the room. */
  noiseFloorDb: number;
  /** 90th-percentile window level: the voice. */
  speechDb: number;
  /** First and last window of the range. */
  from: number;
  to: number;
};

/**
 * The percentiles cost a sort of every window in the range — 20 ms on a
 * 30-minute track, which is a dropped frame on every tick of the threshold
 * slider. They do not depend on any setting, so they are computed once per
 * (track, range) and kept. The map hangs off the level track, so it is
 * collected with it.
 */
const statsCache = new WeakMap<LevelTrack, Map<string, RangeStats>>();

export function measureRange(levels: LevelTrack, from: number, to: number): RangeStats {
  const frames = levels.db.length;
  const i0 = clamp(Math.floor(from / levels.hop), 0, frames);
  const i1 = clamp(Math.ceil(to / levels.hop), i0, frames);
  const key = `${i0}:${i1}`;
  let per = statsCache.get(levels);
  if (!per) {
    per = new Map();
    statsCache.set(levels, per);
  }
  const hit = per.get(key);
  if (hit) return hit;

  const sorted = new Float64Array(Math.max(0, i1 - i0));
  for (let i = i0; i < i1; i++) sorted[i - i0] = levels.db[i];
  sorted.sort();
  const stats: RangeStats = {
    noiseFloorDb: percentileOf(sorted, 0.1),
    speechDb: percentileOf(sorted, 0.9),
    from: i0,
    to: i1,
  };
  per.set(key, stats);
  return stats;
}

function percentileOf(values: Float64Array, p: number): number {
  if (values.length === 0) return -120;
  const i = clamp(Math.round(p * (values.length - 1)), 0, values.length - 1);
  return values[i];
}

const emptyPlan = (
  clip: Clip,
  options: SilenceOptions,
  problem: SilenceProblem,
  stats: { threshold: number; floor: number; speech: number } = {
    threshold: -120,
    floor: -120,
    speech: -120,
  },
): SilencePlan => ({
  clipId: clip.id,
  cuts: [],
  removed: 0,
  crossfade: 0,
  thresholdDb: stats.threshold,
  noiseFloorDb: stats.floor,
  speechDb: stats.speech,
  problem,
  options,
});

/**
 * Turns a level track into a proposal for one clip. Pure and cheap — a
 * 30-minute track is 180,000 windows, which is a couple of milliseconds — so
 * the UI can re-run it on every drag of the threshold slider and show the
 * count changing live.
 */
export function planSilences(
  levels: LevelTrack,
  clip: Clip,
  options: SilenceOptions = DEFAULT_SILENCE,
): SilencePlan {
  // A speed ramp warps media time against timeline time non-linearly, so the
  // cut list cannot be mapped between them. Refuse rather than mis-cut.
  if (clip.ramp && clip.ramp.points.length > 0) {
    return emptyPlan(clip, options, "ramped");
  }

  const { padding, minSilence, crossfade } = effectiveOptions(options);
  const speed = Math.max(0.01, clip.speed);
  const hop = levels.hop;
  const from = clamp(clip.inPoint, 0, levels.duration);
  const to = clamp(clip.outPoint, from, levels.duration);

  /* 1. What does this recording sound like? Cached: the settings do not
        change it, and re-measuring it on every tick of a slider is the
        difference between 20 ms and nothing. */
  const measured = measureRange(levels, from, to);
  const i0 = measured.from;
  const i1 = measured.to;
  if (i1 - i0 < 8) return emptyPlan(clip, options, "too-short");
  const floor = measured.noiseFloorDb;
  const speech = measured.speechDb;
  // Noise floor plus the user's margin, but never closer than 10 dB under the
  // speech itself. On a noisy recording — a fan, a street, a cheap mic — the
  // floor is high enough that floor+8 would sit inside the words, and the gate
  // would start eating the ends of them. Clamping degrades to "cut only what
  // is clearly a pause" instead of mis-cutting, which is why a *fixed*
  // threshold fails here in both directions at once.
  const threshold = Math.min(floor + options.overFloor, speech - MIN_HEADROOM);
  const stats = { threshold, floor, speech };

  if (speech <= -60) return emptyPlan(clip, options, "all-quiet", stats);
  // Even the clamped gate is not above the room: there is genuinely no pause
  // to find, and saying so beats reporting zero cuts or cutting words.
  if (threshold <= floor + 1) return emptyPlan(clip, options, "never-quiet", stats);

  /* 2. Runs of quiet, with hysteresis so one tap does not end a pause. */
  const exitFrames = Math.max(1, Math.round(EXIT_RUN / hop));
  const db = levels.db;
  const runs: Span[] = [];
  let runStart = -1;
  let loudRun = 0;
  for (let i = i0; i < i1; i++) {
    if (runStart < 0) {
      if (db[i] < threshold) runStart = i;
      continue;
    }
    if (db[i] > threshold + HYSTERESIS) {
      loudRun++;
      if (loudRun >= exitFrames) {
        runs.push({ start: runStart * hop, end: (i - loudRun + 1) * hop });
        runStart = -1;
        loudRun = 0;
      }
    } else {
      loudRun = 0;
    }
  }
  if (runStart >= 0) runs.push({ start: runStart * hop, end: i1 * hop });

  /* 3. Padding, and the cut that is left over. In media seconds still. */
  const mediaCuts: Span[] = [];
  for (const run of runs) {
    const s = Math.max(from, run.start);
    const e = Math.min(to, run.end);
    if (e - s < minSilence) continue;
    // A pause at the very head or tail of the clip has no speech on the
    // outside to protect, so it is trimmed flush.
    const atHead = s <= from + hop;
    const atTail = e >= to - hop;
    const sides = (atHead ? 0 : 1) + (atTail ? 0 : 1);
    // Padding is a *maximum*, not a fixed subtraction. The full 250 ms off
    // each end of a 600 ms pause leaves nothing to cut, so a fixed padding
    // silently drops every short pause — which is exactly the kind of
    // "it found 4 of the 8" behaviour that makes people stop trusting the
    // button. Give back as much of the pause as there is room for.
    const pad = sides > 0 ? Math.min(padding, Math.max(0, (e - s - MIN_CUT) / sides)) : 0;
    const cs = atHead ? s : s + pad;
    const ce = atTail ? e : e - pad;
    // The epsilon matters: when the padding has been capped, `ce - cs` is
    // MIN_CUT to within a rounding error, and without it the same pause in a
    // WAV and in the AAC of that WAV would land on opposite sides of the
    // comparison. Measured — it did.
    if (ce - cs < MIN_CUT - 1e-9) continue;
    mediaCuts.push({ start: cs, end: ce });
  }

  /* 4. Media seconds to timeline seconds. A reversed clip plays its media
        backwards, so the cuts come out in the opposite order. */
  const cuts: Span[] = mediaCuts.map((c) => {
    if (clip.reversed) {
      return {
        start: clip.start + (clip.outPoint - c.end) / speed,
        end: clip.start + (clip.outPoint - c.start) / speed,
      };
    }
    return {
      start: clip.start + (c.start - clip.inPoint) / speed,
      end: clip.start + (c.end - clip.inPoint) / speed,
    };
  });
  const merged = mergeSpans(cuts);
  let removed = 0;
  for (const c of merged) removed += c.end - c.start;

  return {
    clipId: clip.id,
    cuts: merged,
    removed,
    crossfade,
    thresholdDb: threshold,
    noiseFloorDb: floor,
    speechDb: speech,
    problem: null,
    options,
  };
}

/* ---------------------------------------------------------------------------
   Span arithmetic
--------------------------------------------------------------------------- */

export function mergeSpans(spans: Span[]): Span[] {
  if (spans.length <= 1) return spans.filter((s) => s.end - s.start > EPS);
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  const out: Span[] = [];
  let cur = { ...sorted[0] };
  for (let i = 1; i < sorted.length; i++) {
    const s = sorted[i];
    if (s.start <= cur.end + EPS) cur.end = Math.max(cur.end, s.end);
    else {
      if (cur.end - cur.start > EPS) out.push(cur);
      cur = { ...s };
    }
  }
  if (cur.end - cur.start > EPS) out.push(cur);
  return out;
}

/** `[s, e)` with every span in `cuts` (sorted, disjoint) taken out of it. */
function subtract(s: number, e: number, cuts: Span[]): Span[] {
  const out: Span[] = [];
  let cursor = s;
  for (const c of cuts) {
    if (c.end <= cursor + EPS) continue;
    if (c.start >= e - EPS) break;
    const a = Math.max(cursor, c.start);
    if (a - cursor > EPS) out.push({ start: cursor, end: a });
    cursor = Math.min(e, Math.max(cursor, c.end));
    if (cursor >= e - EPS) break;
  }
  if (e - cursor > EPS) out.push({ start: cursor, end: e });
  return out;
}

/**
 * Timeline time before the cuts -> timeline time after them. A time inside a
 * cut collapses to where the cut began, which is what makes an overlay that
 * straddles a removed pause shrink instead of jumping.
 */
function timeMap(cuts: Span[]): (t: number) => number {
  const k = cuts.length;
  const starts = new Float64Array(k);
  const ends = new Float64Array(k);
  const before = new Float64Array(k + 1);
  let acc = 0;
  for (let i = 0; i < k; i++) {
    starts[i] = cuts[i].start;
    ends[i] = cuts[i].end;
    before[i] = acc;
    acc += ends[i] - starts[i];
    before[i + 1] = acc;
  }
  return (t: number): number => {
    let lo = 0;
    let hi = k - 1;
    let at = -1;
    while (lo <= hi) {
      const m = (lo + hi) >> 1;
      if (starts[m] <= t) {
        at = m;
        lo = m + 1;
      } else hi = m - 1;
    }
    if (at < 0) return t;
    if (t < ends[at]) return Math.max(0, starts[at] - before[at]);
    return Math.max(0, t - before[at + 1]);
  };
}

/* ---------------------------------------------------------------------------
   Applying it
--------------------------------------------------------------------------- */

/** How many clips other than the planned one the cuts would touch. */
export function collateralClips(project: Project, plan: SilencePlan): number {
  const cuts = mergeSpans(plan.cuts);
  if (!cuts.length) return 0;
  let n = 0;
  for (const c of project.clips) {
    if (c.id === plan.clipId || c.locked) continue;
    const s = c.start;
    const e = clipEnd(c);
    for (const cut of cuts) {
      if (cut.end > s + EPS && cut.start < e - EPS) {
        n++;
        break;
      }
    }
  }
  return n;
}

/**
 * The whole edit, as one pure function: cut, close up, and pull everything
 * after each cut back by what came out.
 *
 * It ripples across *every* unlocked track, and over the overlays and the
 * captions, for the same reason a ripple delete does — a talking head cut 60
 * times while the music under it stays where it was is 60 sync errors, not a
 * kindness. Locked clips and locked tracks are left exactly where they are,
 * which is what locking is for.
 *
 * One call, one new Project, therefore one undo step. That matters more than
 * it sounds: the recorded complaint about every tool in this category is not
 * that the cuts were wrong, it is that they could not be taken back.
 */
export function applySilencePlan(project: Project, plan: SilencePlan): Project {
  const cuts = mergeSpans(plan.cuts);
  if (!cuts.length) return project;
  const map = timeMap(cuts);
  const locked = new Set(project.tracks.filter((t) => t.locked).map((t) => t.id));

  const clips: Clip[] = [];
  for (const clip of project.clips) {
    if (clip.locked || locked.has(clip.trackId)) {
      clips.push(clip);
      continue;
    }
    const s = clip.start;
    const e = clipEnd(clip);
    // A ramped clip's media time is not a linear function of its timeline
    // time, so it cannot be cut into pieces here. Move it, do not split it.
    if (clip.ramp && clip.ramp.points.length > 0) {
      clips.push({ ...clip, start: map(s) });
      continue;
    }
    const keeps = subtract(s, e, cuts);
    if (keeps.length === 0) continue; // entirely inside a cut
    if (
      keeps.length === 1 &&
      keeps[0].start <= s + EPS &&
      keeps[0].end >= e - EPS
    ) {
      const start = map(s);
      clips.push(Math.abs(start - s) < EPS ? clip : { ...clip, start });
      continue;
    }
    const pieces = splitInto(clip, keeps, map);
    if (pieces.length === 0) continue;
    if (plan.crossfade > 0) dissolveJoins(pieces, clip, plan.crossfade);
    clips.push(...pieces);
  }

  const shift = <T extends { start: number; end: number }>(item: T): T | null => {
    const start = map(item.start);
    const end = map(item.end);
    if (end - start < 0.02) return null;
    return start === item.start && end === item.end ? item : { ...item, start, end };
  };

  return normalize({
    ...project,
    clips,
    overlays: project.overlays.map(shift).filter((o): o is Overlay => o !== null),
    captions: project.captions.map(shift).filter((c): c is Caption => c !== null),
  });
}

/** One clip as the pieces between the cuts, each placed at its new time. */
function splitInto(clip: Clip, keeps: Span[], map: (t: number) => number): Clip[] {
  const speed = Math.max(0.01, clip.speed);
  const out: Clip[] = [];
  for (const k of keeps) {
    const localFrom = k.start - clip.start;
    const localTo = k.end - clip.start;
    if (localTo - localFrom < MIN_CLIP) continue;
    const mediaA = localFrom * speed;
    const mediaB = localTo * speed;
    const first = out.length === 0;
    out.push({
      ...clip,
      // The first piece keeps the clip's id, so the selection, the inspector
      // and any undo label still point at something after the cut.
      id: first ? clip.id : uid("c"),
      start: map(k.start),
      inPoint: clip.reversed ? clip.outPoint - mediaB : clip.inPoint + mediaA,
      outPoint: clip.reversed ? clip.outPoint - mediaA : clip.inPoint + mediaB,
      transition: first ? clip.transition : null,
      fadeIn: 0,
      fadeOut: 0,
      audioFadeIn: 0,
      audioFadeOut: 0,
      keyframes: sliceKeys(clip.keyframes, localFrom, localTo),
    });
  }
  if (out.length > 0) {
    // The outer edges of the clip keep the fades the user set on it; the
    // joins in the middle get theirs from `dissolveJoins`.
    out[0].fadeIn = clip.fadeIn;
    out[0].audioFadeIn = clip.audioFadeIn;
    out[out.length - 1].fadeOut = clip.fadeOut;
    out[out.length - 1].audioFadeOut = clip.audioFadeOut;
  }
  return out;
}

/**
 * "Avoid harsh cuts": overlaps each piece with the one before it and
 * crossfades across the join.
 *
 * The material to dissolve through comes out of the pause that was just
 * removed — a piece is pulled `d` seconds earlier on the timeline and given
 * `d` more seconds of media at its head, so its end, and everything after it,
 * does not move. The audio fades are equal-power (see `graph.ts`), so two of
 * them overlapping is a constant-power crossfade and not the midpoint dip
 * that makes amateur edits sound amateur.
 */
function dissolveJoins(pieces: Clip[], original: Clip, want: number): void {
  const speed = Math.max(0.01, original.speed);
  for (let i = 1; i < pieces.length; i++) {
    const prev = pieces[i - 1];
    const cur = pieces[i];
    const lenPrev = clipDuration(prev);
    const lenCur = clipDuration(cur);
    const availableMedia = original.reversed
      ? prev.inPoint - cur.outPoint
      : cur.inPoint - prev.outPoint;
    // Half the shorter neighbour is `normalize()`'s own limit on a
    // transition; staying inside it here means it never has to re-seat the
    // clip, which on a long run of cuts would accumulate into a drift.
    const d = Math.min(want, lenPrev / 2, lenCur / 2, availableMedia / speed);
    if (d <= EPS) continue;
    cur.start = Math.max(0, cur.start - d);
    if (original.reversed) cur.outPoint += d * speed;
    else cur.inPoint -= d * speed;
    cur.transition = { kind: "crossfade", duration: d };
    cur.audioFadeIn = d;
    prev.audioFadeOut = d;
  }
}

/* ---------------------------------------------------------------------------
   Drawing
--------------------------------------------------------------------------- */

/**
 * A `buckets`-long 0..1 envelope of the clip, in timeline order, for the
 * strip the panel draws the proposed cuts on. Showing the waveform with the
 * cuts marked on it is the whole difference between "24 pauses found" and
 * knowing what the button is about to do.
 */
export function clipStrip(levels: LevelTrack, clip: Clip, buckets: number): Float32Array {
  const out = new Float32Array(Math.max(1, buckets));
  const frames = levels.peak.length;
  const from = clamp(clip.inPoint, 0, levels.duration);
  const to = clamp(clip.outPoint, from, levels.duration);
  const i0 = clamp(Math.floor(from / levels.hop), 0, frames);
  const i1 = clamp(Math.ceil(to / levels.hop), i0, frames);
  const span = i1 - i0;
  if (span <= 0) return out;
  for (let b = 0; b < out.length; b++) {
    // Reversed clips play their media backwards, so the strip has to as well
    // or the marks will not line up with what is heard.
    const t = clip.reversed ? (out.length - 1 - b) / out.length : b / out.length;
    const a = i0 + Math.floor(t * span);
    const z = Math.max(a + 1, i0 + Math.floor((t + 1 / out.length) * span));
    let hi = 0;
    for (let i = a; i < z && i < i1; i++) if (levels.peak[i] > hi) hi = levels.peak[i];
    out[b] = hi > 1 ? 1 : hi;
  }
  return out;
}
