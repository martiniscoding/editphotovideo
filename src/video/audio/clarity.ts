/**
 * "Make the voice clear" — one composed speech chain.
 *
 * The editor already has an EQ, a compressor, a denoiser and a BS.1770 meter,
 * each behind its own control. Someone who says "make the audio better" does
 * not want five more sliders; they want the five decisions a person who knows
 * audio would make. This file makes them, once, in one function that both the
 * preview and the export reach through `prepareSegment` in `mix.ts`.
 *
 * The chain, in order, and why:
 *
 *   1. High-pass at 80 Hz (12 dB/oct). Below that there is no voice, only
 *      desk thumps, traffic and the air-conditioning. Removing it first means
 *      everything after it reacts to the voice rather than to the rumble —
 *      which is also why the compressor's detector is fed the high-passed
 *      signal and not the raw one.
 *   2. A 2 dB dip at 300 Hz. This is the "boxy" band of a voice recorded in a
 *      small room; a gentle cut buys more perceived clarity than any boost.
 *   3. A 3 dB lift at 3.2 kHz. Consonant definition lives here, and it is what
 *      makes speech intelligible at low volume — which is how most of this
 *      gets watched.
 *   4. De-ess, *only if needed*. Steps 2 and 3 make sibilance worse, so this
 *      has to follow them. The threshold is measured from the recording's own
 *      5.5 kHz-and-up band, and the stage scales to nothing when that band is
 *      already quiet: a dull recording is not de-essed.
 *   5. Compress, 3:1 with a 6 dB soft knee, threshold 3 dB under the measured
 *      speech level. This is what stops a sentence that trails off from
 *      disappearing.
 *   6. Normalise to -16 LUFS, through a tanh knee that is asymptotic to
 *      -1 dBFS, so the result cannot clip and still has headroom. -16 is the spoken-word convention; `targetLufs` is a
 *      setting so a caller that would rather match the project's -14 can.
 *
 * Three implementation decisions worth writing down.
 *
 * **The detectors are linked and run on the mono sum**, never per channel. A
 * compressor with an independent detector per channel pulls the stereo image
 * towards whichever side is loudest; one gain applied to both keeps the image
 * where it was recorded.
 *
 * **Everything else is measured from this recording.** The compressor
 * threshold and the de-esser threshold are percentiles of this clip's own
 * frame levels, so the chain behaves the same on a quiet lapel mic and a hot
 * USB mic. The only absolute numbers are frequencies, times and the target.
 *
 * **There is one implementation, run two ways.** `processSamples` is the
 * whole chain over a half-open sample range with its state in a context
 * object; the synchronous entry point runs it over the buffer in one call and
 * the asynchronous one runs it in slices with a yield between them. Carried
 * state means the slice boundaries cannot change the result, so the export
 * and a preview that wants progress cannot drift apart. That drift is the
 * most expensive bug class in this project, and two copies of a DSP chain is
 * the most reliable way to cause it.
 */
import { loudness } from "./waveform";
import { clamp, likeBuffer, throwIfAborted, yieldToUi } from "./util";
import type { AudioFx } from "./graph";
import type { Clip } from "../types";

/* ---------------------------------------------------------------------------
   Settings
--------------------------------------------------------------------------- */

export type VoiceSettings = {
  /**
   * 0..1. Scales the parts of the chain that are a matter of taste — the two
   * EQ moves, how hard it de-esses, how hard it compresses. The high-pass and
   * the loudness target are not scaled: they are either right or wrong, and
   * half of each is only a worse version of each.
   */
  amount: number;
  /** Output loudness, LUFS. */
  targetLufs: number;
};

export const DEFAULT_VOICE: VoiceSettings = {
  amount: 1,
  targetLufs: -16,
};

/** The shape the document model stores on a clip, as `ClipAudioFx.voice`. */
export type VoiceFx = { enabled: boolean; amount: number };

export const VOICE_ON: VoiceFx = { enabled: true, amount: 1 };

/** Settings for a clip's stored fx, or null when the clip does not want this. */
export function voiceSettings(fx: VoiceFx | null | undefined): VoiceSettings | null {
  if (!fx || !fx.enabled) return null;
  const amount = Number.isFinite(fx.amount) ? clamp(fx.amount, 0, 1) : 1;
  return { ...DEFAULT_VOICE, amount };
}

/**
 * The clip's voice setting, read structurally.
 *
 * `ClipAudioFx` in `types.ts` has no `voice` field yet — see the report for
 * the one-field patch. Until then this reads the same `fx` bag the audio
 * panel already stores EQ and pan in, which is plain JSON and survives
 * persistence either way. Everything that needs to know whether a clip wants
 * the voice chain asks here, so there is one answer.
 */
