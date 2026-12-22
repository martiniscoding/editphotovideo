/**
 * Peak envelopes for the timeline, and loudness for the normalise button.
 *
 * The envelope layout is interleaved min/max pairs — `[min0, max0, min1, max1,
 * ...]`, 2 * buckets floats, each in -1..1 — rather than a single magnitude
 * per bucket. A magnitude-only envelope has to be mirrored to be drawn, which
 * makes every clip look symmetrical even when it is not; a DC-offset recording
 * or a one-sided transient should look wrong in the timeline, because it is.
 *
 * Source audio is reduced to mono at 8 kHz before bucketing (see `decode.ts`
 * for why that also solves the memory problem). At 8 kHz a 4096-bucket
 * envelope of a 90-minute file still averages ~10 source samples per bucket,
 * which is far more resolution than one timeline pixel can show.
 */
import { monoEnvelope, probeDuration } from "./decode";
import { throwIfAborted, yieldToUi } from "./util";
import { waveformCache, waveKey } from "./wavecache";

export { waveformCache, waveKey } from "./wavecache";
export type { WaveformCache, WaveKeyInput } from "./wavecache";

/** Interleaved min/max pairs. `wave.length === buckets * 2`. */
export type Waveform = Float32Array;

export type Peak = { min: number; max: number };

/** Number of buckets in an envelope. */
export function bucketCount(wave: Waveform): number {
  return wave.length >> 1;
}

/** The min/max pair for bucket `i`, clamped to the envelope's range. */
export function peakAt(wave: Waveform, i: number): Peak {
  const n = wave.length >> 1;
  if (n === 0) return { min: 0, max: 0 };
  const k = i < 0 ? 0 : i >= n ? n - 1 : i;
  return { min: wave[k * 2], max: wave[k * 2 + 1] };
}

/** Largest absolute excursion in a bucket; for a compact mono-looking draw. */
export function magnitudeAt(wave: Waveform, i: number): number {
  const p = peakAt(wave, i);
  return Math.max(Math.abs(p.min), Math.abs(p.max));
}

/**
 * Resamples an envelope to a different bucket count without going back to the
 * file — what the timeline does on every zoom change.
 */
export function rebucket(wave: Waveform, buckets: number): Waveform {
  const src = wave.length >> 1;
  const out = new Float32Array(buckets * 2);
  if (src === 0 || buckets <= 0) return out;
  for (let i = 0; i < buckets; i++) {
    const from = Math.floor((i * src) / buckets);
    const to = Math.max(from + 1, Math.floor(((i + 1) * src) / buckets));
    let lo = Infinity;
    let hi = -Infinity;
    for (let k = from; k < to && k < src; k++) {
      const a = wave[k * 2];
      const b = wave[k * 2 + 1];
      if (a < lo) lo = a;
      if (b > hi) hi = b;
    }
    out[i * 2] = Number.isFinite(lo) ? lo : 0;
    out[i * 2 + 1] = Number.isFinite(hi) ? hi : 0;
  }
  return out;
}

