/**
 * Frame timing, adaptive preview quality, and cooperative yielding.
 *
 * Three jobs that all come from the same place: this editor does every
 * expensive thing — decode, shade, encode — on the one thread the browser
 * also paints with. You cannot improve what you do not measure, and you
 * cannot stay smooth if you only find out you are slow when the user does.
 *
 * The non-obvious decision is the hysteresis in `adaptiveScale`. A quality
 * governor that reacts to a single slow frame oscillates: it drops to half
 * resolution, the next frame is fast *because* it is half resolution, it
 * climbs back, and the picture visibly breathes. That reads as broken in a
 * way that simply being slow does not. So the governor falls quickly after a
 * short run of over-budget frames and climbs back only after a long run of
 * comfortable ones — asymmetric on purpose.
 *
 * Everything here is free when `enabled` is false: `mark` returns on its
 * first line and no timestamps are taken. The pacer is the exception; it is
 * always live, because yielding is not diagnostics, it is the reason the UI
 * keeps painting during an export.
 */

/* ---------------------------------------------------------------------------
   Clock
--------------------------------------------------------------------------- */

const now = (): number =>
  typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();

/* ---------------------------------------------------------------------------
   Stats
--------------------------------------------------------------------------- */

/** The phases of one preview frame, in the order they happen. */
export type PerfPhase = "decode" | "render" | "present";

export type PerfStats = {
  /** Frames folded into these averages. 0 means "nothing measured yet". */
  samples: number;
  /** Frames a second, from the rolling wall-clock gap between `measure`s. */
  fps: number;
  /** Rolling mean of the whole frame, in milliseconds. */
  frame: number;
  /** Rolling means of each phase, in milliseconds. */
  decode: number;
  render: number;
  present: number;
  /** Slowest frame in the current window, in milliseconds. */
  worst: number;
  /** Frames that took more than twice the budget. */
  dropped: number;
  /** Bytes of decoded pixels the caller says it is holding right now. */
  bytesInFlight: number;
  /** Peak of the above, so a spike that has already been freed still shows. */
  peakBytes: number;
  /** Preview render scale the governor currently wants, 0..1. */
  scale: number;
  /** Consecutive measured frames over budget. Drives the governor. */
  overRun: number;
  /** Consecutive measured frames comfortably under budget. */
  underRun: number;
};

export const EMPTY_STATS: PerfStats = {
  samples: 0,
  fps: 0,
  frame: 0,
  decode: 0,
  render: 0,
  present: 0,
  worst: 0,
  dropped: 0,
  bytesInFlight: 0,
  peakBytes: 0,
  scale: 1,
  overRun: 0,
  underRun: 0,
};

/* ---------------------------------------------------------------------------
   The governor
--------------------------------------------------------------------------- */

/**
 * Scales the preview renders down through, not continuously: a continuous
 * scale means a canvas resize every frame, and resizing a WebGL drawing
 * buffer reallocates it. Five rungs covers 4K-on-a-laptop to comfortable.
 */
export const SCALE_STEPS: readonly number[] = [1, 0.85, 0.7, 0.55, 0.4];

/** A frame this much over budget counts as late. */
const LATE = 1.25;
/** A frame this far under budget counts as headroom. */
const EASY = 0.6;
/** Late frames in a row before stepping down. ~0.13 s at 60 Hz. */
const FALL_AFTER = 8;
/** Easy frames in a row before stepping up. ~1.5 s at 60 Hz. */
const RISE_AFTER = 90;

function rungOf(scale: number): number {
  let best = 0;
  let bestGap = Infinity;
  for (let i = 0; i < SCALE_STEPS.length; i++) {
    const gap = Math.abs(SCALE_STEPS[i] - scale);
    if (gap < bestGap) {
      bestGap = gap;
      best = i;
    }
  }
  return best;
}

/**
 * The preview render scale this machine can actually sustain.
 *
 * Pure: it reads the run lengths the recorder keeps rather than holding state
 * of its own, so it can be unit-tested and so two callers cannot fight over a
 * hidden governor. Returns the *current* scale unchanged unless a run is long
 * enough to justify moving, which is the whole hysteresis.
 */