export function clipVoice(clip: Clip): VoiceFx | null {
  const v = (clip as unknown as { fx?: { voice?: unknown } }).fx?.voice;
  if (!v || typeof v !== "object") return null;
  const bag = v as { enabled?: unknown; amount?: unknown };
  if (bag.enabled !== true) return null;
  const amount =
    typeof bag.amount === "number" && Number.isFinite(bag.amount) ? clamp(bag.amount, 0, 1) : 1;
  return { enabled: true, amount };
}

/**
 * The voice setting's contribution to a segment cache key. Must appear in
 * every key that identifies a rewritten buffer, in the mixdown and in the
 * preview alike, or toggling the chain plays back the buffer from before it.
 */
export function voiceKey(clip: Clip): string {
  const v = clipVoice(clip);
  return v ? `v${v.amount.toFixed(2)}` : "-";
}

/**
 * Whether this clip's audio has to be rewritten into its own buffer before it
 * can be played, rather than read straight out of the decoded asset.
 *
 * The mixdown always rewrites; the preview only can afford to when it must,
 * so it needs this question answered the same way the mixdown answers it.
 */
export function needsRewrittenBuffer(clip: Clip, fx: AudioFx): boolean {
  if (clipVoice(clip)) return true;
  if (clip.reversed) return true;
  if (fx.denoise > 0) return true;
  if (fx.normalize) return true;
  return fx.pitchPreserved && Math.abs(clip.speed - 1) > 1e-4;
}

/** What the chain did, so the UI can say it in words instead of guessing. */
export type VoiceReport = {
  /** Integrated loudness before and after, LUFS. -Infinity for silence. */
  beforeLufs: number;
  afterLufs: number;
  /** Largest absolute sample before and after, linear. 1.0 would be clipping. */
  beforePeak: number;
  afterPeak: number;
  /** Make-up gain applied by the normalise stage, dB. */
  gainDb: number;
  /** Largest gain reduction the compressor reached, dB. */
  compressionDb: number;
  /** Largest gain reduction the de-esser reached, dB. 0 when it stayed off. */
  deEssDb: number;
  /** Sibilant band relative to the voice, dB. Nearer 0 means brighter. */
  sibilanceDb: number;
  /** Estimated noise floor of the input, dBFS. */
  noiseFloorDb: number;
};

/* ---------------------------------------------------------------------------
   Biquads

   RBJ cookbook forms. Written out here rather than imported because the only
   other copy in the engine (`waveform.ts`) is private to the loudness meter
   and is specified at the two BS.1770 frequencies, not at ours.
--------------------------------------------------------------------------- */

type Biquad = { b0: number; b1: number; b2: number; a1: number; a2: number };

function highPass(fs: number, f0: number, q: number): Biquad {
  const w0 = (2 * Math.PI * Math.min(f0, fs * 0.45)) / fs;
  const cw = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: (1 + cw) / 2 / a0,
    b1: -(1 + cw) / a0,
    b2: (1 + cw) / 2 / a0,
    a1: (-2 * cw) / a0,
    a2: (1 - alpha) / a0,
  };
}

function peaking(fs: number, f0: number, q: number, db: number): Biquad {
  const a = Math.pow(10, db / 40);
  const w0 = (2 * Math.PI * Math.min(f0, fs * 0.45)) / fs;
  const cw = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha / a;
  return {
    b0: (1 + alpha * a) / a0,
    b1: (-2 * cw) / a0,
    b2: (1 - alpha * a) / a0,
    a1: (-2 * cw) / a0,
    a2: (1 - alpha / a) / a0,
  };
}

/** Direct-form-I state. One per filter per signal. */
type State = { x1: number; x2: number; y1: number; y2: number };

const newState = (): State => ({ x1: 0, x2: 0, y1: 0, y2: 0 });

/** A cascade of sections, with one state per section. */
function sections(fs: number, hz: number, qs: number[]): Biquad[] {
  return qs.map((q) => highPass(fs, hz, q));
}

function newStates(n: number): State[] {
  return Array.from({ length: n }, newState);
}

function stepAll(f: Biquad[], s: State[], x: number): number {
  let y = x;
  for (let i = 0; i < f.length; i++) y = step(f[i], s[i], y);
  return y;
}

function step(f: Biquad, s: State, x: number): number {
  const y = f.b0 * x + f.b1 * s.x1 + f.b2 * s.x2 - f.a1 * s.y1 - f.a2 * s.y2;
  s.x2 = s.x1;
  s.x1 = x;
  s.y2 = s.y1;
  s.y1 = y;
  return y;
}

