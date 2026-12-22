/**
 * Per-clip audio processing.
 *
 * One function builds the node chain, and both the realtime preview and the
 * offline mixdown call it, because the only way to guarantee that the export
 * sounds like the preview is for there to be a single description of the
 * chain. `BaseAudioContext` is the parameter type precisely so an
 * `OfflineAudioContext` and an `AudioContext` are interchangeable here.
 *
 * Fades are equal-power (sin/cos), not linear. Two linear ramps crossing at
 * their midpoints sum to 0.5 of the original amplitude, which is the audible
 * dip in the middle of a crossfade that makes amateur edits sound amateur;
 * sin/cos ramps sum to constant power and the dip disappears.
 *
 * Signal order: EQ -> compressor -> pan -> gain/fades. EQ before compression
 * so the compressor reacts to the sound you actually chose, and the fades last
 * so a fade to silence is really silent whatever the compressor is doing.
 */
import { clamp } from "./util";

export { denoiseBuffer, normalizeBuffer, timeStretch, resampleBuffer } from "./dsp";
export type { StretchOptions } from "./dsp";

export type CompressorFx = {
  enabled: boolean;
  /** dBFS, -100..0. */
  threshold: number;
  /** 1..20. */
  ratio: number;
  /** Seconds. */
  attack: number;
  /** Seconds. */
  release: number;
};

export type AudioFx = {
  /** Linear, 0..4. */
  gain: number;
  /** Seconds at the head and tail of the clip. */
  fadeIn: number;
  fadeOut: number;
  /** -1 hard left .. 1 hard right. */
  pan: number;
  /** Shelf/peak gains in dB, -24..24, neutral at 0. */
  eq: { low: number; mid: number; high: number };
  compressor: CompressorFx | null;
  /** 0..1 spectral denoise strength. Applied to the buffer, not the graph. */
  denoise: number;
  /** Normalise the clip to the project target before it is scheduled. */
  normalize: boolean;
  /** When speed != 1, keep the pitch (WSOLA) instead of resampling. */
  pitchPreserved: boolean;
};

export const NEUTRAL_FX: AudioFx = {
  gain: 1,
  fadeIn: 0,
  fadeOut: 0,
  pan: 0,
  eq: { low: 0, mid: 0, high: 0 },
  compressor: null,
  denoise: 0,
  normalize: false,
  pitchPreserved: true,
};

/** Crossover points for the three-band EQ, in Hz. */
export const EQ_LOW_HZ = 250;
export const EQ_MID_HZ = 1400;
export const EQ_HIGH_HZ = 4500;

export const DEFAULT_COMPRESSOR: CompressorFx = {
  enabled: true,
  threshold: -24,
  ratio: 4,
  attack: 0.003,
  release: 0.25,
};

/** Samples in a fade curve. 128 is inaudibly smooth and costs nothing. */
const CURVE_STEPS = 128;

function equalPowerCurve(level: number, rising: boolean): Float32Array {
  const c = new Float32Array(CURVE_STEPS);
  for (let i = 0; i < CURVE_STEPS; i++) {
    const x = i / (CURVE_STEPS - 1);
    const shape = rising
      ? Math.sin((x * Math.PI) / 2)
      : Math.cos((x * Math.PI) / 2);
    c[i] = level * shape;
  }
  return c;
}

/**
 * Schedules the clip's fades on `gain`, scaled by whatever level the node is
 * already set to, so the caller sets the clip volume once and the fades
 * respect it. Fades longer than the clip are shrunk proportionally rather
 * than being allowed to overlap, which the Web Audio spec forbids.
 */