export function adaptiveScale(stats: PerfStats, target = 16.7): number {
  if (stats.samples < 8) return stats.scale;
  const rung = rungOf(stats.scale);
  if (stats.overRun >= FALL_AFTER && rung < SCALE_STEPS.length - 1) {
    return SCALE_STEPS[rung + 1];
  }
  if (stats.underRun >= RISE_AFTER && rung > 0) {
    return SCALE_STEPS[rung - 1];
  }
  void target;
  return stats.scale;
}

/** One honest sentence for the UI. Empty string when there is nothing to say. */
export function describe(stats: PerfStats): string {
  if (stats.samples < 4) return "";
  if (stats.scale < 1) {
    return `Playing at ${Math.round(stats.scale * 100)}% resolution to keep up.`;
  }
  if (stats.dropped > 0 && stats.fps > 0 && stats.fps < 24) {
    return `Decoding is the bottleneck — about ${Math.round(stats.fps)} fps.`;
  }
  return `Smooth — about ${Math.round(stats.fps)} fps.`;
}

/* ---------------------------------------------------------------------------
   The recorder
--------------------------------------------------------------------------- */

/** Frames folded into the rolling mean. One second at 60 Hz. */
const WINDOW = 60;

/**
 * A sequential-phase timer.
 *
 * Usage mirrors how a preview frame is actually shaped:
 *
 *     perf.mark("decode");  await decodeEverything();
 *     perf.mark("render");  renderer.draw(...);
 *     perf.mark("present"); drawOverlays(...);
 *     const stats = perf.measure();
 *
 * Each `mark` closes the previous phase and opens the named one, so the
 * caller never has to pair begin/end calls — a pairing that goes wrong the
 * first time somebody adds an early `return` to the compose loop.
 */
export class PerfRecorder {
  enabled: boolean;

  private readonly budget: number;
  private phase: PerfPhase | null = null;
  private phaseAt = 0;
  private frameAt = 0;
  private lastMeasure = 0;

  private readonly span: Record<PerfPhase, number> = { decode: 0, render: 0, present: 0 };
  private readonly ring: number[] = [];
  private readonly rings: Record<PerfPhase, number[]> = { decode: [], render: [], present: [] };
  private gaps: number[] = [];

  private stats: PerfStats = { ...EMPTY_STATS };

  constructor(opts: { enabled?: boolean; target?: number } = {}) {
    this.enabled = opts.enabled ?? false;
    this.budget = opts.target ?? 16.7;
  }

  /** Close the running phase and open `label`. Free when disabled. */
  mark(label: PerfPhase): void {
    if (!this.enabled) return;
    const t = now();
    if (this.phase === null) {
      this.frameAt = t;
      this.span.decode = 0;
      this.span.render = 0;
      this.span.present = 0;
    } else {
      this.span[this.phase] += t - this.phaseAt;
    }
    this.phase = label;
    this.phaseAt = t;
  }

  /**
   * Close the frame and fold it into the averages. Safe to call when nothing
   * was marked — it then just returns the last stats, so a caller does not
   * need a branch for the disabled case.
   */
  measure(): PerfStats {
    if (!this.enabled || this.phase === null) return this.stats;
    const t = now();
    this.span[this.phase] += t - this.phaseAt;
    this.phase = null;

    const frame = t - this.frameAt;
    push(this.ring, frame);
    push(this.rings.decode, this.span.decode);
    push(this.rings.render, this.span.render);
    push(this.rings.present, this.span.present);

    if (this.lastMeasure > 0) push(this.gaps, t - this.lastMeasure);
    this.lastMeasure = t;

    const late = frame > this.budget * LATE;
    const easy = frame < this.budget * EASY;
    const overRun = late ? this.stats.overRun + 1 : 0;
    const underRun = easy ? this.stats.underRun + 1 : 0;
    const dropped = this.stats.dropped + (frame > this.budget * 2 ? 1 : 0);

    const gapMean = mean(this.gaps);
    const next: PerfStats = {
      samples: Math.min(this.stats.samples + 1, 1e9),
      fps: gapMean > 0 ? 1000 / gapMean : 0,
      frame: mean(this.ring),
      decode: mean(this.rings.decode),
      render: mean(this.rings.render),
      present: mean(this.rings.present),
      worst: Math.max(...this.ring),
      dropped,
      bytesInFlight: this.stats.bytesInFlight,
      peakBytes: this.stats.peakBytes,
      scale: this.stats.scale,
      overRun,
      underRun,
    };

    // Applying the governor here, rather than leaving it to the caller, means
    // the run counters can be reset the moment the scale moves — otherwise a
    // single bad patch walks the quality all the way to the floor in eight
    // more frames.
    const scale = adaptiveScale(next, this.budget);
    if (scale !== next.scale) {
      next.scale = scale;
      next.overRun = 0;
      next.underRun = 0;
    }

    this.stats = next;
    return next;
  }