/* ---------------------------------------------------------------------------
   Fixed parameters

   Every one of these is a frequency, a time constant or a ratio — the things
   that do not depend on the recording. Everything that does is measured.
--------------------------------------------------------------------------- */

const HP_HZ = 80;
const HP_Q = 0.707;
const MUD_HZ = 300;
const MUD_Q = 1.0;
const MUD_DB = -2;
const PRESENCE_HZ = 3200;
const PRESENCE_Q = 0.8;
const PRESENCE_DB = 3;
/**
 * Everything above here is treated as the sibilant band — and the slope
 * matters more than the corner. At 12 dB/oct a 2 kHz formant is only 17 dB
 * down at the detector, which measured as "this recording is sibilant" on a
 * perfectly normal voice and de-essed it by 5.8 dB. Two Butterworth sections
 * (24 dB/oct) put that formant 35 dB down, and the gate then stays shut on a
 * recording that does not need it. Measured both ways; this is the one that
 * leaves a dull voice alone.
 */
const SIB_HZ = 5500;
const SIB_Q = [0.54120, 1.30656];

const DEESS_ATTACK = 0.001;
const DEESS_RELEASE = 0.06;
const DEESS_RATIO = 3;
/** Hard limit on how far the de-esser may ever pull the band down, dB. */
const DEESS_MAX_DB = 6;

const COMP_ATTACK = 0.005;
const COMP_RELEASE = 0.12;
const COMP_RATIO = 3;
const COMP_KNEE_DB = 6;
/** Compressor threshold, relative to the measured speech level, dB. */
const COMP_THRESHOLD_OFFSET = -3;

/**
 * The limiter's two points: samples under -3 dBFS pass untouched, and
 * everything above bends asymptotically towards -1 dBFS.
 *
 * `dsp.ts`'s normaliser uses the same shape with its ceiling at full scale,
 * which is fine when the gain is a few dB. This chain routinely applies 20 dB
 * to a quiet recording, which drives the knee far enough that the output sits
 * at -0.000 dBFS: not clipped, but with no headroom left for the encoder's
 * inter-sample peaks. A real ceiling leaves a dB.
 */
const KNEE = 0.708;
const CEILING = 0.891;

/** Frame length for the statistics pass, seconds. */
const STAT_FRAME = 0.02;

/** Hand the main thread back when a slice has taken longer than this, ms. */
const SLICE_MS = 20;

const dbOf = (x: number): number => (x > 1e-10 ? 20 * Math.log10(x) : -200);

function now(): number {
  return typeof performance === "object" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

/**
 * Soft limiter. `tanh` is asymptotic to 1, so the output is *strictly* below
 * full scale however hard it is driven — a normalise that silently clips is
 * worse than one that misses its target by a tenth of a dB.
 */
function softLimit(v: number): number {
  const a = v < 0 ? -v : v;
  if (a <= KNEE) return v;
  const over = (a - KNEE) / (CEILING - KNEE);
  const bent = KNEE + (CEILING - KNEE) * Math.tanh(over);
  return v < 0 ? -bent : bent;
}

function percentile(sorted: Float64Array, p: number): number {
  if (sorted.length === 0) return -200;
  const i = clamp(Math.round(p * (sorted.length - 1)), 0, sorted.length - 1);
  return sorted[i];
}

/* ---------------------------------------------------------------------------
   Streaming BS.1770

   `waveform.ts` has a loudness meter already, but it allocates two
   full-length scratch arrays; on a 30-minute stereo clip at 48 kHz that is
   690 MB, which is a tab crash rather than a measurement. This accumulates
   the same gated, K-weighted 400 ms blocks at 75% overlap as the samples go
   past, in constant memory. The audit checks the two against each other.
--------------------------------------------------------------------------- */

function kHighShelf(fs: number): Biquad {
  const f0 = 1681.974450955533;
  const gainDb = 3.999843853973347;
  const q = 0.7071752369554196;
  const a = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * f0) / fs;
  const cw = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const ta = 2 * Math.sqrt(a) * alpha;
  const a0 = a + 1 - (a - 1) * cw + ta;
  return {
    b0: (a * (a + 1 + (a - 1) * cw + ta)) / a0,
    b1: (-2 * a * (a - 1 + (a + 1) * cw)) / a0,
    b2: (a * (a + 1 + (a - 1) * cw - ta)) / a0,
    a1: (2 * (a - 1 - (a + 1) * cw)) / a0,
    a2: (a + 1 - (a - 1) * cw - ta) / a0,
  };
}

function kHighPass(fs: number): Biquad {
  const f0 = 38.13547087602444;
  const q = 0.5003270373238773;
  const w0 = (2 * Math.PI * f0) / fs;
  const cw = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: (1 + cw) / 2 / a0,
    b1: -(1 + cw) / a0,
    b2: (1 + cw) / 2 / a0,
    a1: (-2 * cw) / a0,
    a2: (1 - alpha) / a0,
  };
}

