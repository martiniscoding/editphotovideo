/**
 * A cache of composited preview frames.
 *
 * Scrubbing back and forth over the same graded, overlaid five seconds
 * re-decodes and re-shades every one of those frames, every time. Nothing
 * about them changed. This module keeps the finished picture as an
 * `ImageBitmap` so the second pass over a stretch is a texture upload instead
 * of a decode, a LUT and a stack of shader passes.
 *
 * The one decision worth explaining is that the key *is* the invalidation.
 * The key is a hash of everything that affects the picture at that instant —
 * which clips are live, their resolved crop, transform, colour, LUT, opacity
 * and blend, the overlays and caption live then, and the preview size — and
 * nothing else. So a stale entry can never be served: change a clip's
 * exposure and the key for every frame of that clip changes, and those frames
 * simply miss. `invalidate` therefore exists only to *reclaim the memory* the
 * now-unreachable entries are sitting on, not to protect correctness. That is
 * why it can afford to be precise: dropping only the frames that mention the
 * clip the user just touched leaves the rest of the timeline cached, and
 * getting it slightly wrong costs bytes, never a wrong frame on screen.
 *
 * Budgeting is in bytes, not entries, for the same reason `frames.ts` does
 * it: fifty 4K bitmaps is three gigabytes and fifty 360p bitmaps is nothing.
 */

import { NEUTRAL_COLOR, NEUTRAL_TRANSFORM, type Clip, type Project } from "./types";
import { resolveClipAt } from "./timeline.keyframes";
import { clipDuration, clipEnd, clipMediaTime } from "./types";
import type { RenderLayer } from "./gl/renderer";

/* ---------------------------------------------------------------------------
   Hashing

   A 32-bit FNV-1a over the numbers that matter, not `JSON.stringify` of the
   project. This runs once per frame on the scrub path, so it has to cost
   microseconds; stringifying a project with a 4096-entry LUT in it does not.
   Floats are rounded to a fixed grid first so that 0.30000000000000004 and
   0.3 agree — otherwise a slider that round-trips through a number input
   would silently poison every entry it touched.
--------------------------------------------------------------------------- */

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

class Hasher {
  private h = FNV_OFFSET;

  /** Mix a 32-bit integer, byte by byte. */
  int(n: number): void {
    let v = n | 0;
    for (let i = 0; i < 4; i++) {
      this.h = Math.imul(this.h ^ (v & 0xff), FNV_PRIME);
      v >>>= 8;
    }
  }

  /** Mix a float at a fixed precision. `p` is the reciprocal of the grid. */
  num(n: number, p = 1000): void {
    this.int(Number.isFinite(n) ? Math.round(n * p) : 0);
  }

  bool(b: boolean): void {
    this.h = Math.imul(this.h ^ (b ? 1 : 2), FNV_PRIME);
  }

  str(s: string): void {
    for (let i = 0; i < s.length; i++) {
      this.h = Math.imul(this.h ^ s.charCodeAt(i), FNV_PRIME);
    }
    this.h = Math.imul(this.h ^ 0xff, FNV_PRIME);
  }

  get value(): string {
    return (this.h >>> 0).toString(36);
  }
}

/** Fixed order, so the hash does not depend on object key order. */
const COLOR_KEYS = Object.keys(NEUTRAL_COLOR) as (keyof typeof NEUTRAL_COLOR)[];
const TRANSFORM_KEYS = Object.keys(NEUTRAL_TRANSFORM) as (keyof typeof NEUTRAL_TRANSFORM)[];

/** Opacity after the clip's own fade handles — the preview applies these too. */
function fadedOpacity(c: Clip, t: number, base: number): number {
  const d = clipDuration(c);
  const local = t - c.start;
  let o = base;
  if (c.fadeIn > 0 && local < c.fadeIn) o *= Math.max(0, local / c.fadeIn);
  if (c.fadeOut > 0 && local > d - c.fadeOut) o *= Math.max(0, (d - local) / c.fadeOut);
  return Math.max(0, Math.min(1, o));
}

function hashClip(h: Hasher, p: Project, c: Clip, t: number, cropOpen: boolean): void {
  h.str(c.id);
  h.str(c.assetId);
  // The media time decides which decoded frame appears, so it is part of the
  // picture even though nothing about the clip's look changed.
  h.num(clipMediaTime(c, t), 10000);
  h.bool(cropOpen);

  const r = resolveClipAt(c, t - c.start);
  if (!cropOpen) {
    const crop = r.crop;
    if (crop) {
      h.num(crop.x, 10000);
      h.num(crop.y, 10000);
      h.num(crop.w, 10000);
      h.num(crop.h, 10000);
    } else {
      h.int(-1);
    }
    for (const k of TRANSFORM_KEYS) {
      const v = r.transform[k];
      if (typeof v === "boolean") h.bool(v);
      else h.num(v, 10000);
    }
  }
  for (const k of COLOR_KEYS) h.num(r.color[k], 100);

  h.str(c.lutId ?? "-");
  h.num(c.lutStrength, 1000);
  if (c.lutId) {
    const lut = p.luts.find((l) => l.id === c.lutId);
    // LUT tables are immutable once imported, so their size and length
    // identify them; hashing 12k floats a frame would defeat the point.
    if (lut) {
      h.int(lut.size);
      h.int(lut.data.length);
    }
  }

  h.num(fadedOpacity(c, t, r.opacity), 1000);
  h.str(c.blend);
  if (c.transition && c.transition.kind !== "none" && c.transition.duration > 0) {
    h.str(c.transition.kind);
    h.num(Math.max(0, Math.min(1, (t - c.start) / c.transition.duration)), 1000);
  } else {
    h.int(0);
  }

  const track = p.tracks.findIndex((tr) => tr.id === c.trackId);
  h.int(track);
}