  /** Latest stats without disturbing anything. */
  read(): PerfStats {
    return this.stats;
  }

  /**
   * Tell the recorder how many bytes of decoded pixels are alive right now.
   * The caller knows (frames × width × height × 2, bitmaps × w × h × 4); the
   * browser will not say, and `performance.memory` is Chrome-only and counts
   * the JS heap, which is not where video lives.
   */
  noteBytes(bytes: number): void {
    if (!this.enabled) return;
    const v = Math.max(0, bytes);
    this.stats = {
      ...this.stats,
      bytesInFlight: v,
      peakBytes: Math.max(this.stats.peakBytes, v),
    };
  }

  /** Forget the window — after a seek, a resize, or switching to a proxy. */
  reset(): void {
    this.phase = null;
    this.lastMeasure = 0;
    this.ring.length = 0;
    this.rings.decode.length = 0;
    this.rings.render.length = 0;
    this.rings.present.length = 0;
    this.gaps = [];
    this.stats = { ...EMPTY_STATS, scale: this.stats.scale };
  }
}

function push(ring: number[], v: number): void {
  ring.push(v);
  if (ring.length > WINDOW) ring.shift();
}

function mean(ring: number[]): number {
  if (ring.length === 0) return 0;
  let s = 0;
  for (const v of ring) s += v;
  return s / ring.length;
}

/* ---------------------------------------------------------------------------
   Cooperative yielding — the alternative to a worker

   The export pipeline cannot move to a Worker (see the note in the report:
   OfflineAudioContext, document.createElement and the page's loaded fonts are
   all Window-only, and captions would render with different metrics off-
   thread). So it stays on the main thread and gets out of the way politely
   instead.

   Yielding with `await Promise.resolve()` does nothing useful: a microtask
   runs before the browser gets a chance to paint. `setTimeout(0)` is clamped
   to 4 ms after five nested calls, which at 16 yields a second is most of a
   frame thrown away. A MessageChannel message is an unclamped macrotask, so
   it lets input and timers through at almost no cost — but it still does not
   *guarantee* a paint. So the pacer does both: cheap macrotask yields
   whenever the budget is spent, and a real `requestAnimationFrame` wait at a
   fixed wall-clock cadence so the progress bar is certain to advance.
--------------------------------------------------------------------------- */

type Yielder = () => Promise<void>;

function makeMacrotaskYield(): Yielder {
  const g = globalThis as { scheduler?: { yield?: () => Promise<void> } };
  const sched = g.scheduler;
  if (sched && typeof sched.yield === "function") {
    const fn = sched.yield.bind(sched);
    // `scheduler.yield` resumes ahead of other tasks, which is exactly right
    // for a render loop that wants the browser's attention and then its own
    // turn straight back.
    return () => fn().catch(() => undefined);
  }
  if (typeof MessageChannel === "function") {
    const channel = new MessageChannel();
    const waiting: (() => void)[] = [];
    channel.port1.onmessage = () => {
      waiting.shift()?.();
    };
    return () =>
      new Promise<void>((resolve) => {
        waiting.push(resolve);
        channel.port2.postMessage(0);
      });
  }
  return () => new Promise<void>((r) => setTimeout(r, 0));
}