/**
 * Accumulates gated loudness one frame at a time.
 *
 * The 400 ms measurement block at 75% overlap is kept as four 100 ms buckets:
 * every sample lands in exactly one bucket, and a completed bucket plus the
 * three before it is one block. Same set of blocks as the batch meter, at
 * O(1) memory instead of O(samples).
 */
class LoudnessMeter {
  private readonly shelf: Biquad;
  private readonly hp: Biquad;
  private readonly s1: State[] = [];
  private readonly s2: State[] = [];
  private readonly weights: number[] = [];
  private readonly stepLen: number;
  private readonly buckets = [0, 0, 0, 0];
  private readonly counts = [0, 0, 0, 0];
  private at = 0;
  private filled = 0;
  private readonly blocks: number[] = [];
  /** Whole-programme accumulator, for a clip too short to fill one block. */
  private total = 0;
  private totalFrames = 0;
  peak = 0;

  constructor(fs: number, channels: number) {
    this.shelf = kHighShelf(fs);
    this.hp = kHighPass(fs);
    this.stepLen = Math.max(1, Math.round(0.1 * fs));
    for (let c = 0; c < channels; c++) {
      this.s1.push(newState());
      this.s2.push(newState());
      // BS.1770 channel weights: surrounds count for more than the front pair.
      this.weights.push(channels <= 2 ? 1 : c >= 3 ? 1.41 : 1);
    }
  }

  /** One frame: one value per channel. */
  push(frame: number[]): void {
    for (let c = 0; c < frame.length; c++) {
      const v = frame[c];
      const a = v < 0 ? -v : v;
      if (a > this.peak) this.peak = a;
      const w = step(this.hp, this.s2[c], step(this.shelf, this.s1[c], v));
      const p = this.weights[c] * w * w;
      this.buckets[this.at] += p;
      this.total += p;
    }
    this.counts[this.at]++;
    this.totalFrames++;
    if (this.counts[this.at] >= this.stepLen) {
      this.filled++;
      if (this.filled >= 4) {
        let acc = 0;
        let len = 0;
        for (let k = 0; k < 4; k++) {
          acc += this.buckets[k];
          len += this.counts[k];
        }
        // Mean square per channel, summed across channels with their BS.1770
        // weights — the same quantity `waveform.ts` accumulates per block.
        this.blocks.push(acc / Math.max(1, len));
      }
      this.at = (this.at + 1) & 3;
      this.buckets[this.at] = 0;
      this.counts[this.at] = 0;
    }
  }

  /** Gated integrated loudness, LUFS. -Infinity when there is nothing to hear. */
  lufs(): number {
    const of = (p: number) => (p > 0 ? -0.691 + 10 * Math.log10(p) : -Infinity);
    const blocks = this.blocks;
    // Under 400 ms there is no complete block; measure the whole thing as one
    // rather than reporting silence for a clip that plainly is not silent.
    if (blocks.length === 0) {
      return this.totalFrames > 0 ? of(this.total / this.totalFrames) : -Infinity;
    }
    let sum = 0;
    let count = 0;
    for (const b of blocks) {
      if (of(b) > -70) {
        sum += b;
        count++;
      }
    }
    if (count === 0) return -Infinity;
    const relative = of(sum / count) - 10;
    let finalSum = 0;
    let finalCount = 0;
    for (const b of blocks) {
      const l = of(b);
      if (l > -70 && l > relative) {
        finalSum += b;
        finalCount++;
      }
    }
    return finalCount > 0 ? of(finalSum / finalCount) : of(sum / count);
  }
}

/* ---------------------------------------------------------------------------
   Pass one — measure the recording
--------------------------------------------------------------------------- */

type Analysis = {
  /** Frame level the voice sits at, dBFS, after the high-pass. */
  speechDb: number;
  /** Quietest tenth of the frames: what the room sounds like. */
  noiseFloorDb: number;
  /** Level of the sibilant band at its hottest, dBFS. */
  sibDb: number;
  /** Sibilant band relative to the voice, dB. Negative; nearer 0 is brighter. */
  sibRelDb: number;
  /** 0..1 — how much de-essing this recording asks for. */
  deEssStrength: number;
  /** Input loudness and peak, measured on the same walk over the samples. */
  beforeLufs: number;
  beforePeak: number;
};