/** Buckets a mono track straight into the interleaved min/max layout. */
export async function bucketMono(
  data: Float32Array,
  buckets: number,
  signal?: AbortSignal | null,
): Promise<Waveform> {
  const out = new Float32Array(Math.max(0, buckets) * 2);
  if (buckets <= 0) return out;
  const n = data.length;
  if (n === 0) return out;
  const per = n / buckets;
  // Yield about every 8 ms of work rather than every bucket: a yield per
  // bucket on a 4096-bucket envelope costs more than the bucketing does.
  const chunk = Math.max(1, Math.floor(buckets / 16));
  for (let i = 0; i < buckets; i++) {
    if (i % chunk === 0) {
      throwIfAborted(signal);
      if (i > 0) await yieldToUi();
    }
    const from = Math.floor(i * per);
    const to = Math.max(from + 1, Math.floor((i + 1) * per));
    let lo = 0;
    let hi = 0;
    let seen = false;
    for (let k = from; k < to && k < n; k++) {
      const v = data[k];
      if (!seen) {
        lo = v;
        hi = v;
        seen = true;
      } else {
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    out[i * 2] = lo;
    out[i * 2 + 1] = hi;
  }
  return out;
}

export type WaveformOptions = {
  signal?: AbortSignal | null;
  onProgress?: (f: number) => void;
};

/**
 * Peak envelope for a media file. Returns an all-zero envelope (never throws)
 * when the file carries no audio, so a silent clip simply draws flat.
 */
export async function waveformFor(
  blob: Blob,
  buckets: number,
  opts: WaveformOptions = {},
): Promise<Waveform> {
  const { signal, onProgress } = opts;
  throwIfAborted(signal);
  const track = await monoEnvelope(blob, signal, (f) => onProgress?.(f * 0.8));
  if (!track) return new Float32Array(Math.max(0, buckets) * 2);
  const wave = await bucketMono(track.data, buckets, signal);
  onProgress?.(1);
  return wave;
}

/**
 * The call the timeline actually makes: looks in IndexedDB first, computes and
 * stores on a miss. `name` and `duration` only take part in the cache key, so
 * a plain Blob with neither still works — it just never hits.
 */
export async function cachedWaveformFor(
  blob: Blob,
  buckets: number,
  identity?: { name?: string; duration?: number },
  opts: WaveformOptions = {},
): Promise<Waveform> {
  const name = identity?.name ?? (blob instanceof File ? blob.name : "");
  const duration =
    identity?.duration !== undefined && identity.duration > 0
      ? identity.duration
      : await probeDuration(blob);
  const key = waveKey({ size: blob.size, name, duration }, buckets);
  const cache = await waveformCache();
  const hit = await cache.get(key);
  if (hit && hit.length === buckets * 2) {
    opts.onProgress?.(1);
    return hit;
  }
  const wave = await waveformFor(blob, buckets, opts);
  await cache.put(key, wave, buckets);
  return wave;
}

/* ---------------------------------------------------------------------------
   Loudness — ITU-R BS.1770-4
--------------------------------------------------------------------------- */

type Biquad = { b0: number; b1: number; b2: number; a1: number; a2: number };

/**
 * BS.1770 specifies its K-weighting as coefficients at 48 kHz. Re-deriving the
 * two stages from their analogue prototypes (RBJ cookbook) keeps the
 * measurement right at 44.1 kHz and at the 8 kHz envelope rate alike, instead
 * of silently mis-weighting everything that is not 48 kHz.
 */
function highShelf(fs: number): Biquad {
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

function highPass(fs: number): Biquad {
  const f0 = 38.13547087602444;
  const q = 0.5003270373238773;
  const w0 = (2 * Math.PI * f0) / fs;
  const cw = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: (1 + cw) / 2 / a0,
    b1: (-(1 + cw)) / a0,
    b2: (1 + cw) / 2 / a0,
    a1: (-2 * cw) / a0,
    a2: (1 - alpha) / a0,
  };
}

function filterInto(src: Float32Array, out: Float32Array, f: Biquad): void {
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < src.length; i++) {
    const x = src[i];
    const y = f.b0 * x + f.b1 * x1 + f.b2 * x2 - f.a1 * y1 - f.a2 * y2;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    out[i] = y;
  }
}

/** BS.1770 channel weights: surrounds count for more than the front pair. */
function channelWeight(index: number, channels: number): number {
  if (channels <= 2) return 1;
  // 3+ channels: treat 0,1 as L/R, 2 as C, 3+ as surrounds.
  return index >= 3 ? 1.41 : 1;
}

export type Loudness = {
  /** Largest absolute sample, linear. */
  peak: number;
  /** Full-programme RMS, linear. */
  rms: number;
  /** Gated integrated loudness, LUFS. -Infinity for silence. */
  lufs: number;
};

/**
 * Approximate integrated loudness: K-weighted, 400 ms blocks at 75% overlap,
 * with the absolute (-70 LUFS) and relative (-10 LU) gates. Accurate enough to
 * drive a normalise button to within a fraction of a LU of a broadcast meter.
 */
export function loudness(buffer: AudioBuffer): Loudness {
  const fs = buffer.sampleRate;
  const n = buffer.length;
  const channels = buffer.numberOfChannels;
  if (n === 0 || channels === 0) return { peak: 0, rms: 0, lufs: -Infinity };

  const blockLen = Math.max(1, Math.round(0.4 * fs));
  const step = Math.max(1, Math.round(0.1 * fs));
  const blocks = n >= blockLen ? Math.floor((n - blockLen) / step) + 1 : 1;

  const shelf = highShelf(fs);
  const hp = highPass(fs);
  const scratch = new Float32Array(n);
  const weighted = new Float32Array(n);

  let peak = 0;
  let sumSq = 0;
  // Mean square of each block, accumulated across channels with its weight.
  const blockPower = new Float64Array(blocks);

  for (let c = 0; c < channels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < n; i++) {
      const a = Math.abs(data[i]);
      if (a > peak) peak = a;
      sumSq += data[i] * data[i];
    }
    filterInto(data, scratch, shelf);
    filterInto(scratch, weighted, hp);
    const g = channelWeight(c, channels);
    for (let b = 0; b < blocks; b++) {
      const from = b * step;
      const to = Math.min(n, from + blockLen);
      let acc = 0;
      for (let i = from; i < to; i++) acc += weighted[i] * weighted[i];
      blockPower[b] += (g * acc) / Math.max(1, to - from);
    }
  }

  const rms = Math.sqrt(sumSq / (n * channels));

  const loudnessOf = (power: number) =>
    power > 0 ? -0.691 + 10 * Math.log10(power) : -Infinity;

  // Absolute gate at -70 LUFS, then a relative gate 10 LU below their mean.
  let gatedSum = 0;
  let gatedCount = 0;
  for (let b = 0; b < blocks; b++) {
    if (loudnessOf(blockPower[b]) > -70) {
      gatedSum += blockPower[b];
      gatedCount++;
    }
  }
  if (gatedCount === 0) return { peak, rms, lufs: -Infinity };
  const relative = loudnessOf(gatedSum / gatedCount) - 10;

  let finalSum = 0;
  let finalCount = 0;
  for (let b = 0; b < blocks; b++) {
    const l = loudnessOf(blockPower[b]);
    if (l > -70 && l > relative) {
      finalSum += blockPower[b];
      finalCount++;
    }
  }
  const lufs =
    finalCount > 0 ? loudnessOf(finalSum / finalCount) : loudnessOf(gatedSum / gatedCount);
  return { peak, rms, lufs };
}