/** Mix an overlay's own fields without sorting keys every frame. */
function hashOverlay(h: Hasher, o: Record<string, unknown>): void {
  for (const k of Object.keys(o)) {
    h.str(k);
    const v = o[k];
    if (typeof v === "number") h.num(v, 10000);
    else if (typeof v === "boolean") h.bool(v);
    else if (typeof v === "string") h.str(v);
    else if (v === null || v === undefined) h.int(0);
    else h.int(1);
  }
}

/* ---------------------------------------------------------------------------
   The key
--------------------------------------------------------------------------- */

/**
 * The cache key for the picture at `t`.
 *
 * `extra` is for state that lives in the UI rather than the document — the
 * preview passes the id of the clip whose crop tool is open, because that
 * changes what is drawn without changing the project.
 *
 * The key carries the contributing clip and overlay ids in clear text, before
 * the hash, so `invalidate` can be precise without the cache keeping a second
 * index in step with the first.
 */
export function hashFrame(
  project: Project,
  t: number,
  size: { w: number; h: number },
  extra?: { cropClipId?: string | null; scale?: number },
): string {
  const fps = project.frameRate > 0 ? project.frameRate : 30;
  const frame = Math.round(t * fps);
  const qt = frame / fps;
  const cropId = extra?.cropClipId ?? null;

  const clipIds: string[] = [];
  const overlayIds: string[] = [];
  const h = new Hasher();

  h.int(Math.round(size.w));
  h.int(Math.round(size.h));
  h.num(extra?.scale ?? 1, 1000);
  h.str(project.background);
  h.int(frame);

  // Bottom track first, exactly as the preview paints them: the order is part
  // of the picture when blend modes are in play.
  const live = project.clips
    .filter((c) => {
      if (c.hidden) return false;
      const track = project.tracks.find((tr) => tr.id === c.trackId);
      if (!track || track.kind !== "video" || track.hidden) return false;
      return qt >= c.start - 1e-6 && qt < clipEnd(c);
    })
    .sort(
      (a, b) =>
        project.tracks.findIndex((tr) => tr.id === a.trackId) -
        project.tracks.findIndex((tr) => tr.id === b.trackId),
    );
  for (const c of live) {
    clipIds.push(c.id);
    hashClip(h, project, c, qt, cropId === c.id);
  }

  for (const o of project.overlays) {
    if (o.hidden || qt < o.start - 1e-6 || qt >= o.end) continue;
    overlayIds.push(o.id);
    hashOverlay(h, o as unknown as Record<string, unknown>);
  }

  const caption = project.captions.find((c) => qt >= c.start - 1e-6 && qt < c.end);
  if (caption) {
    h.str(caption.id);
    h.str(caption.text);
    hashOverlay(h, project.captionStyle as unknown as Record<string, unknown>);
  }

  return `${frame}|${clipIds.join(",")}|${overlayIds.join(",")}|${h.value}`;
}

/* ---------------------------------------------------------------------------
   Entries
--------------------------------------------------------------------------- */

export type EntryInfo = {
  key: string;
  /** Frame index on the project's grid. */
  frame: number;
  clipIds: readonly string[];
  overlayIds: readonly string[];
  bytes: number;
};

type Entry = EntryInfo & { bitmap: ImageBitmap };

function parse(key: string, bitmap: ImageBitmap): Entry {
  const parts = key.split("|");
  const frame = Number.parseInt(parts[0] ?? "0", 10);
  const clips = parts[1] ? parts[1].split(",") : [];
  const overlays = parts[2] ? parts[2].split(",") : [];
  return {
    key,
    frame: Number.isFinite(frame) ? frame : 0,
    clipIds: clips,
    overlayIds: overlays,
    bytes: Math.max(1, bitmap.width * bitmap.height * 4),
    bitmap,
  };
}

export type CacheStats = {
  entries: number;
  bytes: number;
  budget: number;
  hits: number;
  misses: number;
  /** 0..1 over the lifetime of the cache. */
  hitRate: number;
  evictions: number;
};

/** Entries most recently handed out, which the caller may still be drawing. */
const PIN_COUNT = 2;

/* ---------------------------------------------------------------------------
   The cache
--------------------------------------------------------------------------- */