/**
 * De-essing gate: nothing at all below -18 dB, full strength by -8 dB.
 *
 * `sibRelDb` is this recording's sibilant band (95th-percentile frame level,
 * 24 dB/oct above 5.5 kHz) measured against its own speech level. A dull mic
 * puts it 20-25 dB under and wants no de-essing whatever; a bright condenser
 * two inches from the mouth gets within 10 dB and hisses. Erring towards the
 * dull end is deliberate: an over-de-essed voice sounds lisped, and that is a
 * worse failure than leaving a little sibilance alone.
 */
function deEssStrengthFor(sibRelDb: number): number {
  return clamp((sibRelDb + 18) / 10, 0, 1);
}

type AnalysisCtx = {
  data: Float32Array[];
  channels: number;
  inv: number;
  hp: Biquad;
  sib: Biquad[];
  hpState: State;
  sibState: State[];
  frameLen: number;
  frames: number;
  bandDb: Float64Array;
  sibsDb: Float64Array;
  meter: LoudnessMeter;
  sample: number[];
};

function beginAnalysis(buffer: AudioBuffer): AnalysisCtx {
  const fs = buffer.sampleRate;
  const channels = buffer.numberOfChannels;
  const data: Float32Array[] = [];
  for (let c = 0; c < channels; c++) data.push(buffer.getChannelData(c));
  const frameLen = Math.max(1, Math.round(STAT_FRAME * fs));
  const frames = Math.max(1, Math.floor(buffer.length / frameLen));
  return {
    data,
    channels,
    inv: 1 / Math.max(1, channels),
    hp: highPass(fs, HP_HZ, HP_Q),
    sib: sections(fs, SIB_HZ, SIB_Q),
    hpState: newState(),
    sibState: newStates(SIB_Q.length),
    frameLen,
    frames,
    bandDb: new Float64Array(frames),
    sibsDb: new Float64Array(frames),
    meter: new LoudnessMeter(fs, channels),
    sample: new Array<number>(channels).fill(0),
  };
}

/** Frames `[from, to)` of the statistics pass. State carries across calls. */
function analyseFrames(a: AnalysisCtx, from: number, to: number): void {
  const { data, channels, inv, frameLen, sample, meter } = a;
  for (let f = from; f < to; f++) {
    const base = f * frameLen;
    let accBand = 0;
    let accSib = 0;
    for (let i = 0; i < frameLen; i++) {
      const k = base + i;
      let mono = 0;
      for (let c = 0; c < channels; c++) {
        const v = data[c][k];
        sample[c] = v;
        mono += v;
      }
      meter.push(sample);
      mono *= inv;
      const b = step(a.hp, a.hpState, mono);
      const s = stepAll(a.sib, a.sibState, b);
      accBand += b * b;
      accSib += s * s;
    }
    a.bandDb[f] = dbOf(Math.sqrt(accBand / frameLen));
    a.sibsDb[f] = dbOf(Math.sqrt(accSib / frameLen));
  }
}

function endAnalysis(a: AnalysisCtx): Analysis {
  const sortedBand = a.bandDb.slice().sort();
  const sortedSib = a.sibsDb.slice().sort();
  const speechDb = percentile(sortedBand, 0.9);
  const noiseFloorDb = percentile(sortedBand, 0.1);
  const sibDb = percentile(sortedSib, 0.95);
  const sibRelDb = sibDb - speechDb;
  return {
    speechDb,
    noiseFloorDb,
    sibDb,
    sibRelDb,
    deEssStrength: deEssStrengthFor(sibRelDb),
    beforeLufs: a.meter.lufs(),
    beforePeak: a.meter.peak,
  };
}

/* ---------------------------------------------------------------------------
   Pass two — the chain itself
--------------------------------------------------------------------------- */

type ChainCtx = {
  n: number;
  channels: number;
  src: Float32Array[];
  dst: Float32Array[];
  hp: Biquad;
  mud: Biquad;
  presence: Biquad;
  sib: Biquad[];
  detHp: State;
  detSib: State[];
  chHp: State[];
  chMud: State[];
  chPresence: State[];
  chSib: State[][];
  inv: number;
  dAtk: number;
  dRel: number;
  cAtk: number;
  cRel: number;
  deEss: number;
  deEssThr: number;
  deEssFloor: number;
  compThr: number;
  compRatio: number;
  dEnv: number;
  cEnv: number;
  worstComp: number;
  worstDeEss: number;
  meter: LoudnessMeter;
  frame: number[];
};