export function applyFades(
  gain: GainNode,
  when: number,
  duration: number,
  fadeIn: number,
  fadeOut: number,
): void {
  const level = gain.gain.value;
  const start = Math.max(when, gain.context.currentTime);
  const len = Math.max(0, duration - (start - when));
  if (len <= 0) return;

  let inLen = Math.max(0, Math.min(fadeIn, len));
  let outLen = Math.max(0, Math.min(fadeOut, len));
  if (inLen + outLen > len) {
    const k = len / (inLen + outLen);
    inLen *= k;
    outLen *= k;
  }

  const p = gain.gain;
  p.cancelScheduledValues(start);
  if (inLen > 0) {
    p.setValueCurveAtTime(equalPowerCurve(level, true), start, inLen);
  } else {
    p.setValueAtTime(level, start);
  }
  if (outLen > 0) {
    const outAt = start + len - outLen;
    p.setValueAtTime(level, Math.max(outAt, start + inLen));
    p.setValueCurveAtTime(equalPowerCurve(level, false), outAt, outLen);
  }
}

function shelf(
  ctx: BaseAudioContext,
  type: BiquadFilterType,
  hz: number,
  db: number,
  q: number,
): BiquadFilterNode {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = hz;
  f.gain.value = clamp(db, -24, 24);
  f.Q.value = q;
  return f;
}

/**
 * Wires `source` through the clip's effects into `destination` and starts it.
 *
 * `startAt` is a context time, `duration` the length to play in context
 * seconds. The source's own in-point and playbackRate are the caller's job —
 * the mixdown sets them, because only it knows the clip's media times.
 *
 * `denoise`, `normalize` and `pitchPreserved` are deliberately not handled
 * here: they rewrite samples, so they are applied to the AudioBuffer before
 * it reaches the source node (see `dsp.ts`). They live on AudioFx so that one
 * object still describes the whole clip.
 */
export function buildClipGraph(
  ctx: BaseAudioContext,
  source: AudioBufferSourceNode,
  fx: AudioFx,
  destination: AudioNode,
  startAt: number,
  duration: number,
): void {
  const nodes: AudioNode[] = [];

  if (fx.eq.low !== 0) {
    nodes.push(shelf(ctx, "lowshelf", EQ_LOW_HZ, fx.eq.low, 0.707));
  }
  if (fx.eq.mid !== 0) {
    nodes.push(shelf(ctx, "peaking", EQ_MID_HZ, fx.eq.mid, 0.9));
  }
  if (fx.eq.high !== 0) {
    nodes.push(shelf(ctx, "highshelf", EQ_HIGH_HZ, fx.eq.high, 0.707));
  }

  const comp = fx.compressor;
  if (comp && comp.enabled) {
    const c = ctx.createDynamicsCompressor();
    c.threshold.value = clamp(comp.threshold, -100, 0);
    c.ratio.value = clamp(comp.ratio, 1, 20);
    c.attack.value = clamp(comp.attack, 0, 1);
    c.release.value = clamp(comp.release, 0, 1);
    c.knee.value = 6;
    nodes.push(c);
  }

  if (fx.pan !== 0) {
    // StereoPannerNode is everywhere current, but Safari shipped late enough
    // that a graph which assumes it can go silent on an old build.
    if (typeof ctx.createStereoPanner === "function") {
      const p = ctx.createStereoPanner();
      p.pan.value = clamp(fx.pan, -1, 1);
      nodes.push(p);
    } else if (typeof ctx.createPanner === "function") {
      const p = ctx.createPanner();
      p.panningModel = "equalpower";
      const a = (clamp(fx.pan, -1, 1) * Math.PI) / 2;
      p.positionX.value = Math.sin(a);
      p.positionY.value = 0;
      p.positionZ.value = -Math.cos(a);
      nodes.push(p);
    }
  }

  const gain = ctx.createGain();
  gain.gain.value = clamp(fx.gain, 0, 8);
  nodes.push(gain);

  let head: AudioNode = source;
  for (const n of nodes) {
    head.connect(n);
    head = n;
  }
  head.connect(destination);

  applyFades(gain, startAt, duration, fx.fadeIn, fx.fadeOut);
}

/** Convenience: the fx for a clip that only has a volume and fades set. */
export function fxFrom(patch: Partial<AudioFx>): AudioFx {
  return {
    ...NEUTRAL_FX,
    ...patch,
    eq: { ...NEUTRAL_FX.eq, ...(patch.eq ?? {}) },
    compressor: patch.compressor ? { ...patch.compressor } : null,
  };
}