function paintYield(): Promise<void> {
  if (typeof requestAnimationFrame !== "function") {
    return new Promise<void>((r) => setTimeout(r, 16));
  }
  return new Promise<void>((r) => {
    requestAnimationFrame(() => r());
  });
}

export type PacerOptions = {
  /** Milliseconds of work allowed between yields. */
  budget?: number;
  /** Never go longer than this without letting the browser paint. */
  paintEvery?: number;
};

/**
 * Keeps a long synchronous-ish loop from owning the thread.
 *
 * Call `await pacer.tick()` once per unit of work. It is almost always a
 * no-op; when the budget is spent it hands control back, and at a fixed
 * cadence it waits for a real animation frame so the UI is guaranteed to
 * redraw. Cheaper and more predictable than `if (i % 16 === 15) await …`,
 * because it is paced by time rather than by a frame count that means
 * something completely different for a 240p GIF and a 4K master.
 */
export class Pacer {
  private readonly budget: number;
  private readonly paintEvery: number;
  private readonly macro: Yielder;
  private since: number;
  private lastPaint: number;

  constructor(opts: PacerOptions = {}) {
    this.budget = Math.max(1, opts.budget ?? 8);
    this.paintEvery = Math.max(16, opts.paintEvery ?? 125);
    this.macro = makeMacrotaskYield();
    this.since = now();
    this.lastPaint = this.since;
  }

  /** Yield if the budget is spent. Resolves immediately otherwise. */
  async tick(): Promise<void> {
    const t = now();
    if (t - this.lastPaint >= this.paintEvery) {
      this.lastPaint = t;
      this.since = t;
      await paintYield();
      this.since = now();
      this.lastPaint = this.since;
      return;
    }
    if (t - this.since < this.budget) return;
    await this.macro();
    this.since = now();
  }

  /** Yield now, whatever the budget says. */
  async breathe(): Promise<void> {
    await this.macro();
    this.since = now();
  }

  /** Wait for a paint. Use before and after a step that cannot be interrupted. */
  async paint(): Promise<void> {
    await paintYield();
    this.since = now();
    this.lastPaint = this.since;
  }
}

/* ---------------------------------------------------------------------------
   Progress throttling
--------------------------------------------------------------------------- */

/**
 * Wrap a progress callback so it fires at most once an animation frame.
 *
 * An export calls back on every encoded frame. At 60 encoded frames a second
 * that is 60 React renders a second of a dialog with a progress bar in it,
 * which is how you get a progress bar that stutters *because* of the
 * progress reporting. The last value always wins, and `flush` guarantees the
 * final 100% is delivered even if the job finished inside a frame.
 */
export function throttleProgress<T>(
  fn: (value: T) => void,
): { report(value: T): void; flush(): void; cancel(): void } {
  let pending: { value: T } | null = null;
  let scheduled = false;
  let cancelled = false;

  const flushNow = () => {
    scheduled = false;
    if (!pending || cancelled) return;
    const { value } = pending;
    pending = null;
    fn(value);
  };

  return {
    report(value: T) {
      if (cancelled) return;
      pending = { value };
      if (scheduled) return;
      scheduled = true;
      if (typeof requestAnimationFrame === "function") requestAnimationFrame(flushNow);
      else setTimeout(flushNow, 16);
    },
    flush() {
      if (cancelled) return;
      flushNow();
    },
    cancel() {
      cancelled = true;
      pending = null;
    },
  };
}

/* ---------------------------------------------------------------------------
   Memory accounting helpers
--------------------------------------------------------------------------- */

/** Bytes a decoded frame occupies. 4:2:0 is 1.5 bpp; round up and stop guessing. */
export function frameBytes(width: number, height: number): number {
  return Math.max(0, Math.round(width)) * Math.max(0, Math.round(height)) * 2;
}

/** Bytes an `ImageBitmap` occupies. RGBA, so four a pixel. */
export function bitmapBytes(width: number, height: number): number {
  return Math.max(0, Math.round(width)) * Math.max(0, Math.round(height)) * 4;
}

/** "184 MB", for the badge. */
export function formatBytesShort(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 MB";
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 * 1024 * 1024) return `${Math.round(n / (1024 * 1024))} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}