function beginChain(
  buffer: AudioBuffer,
  out: AudioBuffer,
  stats: Analysis,
  amount: number,
): ChainCtx {
  const fs = buffer.sampleRate;
  const channels = buffer.numberOfChannels;
  const src: Float32Array[] = [];
  const dst: Float32Array[] = [];
  const chHp: State[] = [];
  const chMud: State[] = [];
  const chPresence: State[] = [];
  const chSib: State[][] = [];
  for (let c = 0; c < channels; c++) {
    src.push(buffer.getChannelData(c));
    dst.push(out.getChannelData(c));
    chHp.push(newState());
    chMud.push(newState());
    chPresence.push(newState());
    chSib.push(newStates(SIB_Q.length));
  }
  // One-pole envelope coefficients. exp(-1/(t*fs)) is the standard mapping
  // from a time constant in seconds to a per-sample pole.
  const coef = (t: number) => Math.exp(-1 / Math.max(1, t * fs));
  const deEss = stats.deEssStrength * amount;
  return {
    n: buffer.length,
    channels,
    src,
    dst,
    hp: highPass(fs, HP_HZ, HP_Q),
    mud: peaking(fs, MUD_HZ, MUD_Q, MUD_DB * amount),
    presence: peaking(fs, PRESENCE_HZ, PRESENCE_Q, PRESENCE_DB * amount),
    sib: sections(fs, SIB_HZ, SIB_Q),
    detHp: newState(),
    detSib: newStates(SIB_Q.length),
    chHp,
    chMud,
    chPresence,
    chSib,
    inv: 1 / Math.max(1, channels),
    dAtk: coef(DEESS_ATTACK),
    dRel: coef(DEESS_RELEASE),
    cAtk: coef(COMP_ATTACK),
    cRel: coef(COMP_RELEASE),
    deEss,
    deEssThr: Math.pow(10, (stats.sibDb + 1) / 20),
    deEssFloor: Math.pow(10, (-DEESS_MAX_DB * deEss) / 20),
    compThr: Math.pow(10, (stats.speechDb + COMP_THRESHOLD_OFFSET) / 20),
    compRatio: 1 + (COMP_RATIO - 1) * amount,
    dEnv: 0,
    cEnv: 0,
    worstComp: 0,
    worstDeEss: 0,
    meter: new LoudnessMeter(fs, channels),
    frame: new Array<number>(channels).fill(0),
  };
}

/**
 * Samples `[from, to)` of the chain. Every piece of state lives in `c`, so
 * calling this once over the whole buffer and calling it in a hundred slices
 * produce the same samples — which is what lets the export and a progress-
 * reporting preview share one implementation.
 */
function processSamples(c: ChainCtx, from: number, to: number): void {
  const { src, dst, channels, inv, frame, meter } = c;
  const knee = COMP_KNEE_DB;
  let dEnv = c.dEnv;
  let cEnv = c.cEnv;
  let worstComp = c.worstComp;
  let worstDeEss = c.worstDeEss;

  for (let i = from; i < to; i++) {
    /* The detector: mono and high-passed, so a lorry going past outside does
       not duck the whole sentence. */
    let mono = 0;
    for (let ch = 0; ch < channels; ch++) mono += src[ch][i];
    mono *= inv;
    const det = step(c.hp, c.detHp, mono);
    const detS = stepAll(c.sib, c.detSib, det);

    /* De-ess gain, from the sibilant band alone. */
    let dGain = 1;
    if (c.deEss > 0) {
      const a = detS < 0 ? -detS : detS;
      dEnv = a > dEnv ? c.dAtk * dEnv + (1 - c.dAtk) * a : c.dRel * dEnv + (1 - c.dRel) * a;
      if (dEnv > c.deEssThr) {
        const overDb = 20 * Math.log10(dEnv / c.deEssThr);
        const cutDb = ((overDb * (DEESS_RATIO - 1)) / DEESS_RATIO) * c.deEss;
        dGain = Math.max(c.deEssFloor, Math.pow(10, -cutDb / 20));
        const red = -20 * Math.log10(dGain);
        if (red > worstDeEss) worstDeEss = red;
      }
    }

    /* Compressor gain, soft knee, from the full-band detector. */
    const a = det < 0 ? -det : det;
    cEnv = a > cEnv ? c.cAtk * cEnv + (1 - c.cAtk) * a : c.cRel * cEnv + (1 - c.cRel) * a;
    let cGain = 1;
    if (cEnv > 1e-9) {
      const overDb = 20 * Math.log10(cEnv / c.compThr);
      let cutDb = 0;
      if (overDb > knee / 2) {
        cutDb = (overDb * (c.compRatio - 1)) / c.compRatio;
      } else if (overDb > -knee / 2) {
        // Quadratic knee: the reduction eases in over `knee` dB instead of
        // switching on, which is the difference between smooth and pumping.
        const x = overDb + knee / 2;
        cutDb = ((c.compRatio - 1) * x * x) / (2 * knee * c.compRatio);
      }
      if (cutDb > 0) {
        cGain = Math.pow(10, -cutDb / 20);
        if (cutDb > worstComp) worstComp = cutDb;
      }
    }

    for (let ch = 0; ch < channels; ch++) {
      let y = step(c.hp, c.chHp[ch], src[ch][i]);
      y = step(c.mud, c.chMud[ch], y);
      y = step(c.presence, c.chPresence[ch], y);
      if (c.deEss > 0) {
        // Split band: `s` is this channel's sibilant part, so removing
        // (1 - gain) of it attenuates the esses and leaves the rest alone.
        // The filter is stepped even when the gain is 1, or its state would
        // be wrong the moment an ess arrives.
        const s = stepAll(c.sib, c.chSib[ch], y);
        if (dGain < 1) y -= (1 - dGain) * s;
      }
      y *= cGain;
      dst[ch][i] = y;
      frame[ch] = y;
    }
    meter.push(frame);
  }

  c.dEnv = dEnv;
  c.cEnv = cEnv;
  c.worstComp = worstComp;
  c.worstDeEss = worstDeEss;
}