export class RenderCache {
  private readonly map = new Map<string, Entry>();
  private readonly budget: number;
  private bytes = 0;
  private hits = 0;
  private misses = 0;
  private evictions = 0;
  private pinned: string[] = [];

  /** 96 MB is about fifty frames of a 900px preview — a few seconds of scrub. */
  constructor(budgetBytes = 96 * 1024 * 1024) {
    this.budget = Math.max(4 * 1024 * 1024, budgetBytes);
  }

  get(key: string): ImageBitmap | null {
    const e = this.map.get(key);
    if (!e) {
      this.misses++;
      return null;
    }
    this.hits++;
    // Re-insert: insertion order is LRU order.
    this.map.delete(key);
    this.map.set(key, e);
    this.pin(key);
    return e.bitmap;
  }

  /**
   * Store a frame and return the bitmap that is now canonical for the key.
   *
   * A duplicate closes the *incoming* bitmap and keeps the resident, the same
   * way `frames.ts` does: the resident may be on screen this very tick, and
   * closing a bitmap out from under the renderer is a black flash.
   */
  put(key: string, bitmap: ImageBitmap): ImageBitmap {
    const existing = this.map.get(key);
    if (existing) {
      if (existing.bitmap !== bitmap) bitmap.close();
      this.map.delete(key);
      this.map.set(key, existing);
      return existing.bitmap;
    }
    const entry = parse(key, bitmap);
    this.map.set(key, entry);
    this.bytes += entry.bytes;
    this.pin(key);
    this.evict();
    return bitmap;
  }

  /** Drop every entry the predicate accepts. Returns how many went. */
  invalidate(predicate: (e: EntryInfo) => boolean): number {
    let dropped = 0;
    for (const [k, e] of [...this.map]) {
      if (!predicate(e)) continue;
      this.map.delete(k);
      this.bytes -= e.bytes;
      e.bitmap.close();
      dropped++;
    }
    this.pinned = this.pinned.filter((k) => this.map.has(k));
    return dropped;
  }

  /**
   * Reclaim only the frames these clips appear in.
   *
   * This is the precise part: nudging one clip's exposure leaves every frame
   * on the other side of the cut cached, so a scrub across a long timeline
   * after a small grade is still a cache hit everywhere but the clip you
   * touched.
   */
  invalidateClips(ids: Iterable<string>): number {
    const set = new Set(ids);
    if (set.size === 0) return 0;
    return this.invalidate((e) => e.clipIds.some((id) => set.has(id)));
  }

  invalidateOverlays(ids: Iterable<string>): number {
    const set = new Set(ids);
    if (set.size === 0) return 0;
    return this.invalidate((e) => e.overlayIds.some((id) => set.has(id)));
  }

  /** Reclaim a time range, in project frames — used after a ripple or a trim. */
  invalidateRange(fromFrame: number, toFrame: number): number {
    return this.invalidate((e) => e.frame >= fromFrame && e.frame <= toFrame);
  }

  clear(): void {
    for (const e of this.map.values()) e.bitmap.close();
    this.map.clear();
    this.pinned = [];
    this.bytes = 0;
  }

  stats(): CacheStats {
    const looks = this.hits + this.misses;
    return {
      entries: this.map.size,
      bytes: this.bytes,
      budget: this.budget,
      hits: this.hits,
      misses: this.misses,
      hitRate: looks > 0 ? this.hits / looks : 0,
      evictions: this.evictions,
    };
  }

  private pin(key: string): void {
    this.pinned = this.pinned.filter((k) => k !== key);
    this.pinned.push(key);
    while (this.pinned.length > PIN_COUNT) this.pinned.shift();
  }

  private evict(): void {
    if (this.bytes <= this.budget) return;
    for (const [k, e] of this.map) {
      if (this.bytes <= this.budget) break;
      if (this.pinned.includes(k)) continue;
      this.map.delete(k);
      this.bytes -= e.bytes;
      e.bitmap.close();
      this.evictions++;
    }
  }
}

/* ---------------------------------------------------------------------------
   Helpers for the caller
--------------------------------------------------------------------------- */

/**
 * Grab what was just composited. Returns null rather than throwing when the
 * browser has no `createImageBitmap` or the canvas is in a bad state — a
 * cache that cannot fill is slow, not broken.
 */
export async function captureFrame(
  canvas: HTMLCanvasElement | OffscreenCanvas,
): Promise<ImageBitmap | null> {
  if (typeof createImageBitmap !== "function") return null;
  try {
    return await createImageBitmap(canvas as ImageBitmapSource);
  } catch {
    return null;
  }
}

/**
 * A cached picture as a layer the existing renderer can draw with no shading:
 * neutral colour, no crop, no LUT, full opacity. This is what makes a hit
 * cheap — the frame goes straight back out as a texture.
 */
export function blitLayer(bitmap: ImageBitmap): RenderLayer {
  return {
    texture: bitmap,
    crop: null,
    transform: NEUTRAL_TRANSFORM,
    color: NEUTRAL_COLOR,
    lut: null,
    opacity: 1,
    blend: "normal",
    transition: null,
  };
}
