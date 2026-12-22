/**
 * Subtitles: parsing, writing, retiming and the small amount of typesetting
 * that separates professional burned-in captions from ragged ones.
 *
 * The non-obvious decision: the parsers are deliberately forgiving. Subtitle
 * files in the wild arrive with a BOM, CRLF line endings, commas where dots
 * belong, missing cue numbers, VTT cue settings glued to the timecode and
 * `<i>`/`{\an8}` tags inside the text. A parser that rejects any of that is
 * useless to the person who just dragged a file in, and there is no server to
 * fall back on. So we strip, coerce and keep going, and only drop a cue when
 * we genuinely cannot find two timecodes for it.
 */

import type { Caption } from "./types";
import { uid } from "./types";

/* ---------------------------------------------------------------------------
   Reading pace

   These are the numbers that decide how a pasted script gets cut into cues.
   They come from broadcast subtitling practice rather than from taste:
--------------------------------------------------------------------------- */

/** Characters a comfortable reader gets through per second. The BBC and
 *  Netflix guides both sit between 15 and 20; 16 is a safe middle. */
export const CHARS_PER_SECOND = 16;
/** Below this a cue flashes past before the eye lands on it. */
export const MIN_CUE_SECONDS = 1.2;
/** Above this a cue has been on screen long enough to be re-read and ignored. */
export const MAX_CUE_SECONDS = 6;
/** A blink of black between cues so two lines never appear to merge. */
export const CUE_GAP_SECONDS = 0.08;
/** Characters per line before a second line reads better than a long one. */
export const MAX_CHARS_PER_LINE = 42;
/** Flag anything that needs more than this to be read. */
export const READABLE_CPS_LIMIT = 21;

/* ---------------------------------------------------------------------------
   Parsing
--------------------------------------------------------------------------- */