/** Applies the final make-up gain to `[from, to)` and returns the peak seen. */
function applyGain(c: ChainCtx, g: number, from: number, to: number): number {
  let peak = 0;
  for (let ch = 0; ch < c.channels; ch++) {
    const d = c.dst[ch];
    for (let i = from; i < to; i++) {
      const v = softLimit(d[i] * g);
      d[i] = v;
      const a = v < 0 ? -v : v;
      if (a > peak) peak = a;
    }
  }
  return peak;
}

/* ---------------------------------------------------------------------------
   Entry points
--------------------------------------------------------------------------- */

export type VoiceOptions = {
  signal?: AbortSignal | null;
  onProgress?: (f: number) => void;
};

type Short = { buffer: AudioBuffer; report: VoiceReport } | null;

function unchangedReport(
  lufs: number,
  peak: number,
  extra: Partial<VoiceReport> = {},
): VoiceReport {
  return {
    beforeLufs: lufs,
    afterLufs: lufs,
    beforePeak: peak,
    afterPeak: peak,
    gainDb: 0,
    compressionDb: 0,
    deEssDb: 0,
    sibilanceDb: -200,
    noiseFloorDb: -200,
    ...extra,
  };
}

/**
 * The cases where the chain declines to do anything: too short to measure, or
 * nothing but digital silence. Handled identically by both entry points.
 */
function shortCircuit(buffer: AudioBuffer, out: AudioBuffer, stats: Analysis | null): Short {
  const n = buffer.length;
  const channels = buffer.numberOfChannels;
  const copy = () => {
    for (let c = 0; c < channels; c++) {
      out.getChannelData(c).set(buffer.getChannelData(c));
    }
  };
  if (!stats) {
    // Too short to measure anything from: hand back a copy rather than
    // inventing thresholds out of forty milliseconds of audio.
    copy();
    const l = n > 0 && channels > 0 ? loudness(buffer) : { lufs: -Infinity, peak: 0 };
    return { buffer: out, report: unchangedReport(l.lufs, l.peak) };
  }
  if (stats.speechDb <= -90) {
    // Nothing in here but digital silence; processing it would amplify the
    // dither and nothing else.
    copy();
    return {
      buffer: out,
      report: unchangedReport(stats.beforeLufs, stats.beforePeak, {
        noiseFloorDb: stats.noiseFloorDb,
        sibilanceDb: stats.sibRelDb,
      }),
    };
  }
  return null;
}

/** Make-up gain that lands the processed signal on the target, dB. */
function makeUpGainDb(c: ChainCtx, cfg: VoiceSettings): number {
  const processed = c.meter.lufs();
  return Number.isFinite(processed) ? cfg.targetLufs - processed : 0;
}

function report(
  c: ChainCtx,
  stats: Analysis,
  gainDb: number,
  afterPeak: number,
): VoiceReport {
  const processed = c.meter.lufs();
  return {
    beforeLufs: stats.beforeLufs,
    // The limiter only bends the loudest transients, so the integrated figure
    // lands on target to within a fraction of a LU.
    afterLufs: Number.isFinite(processed) ? processed + gainDb : processed,
    beforePeak: stats.beforePeak,
    afterPeak,
    gainDb,
    compressionDb: c.worstComp,
    deEssDb: c.worstDeEss,
    sibilanceDb: stats.sibRelDb,
    noiseFloorDb: stats.noiseFloorDb,
  };
}

/**
 * The chain, synchronously, reporting what it did.
 *
 * This is the entry point `prepareSegment` in `mix.ts` uses, so it is what
 * both the export and the preview hear. Pure: the input is never written to.
 */
export function enhanceVoiceSyncDetailed(
  buffer: AudioBuffer,
  settings: Partial<VoiceSettings> = {},
): { buffer: AudioBuffer; report: VoiceReport } {
  const cfg: VoiceSettings = { ...DEFAULT_VOICE, ...settings };
  const amount = clamp(cfg.amount, 0, 1);
  const out = likeBuffer(buffer);
  const n = buffer.length;
  const channels = buffer.numberOfChannels;

  if (n < buffer.sampleRate * 0.1 || channels === 0) {
    return shortCircuit(buffer, out, null) as { buffer: AudioBuffer; report: VoiceReport };
  }

  const a = beginAnalysis(buffer);
  analyseFrames(a, 0, a.frames);
  const stats = endAnalysis(a);
  const bailed = shortCircuit(buffer, out, stats);
  if (bailed) return bailed;

  const c = beginChain(buffer, out, stats, amount);
  processSamples(c, 0, n);
  const gainDb = makeUpGainDb(c, cfg);
  const peak = applyGain(c, Math.pow(10, gainDb / 20), 0, n);
  return { buffer: out, report: report(c, stats, gainDb, peak) };
}

/** The chain, synchronously, when the caller only wants the audio. */
export function enhanceVoiceSync(
  buffer: AudioBuffer,
  settings: Partial<VoiceSettings> = {},
): AudioBuffer {
  return enhanceVoiceSyncDetailed(buffer, settings).buffer;
}

/**
 * The same chain, in slices, with progress and cancellation.
 *
 * Sample-for-sample identical to `enhanceVoiceSyncDetailed` — same context,
 * same functions, only the loop is broken up. Use this anywhere a long clip
 * would otherwise freeze the tab; use the synchronous one inside the mixdown,
 * which already yields between clips.
 */
export async function enhanceVoiceDetailed(
  buffer: AudioBuffer,
  settings: Partial<VoiceSettings> = {},
  opts: VoiceOptions = {},
): Promise<{ buffer: AudioBuffer; report: VoiceReport }> {
  const cfg: VoiceSettings = { ...DEFAULT_VOICE, ...settings };
  const amount = clamp(cfg.amount, 0, 1);
  const { signal, onProgress } = opts;
  throwIfAborted(signal);

  const out = likeBuffer(buffer);
  const n = buffer.length;
  const channels = buffer.numberOfChannels;

  if (n < buffer.sampleRate * 0.1 || channels === 0) {
    onProgress?.(1);
    return shortCircuit(buffer, out, null) as { buffer: AudioBuffer; report: VoiceReport };
  }

  /* Statistics, 40% of the bar. */
  const a = beginAnalysis(buffer);
  const frameStep = Math.max(1, Math.round(0.25 / STAT_FRAME)); // ~250 ms a slice
  let mark = now();
  for (let f = 0; f < a.frames; f += frameStep) {
    analyseFrames(a, f, Math.min(a.frames, f + frameStep));
    if (now() - mark > SLICE_MS) {
      throwIfAborted(signal);
      onProgress?.((f / a.frames) * 0.4);
      await yieldToUi();
      mark = now();
    }
  }
  const stats = endAnalysis(a);
  const bailed = shortCircuit(buffer, out, stats);
  if (bailed) {
    onProgress?.(1);
    return bailed;
  }

  /* The chain, 50% of the bar. */
  const c = beginChain(buffer, out, stats, amount);
  const chunk = Math.max(1024, Math.round(buffer.sampleRate * 0.25));
  mark = now();
  for (let i = 0; i < n; i += chunk) {
    processSamples(c, i, Math.min(n, i + chunk));
    if (now() - mark > SLICE_MS) {
      throwIfAborted(signal);
      onProgress?.(0.4 + (i / n) * 0.5);
      await yieldToUi();
      mark = now();
    }
  }

  /* Make-up gain, the last 10%. */
  const gainDb = makeUpGainDb(c, cfg);
  const g = Math.pow(10, gainDb / 20);
  let peak = 0;
  mark = now();
  for (let i = 0; i < n; i += chunk) {
    peak = Math.max(peak, applyGain(c, g, i, Math.min(n, i + chunk)));
    if (now() - mark > SLICE_MS) {
      throwIfAborted(signal);
      onProgress?.(0.9 + (i / n) * 0.1);
      await yieldToUi();
      mark = now();
    }
  }
  onProgress?.(1);
  return { buffer: out, report: report(c, stats, gainDb, peak) };
}

/** The slicing chain, when the caller only wants the audio. */
export async function enhanceVoice(
  buffer: AudioBuffer,
  settings: Partial<VoiceSettings> = {},
  opts: VoiceOptions = {},
): Promise<AudioBuffer> {
  const r = await enhanceVoiceDetailed(buffer, settings, opts);
  return r.buffer;
}