/** Strips a BOM and normalises line endings. */
function normalise(text: string): string {
  return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

/**
 * Removes markup a renderer here cannot honour but a file may carry: HTML-ish
 * tags, ASS override blocks, and VTT voice/class spans.
 */
export function stripTags(text: string): string {
  return text
    .replace(/\{\\[^}]*\}/g, "")
    .replace(/<\/?[a-zA-Z][^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

/** `00:01:02,500`, `1:02.5`, `62.5` — anything that names a moment. */
function parseTimecode(raw: string): number | null {
  const s = raw.trim().replace(",", ".");
  const m = /^(?:(\d+):)?(?:(\d{1,2}):)?(\d{1,2}(?:\.\d+)?)$/.exec(s);
  if (!m) return null;
  const a = m[1] ? Number(m[1]) : null;
  const b = m[2] ? Number(m[2]) : null;
  const c = Number(m[3]);
  if (!Number.isFinite(c)) return null;
  if (a !== null && b !== null) return a * 3600 + b * 60 + c;
  if (a !== null) return a * 60 + c; // "1:02" is a minute and two seconds
  return c;
}

const ARROW = /-{2,}>|->|=>|→/;

/** Pulls `start --> end` out of a line, ignoring any cue settings after it. */
function parseTimingLine(line: string): { start: number; end: number } | null {
  if (!ARROW.test(line)) return null;
  const [left, rightRaw] = line.split(ARROW);
  if (rightRaw === undefined) return null;
  // Cue settings ("align:start position:10%") follow the end timecode.
  const right = rightRaw.trim().split(/\s+/)[0] ?? "";
  const start = parseTimecode(left.replace(/^\s*\d+\s+/, ""));
  const end = parseTimecode(right);
  if (start === null || end === null) return null;
  return { start, end: Math.max(end, start) };
}

/**
 * Shared by both parsers: SRT and VTT differ only in a header, a comment
 * syntax and a decimal separator, none of which affect the block structure.
 */
function parseCueBlocks(text: string): Caption[] {
  const blocks = normalise(text).split(/\n{2,}/);
  const out: Caption[] = [];
  for (const block of blocks) {
    const lines = block.split("\n").filter((l) => l.trim().length > 0);
    if (!lines.length) continue;
    const head = lines[0].trim();
    if (/^WEBVTT/i.test(head)) continue;
    if (/^(NOTE|STYLE|REGION)\b/i.test(head)) continue;

    let timingIndex = -1;
    for (let i = 0; i < Math.min(lines.length, 3); i++) {
      if (ARROW.test(lines[i])) {
        timingIndex = i;
        break;
      }
    }
    if (timingIndex < 0) continue;
    const timing = parseTimingLine(lines[timingIndex]);
    if (!timing) continue;

    const body = stripTags(lines.slice(timingIndex + 1).join("\n"));
    if (!body) continue;
    out.push({ id: uid("cap"), start: timing.start, end: timing.end, text: body });
  }
  out.sort((a, b) => a.start - b.start);
  return out;
}

export function parseSrt(text: string): Caption[] {
  return parseCueBlocks(text);
}

export function parseVtt(text: string): Caption[] {
  return parseCueBlocks(text);
}

/** Picks the right parser from the content, so the UI can accept either file. */
export function parseCaptions(text: string): Caption[] {
  return /^\uFEFF?\s*WEBVTT/i.test(text) ? parseVtt(text) : parseSrt(text);
}

/* ---------------------------------------------------------------------------
   Writing
--------------------------------------------------------------------------- */

function pad(n: number, width = 2): string {
  return String(Math.floor(n)).padStart(width, "0");
}

export function formatTimecode(t: number, decimalSeparator: "," | "." = ","): string {
  const clamped = Math.max(0, t);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = Math.floor(clamped % 60);
  const ms = Math.round((clamped - Math.floor(clamped)) * 1000);
  // Rounding 999.6 ms up must not produce ":60.000".
  const carry = ms === 1000;
  const base = carry ? formatTimecode(Math.floor(clamped) + 1, decimalSeparator) : null;
  if (base) return base.replace(/[,.]\d{3}$/, `${decimalSeparator}000`);
  return `${pad(h)}:${pad(m)}:${pad(s)}${decimalSeparator}${pad(ms, 3)}`;
}

export function toSrt(captions: Caption[]): string {
  const sorted = [...captions].sort((a, b) => a.start - b.start);
  return (
    sorted
      .map((c, i) =>
        [
          String(i + 1),
          `${formatTimecode(c.start, ",")} --> ${formatTimecode(c.end, ",")}`,
          c.text,
        ].join("\n"),
      )
      .join("\n\n") + "\n"
  );
}

export function toVtt(captions: Caption[]): string {
  const sorted = [...captions].sort((a, b) => a.start - b.start);
  const body = sorted
    .map((c) => `${formatTimecode(c.start, ".")} --> ${formatTimecode(c.end, ".")}\n${c.text}`)
    .join("\n\n");
  return `WEBVTT\n\n${body}\n`;
}

/* ---------------------------------------------------------------------------
   Editing — every function returns a new array and never mutates its input,
   so the history stack can keep the old one.
--------------------------------------------------------------------------- */

export function shiftCaptions(captions: Caption[], delta: number): Caption[] {
  return captions.map((c) => ({
    ...c,
    start: Math.max(0, c.start + delta),
    end: Math.max(0, c.end + delta),
  }));
}

/**
 * Rescales every timecode, for when a clip's speed changes. `factor` is the
 * new duration over the old one, so a 2× speed-up is `0.5`.
 */
export function retimeCaptions(captions: Caption[], factor: number): Caption[] {
  const f = factor > 0 ? factor : 1;
  return captions.map((c) => ({ ...c, start: c.start * f, end: c.end * f }));
}

/** Joins two or more cues into one, keeping the outer timings. */
export function mergeCaptions(captions: Caption[], ids: string[]): Caption[] {
  const picked = captions.filter((c) => ids.includes(c.id)).sort((a, b) => a.start - b.start);
  if (picked.length < 2) return captions;
  const merged: Caption = {
    id: picked[0].id,
    start: picked[0].start,
    end: Math.max(...picked.map((c) => c.end)),
    text: picked.map((c) => c.text.trim()).join(" "),
  };
  const out: Caption[] = [];
  let placed = false;
  for (const c of captions) {
    if (!ids.includes(c.id)) out.push(c);
    else if (!placed) {
      out.push(merged);
      placed = true;
    }
  }
  return out;
}

/**
 * Splits one cue in two at a character offset, dividing the time in the same
 * proportion as the text — which is what makes the halves read at one pace.
 */
export function splitCaption(c: Caption, atChar: number): [Caption, Caption] {
  const chars = Array.from(c.text);
  const at = Math.max(1, Math.min(chars.length - 1, Math.floor(atChar)));
  const head = chars.slice(0, at).join("").trimEnd();
  const tail = chars.slice(at).join("").trimStart();
  const span = Math.max(0.001, c.end - c.start);
  const ratio = head.length / Math.max(1, head.length + tail.length);
  const mid = c.start + span * ratio;
  return [
    { ...c, end: mid, text: head || c.text },
    { id: uid("cap"), start: mid, end: c.end, text: tail || c.text },
  ];
}

/**
 * Sorts, then pulls back any cue that starts before the previous one ended,
 * leaving `CUE_GAP_SECONDS` between them. A cue squeezed to nothing is given
 * the gap as its length rather than dropped — losing a line silently is worse
 * than showing it briefly.
 */
export function fixOverlaps(captions: Caption[]): Caption[] {
  const sorted = [...captions].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: Caption[] = [];
  let prevEnd = -Infinity;
  for (const c of sorted) {
    const start = Math.max(c.start, prevEnd === -Infinity ? c.start : prevEnd + CUE_GAP_SECONDS);
    const end = Math.max(c.end, start + CUE_GAP_SECONDS);
    out.push({ ...c, start, end });
    prevEnd = end;
  }
  return out;
}

/* ---------------------------------------------------------------------------
   Typesetting
--------------------------------------------------------------------------- */

/**
 * Breaks a cue into at most two lines on word boundaries, balanced so the two
 * are as close in length as possible. Ragged subtitles are almost always a
 * greedy first-fit break; balancing is the whole difference.
 */
export function autoBreak(text: string, maxChars: number = MAX_CHARS_PER_LINE): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [""];
  if (clean.length <= maxChars) return [clean];

  const words = clean.split(" ");
  if (words.length < 2) return [clean];

  let best: [string, string] | null = null;
  let bestScore = Infinity;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(" ");
    const b = words.slice(i).join(" ");
    // Imbalance first; overflow past maxChars is weighted hard so a balanced
    // but too-wide break never beats a slightly uneven one that fits.
    const over = Math.max(0, a.length - maxChars) + Math.max(0, b.length - maxChars);
    const score = Math.abs(a.length - b.length) + over * 10;
    if (score < bestScore) {
      bestScore = score;
      best = [a, b];
    }
  }
  return best ? [best[0], best[1]] : [clean];
}

/* ---------------------------------------------------------------------------
   From a script
--------------------------------------------------------------------------- */

export type TranscriptOpts = {
  /** Where the first cue starts, in timeline seconds. */
  offset?: number;
  charsPerSecond?: number;
  minCue?: number;
  maxCue?: number;
  maxChars?: number;
  /** Stretch or squeeze the result to fill exactly `duration`. */
  fit?: boolean;
};

/**
 * Turns a pasted block of prose into timed cues. Sentences are preferred as
 * break points, then clauses, then word count — so a script that was written
 * to be spoken keeps its phrasing instead of being chopped every N words.
 *
 * `duration` is the length the captions should cover. When `fit` is on (the
 * default) the estimated timings are scaled so the last cue lands on it.
 */
export function captionsFromTranscript(
  text: string,
  duration: number,
  opts: TranscriptOpts = {},
): Caption[] {
  const cps = opts.charsPerSecond ?? CHARS_PER_SECOND;
  const minCue = opts.minCue ?? MIN_CUE_SECONDS;
  const maxCue = opts.maxCue ?? MAX_CUE_SECONDS;
  const maxChars = opts.maxChars ?? MAX_CHARS_PER_LINE;
  const offset = opts.offset ?? 0;
  const fit = opts.fit ?? true;

  const chunks = chunkTranscript(text, maxChars * 2);
  if (!chunks.length) return [];

  // First pass: how long each chunk wants to be at the reading pace.
  const wants = chunks.map((c) =>
    Math.min(maxCue, Math.max(minCue, c.length / Math.max(1, cps))),
  );
  const total = wants.reduce((a, b) => a + b, 0) + CUE_GAP_SECONDS * (chunks.length - 1);
  const span = Math.max(0, duration - offset);
  const scale = fit && span > 0 && total > 0 ? span / total : 1;

  const out: Caption[] = [];
  let cursor = offset;
  for (let i = 0; i < chunks.length; i++) {
    // Scaling up to fill the duration must never leave a cue on screen past
    // the readable maximum; the slack goes into the gaps instead.
    const len = Math.max(0.2, Math.min(maxCue, wants[i] * scale));
    out.push({ id: uid("cap"), start: cursor, end: cursor + len, text: chunks[i] });
    cursor += len + CUE_GAP_SECONDS * scale;
  }
  return out;
}

/** Splits prose into cue-sized pieces, preferring sentence ends. */
function chunkTranscript(text: string, target: number): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const sentences = clean.match(/[^.!?…]+[.!?…]+["')\]]*\s*|[^.!?…]+$/g) ?? [clean];

  const out: string[] = [];
  let buf = "";
  const flush = () => {
    const s = buf.trim();
    if (s) out.push(s);
    buf = "";
  };

  for (const raw of sentences) {
    const sentence = raw.trim();
    if (!sentence) continue;
    if (buf && buf.length + 1 + sentence.length > target) flush();
    if (sentence.length <= target) {
      buf = buf ? `${buf} ${sentence}` : sentence;
      if (buf.length >= target * 0.7) flush();
      continue;
    }
    flush();
    // A sentence longer than a cue: break at clauses, then at word count.
    for (const clause of splitLong(sentence, target)) out.push(clause);
  }
  flush();
  return out;
}

/** Splits after clause punctuation. Written by hand because regex lookbehind
 *  is still missing on older Safari, and there is no polyfill to reach for. */
function clauseParts(s: string): string[] {
  const out: string[] = [];
  let buf = "";
  for (let i = 0; i < s.length; i++) {
    buf += s[i];
    const next = s[i + 1] ?? "";
    if (/[,;:\u2014\u2013]/.test(s[i]) && /\s/.test(next)) {
      out.push(buf);
      buf = "";
      while (i + 1 < s.length && /\s/.test(s[i + 1])) i++;
    }
  }
  if (buf.trim()) out.push(buf);
  return out;
}

function splitLong(sentence: string, target: number): string[] {
  const parts: string[] = [];
  let buf = "";
  for (const piece of clauseParts(sentence)) {
    if (buf && buf.length + 1 + piece.length > target) {
      parts.push(buf.trim());
      buf = piece;
    } else buf = buf ? `${buf} ${piece}` : piece;
  }
  if (buf.trim()) parts.push(buf.trim());

  const out: string[] = [];
  for (const part of parts) {
    if (part.length <= target) {
      out.push(part);
      continue;
    }
    const words = part.split(" ");
    let line = "";
    for (const wd of words) {
      if (line && line.length + 1 + wd.length > target) {
        out.push(line);
        line = wd;
      } else line = line ? `${line} ${wd}` : wd;
    }
    if (line) out.push(line);
  }
  return out;
}

/* ---------------------------------------------------------------------------
   Inspection
--------------------------------------------------------------------------- */

export type CaptionProblem = {
  id: string;
  kind: "fast" | "short" | "long" | "overlap" | "wide" | "empty";
  message: string;
};

export type CaptionStats = {
  count: number;
  /** Seconds of screen time covered by cues, overlaps counted once. */
  totalDuration: number;
  /** The cue that stays up longest, and for how long. */
  longest: { caption: Caption; duration: number } | null;
  /** Characters per second across the whole set. */
  averageCps: number;
  problems: CaptionProblem[];
};

/** Everything the UI needs to put a warning dot next to a bad cue. */
export function captionStats(captions: Caption[]): CaptionStats {
  const sorted = [...captions].sort((a, b) => a.start - b.start);
  const problems: CaptionProblem[] = [];
  let covered = 0;
  let chars = 0;
  let longest: { caption: Caption; duration: number } | null = null;
  let prevEnd = -Infinity;
  let prev: Caption | null = null;

  for (const c of sorted) {
    const dur = Math.max(0, c.end - c.start);
    const text = c.text.replace(/\s+/g, " ").trim();
    chars += text.length;
    covered += Math.max(0, c.end - Math.max(c.start, prevEnd === -Infinity ? c.start : prevEnd));
    if (!longest || dur > longest.duration) longest = { caption: c, duration: dur };

    if (!text) problems.push({ id: c.id, kind: "empty", message: "Empty cue" });
    const cps = dur > 0 ? text.length / dur : Infinity;
    if (text && cps > READABLE_CPS_LIMIT) {
      problems.push({
        id: c.id,
        kind: "fast",
        message: `${cps.toFixed(0)} characters/second — too fast to read`,
      });
    }
    if (dur > 0 && dur < MIN_CUE_SECONDS) {
      problems.push({ id: c.id, kind: "short", message: `On screen only ${dur.toFixed(1)}s` });
    }
    if (dur > MAX_CUE_SECONDS) {
      problems.push({ id: c.id, kind: "long", message: `On screen ${dur.toFixed(1)}s` });
    }
    if (autoBreak(text).some((l) => l.length > MAX_CHARS_PER_LINE)) {
      problems.push({ id: c.id, kind: "wide", message: "Line is too long to fit" });
    }
    if (prev && c.start < prevEnd - 0.001) {
      problems.push({ id: c.id, kind: "overlap", message: `Overlaps "${shortText(prev)}"` });
    }
    prevEnd = Math.max(prevEnd, c.end);
    prev = c;
  }

  return {
    count: sorted.length,
    totalDuration: covered,
    longest,
    averageCps: covered > 0 ? chars / covered : 0,
    problems,
  };
}

function shortText(c: Caption): string {
  const s = c.text.replace(/\s+/g, " ").trim();
  return s.length > 24 ? `${s.slice(0, 24)}…` : s;
}
