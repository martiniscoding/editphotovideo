/**
 * Sample-rewriting effects: denoise, normalise, time-stretch.
 *
 * These are pure buffer -> buffer functions rather than AudioNodes, because
 * all three need to look at the whole clip before they can decide anything —
 * the noise floor, the integrated loudness, the next good splice point — and
 * because the mixdown has to apply them identically whether it is rendering
 * offline or feeding the preview.
 *
 * Parameters, chosen once and documented here so the preview and the export
 * can never drift apart:
 *
 *   denoise    frame 1024, hop 256 (75% overlap), periodic Hann, COLA-scaled.
 *              At 48 kHz that is a 21 ms window and 5.3 ms of hop — short
 *              enough that speech transients survive, long enough that the
 *              noise estimate has ~23 Hz of resolution.
 *   stretch    window 2048, synthesis hop 512 (75% overlap), search radius
 *              256 samples. 2048 is about one pitch period of a low male
 *              voice at 48 kHz, which is what stops a slowed clip sounding
 *              like a monster; the search radius is half the hop, the largest
 *              shift that cannot skip a whole period.
 *
 * These three are synchronous — the signatures are buffer in, buffer out —
 * and they are not cheap: measured on a 60-second stereo clip at 48 kHz,
 * loudness ~50 ms, denoise ~0.7 s, a 0.5x stretch ~1.2 s. Call them off the
 * interaction path (the preview defers its stretches to a macrotask and plays
 * rate-shifted until one is ready) or from a worker. Never from a React
 * render or a scroll handler.
 */
import { FFT, colaHann, hann } from "./fft";
import { loudness } from "./waveform";
import { clamp, createBuffer, likeBuffer, toMono } from "./util";

/**
 * Steady-state value of the overlap-add window-power sum. Dividing by the
 * measured sum reconstructs exactly in the middle of a buffer, but at the very
 * first and last window only one frame contributes and the sum tends to zero —
 * dividing by that is how an overlap-add stretcher ends up emitting a 200x
 * spike on its first sample. Clamping the divisor to a fraction of the
 * steady-state value turns those edges into a few milliseconds of fade
 * instead.
 */
function colaSum(win: Float32Array, hop: number, squared: boolean): number {
  const acc = new Float32Array(hop);
  for (let i = 0; i < win.length; i++) {
    acc[i % hop] += squared ? win[i] * win[i] : win[i];
  }
  let peak = 0;
  for (let i = 0; i < hop; i++) peak = Math.max(peak, acc[i]);
  return peak || 1;
}

/** Edge divisor floor, as a share of the steady-state sum. */
const NORM_FLOOR = 0.15;

/* ---------------------------------------------------------------------------
   Denoise
--------------------------------------------------------------------------- */

const DN_FRAME = 1024;
const DN_HOP = 256;
/** Share of the quietest frames taken to be "just the room". */
const NOISE_QUANTILE = 0.05;
/** Oversubtraction: pulling out exactly the estimate leaves audible residue. */
const OVERSUBTRACT = 2;
/** Never attenuate a bin below this, or the result gargles ("musical noise"). */
const SPECTRAL_FLOOR = 0.03;

/**
 * Spectral-subtraction noise gate — the "remove background hiss" button.
 *
 * The noise floor is estimated per bin from the quietest 5% of frames, picked
 * by time-domain energy so the selection costs no transforms. `amount` is
 * 0..1 and blends the computed gain towards unity, so the control is
 * continuous rather than on/off.
 */
export function denoiseBuffer(buffer: AudioBuffer, amount: number): AudioBuffer {
  const strength = clamp(amount, 0, 1);
  if (strength <= 0 || buffer.length < DN_FRAME) return copyBuffer(buffer);

  const out = likeBuffer(buffer);
  const fft = new FFT(DN_FRAME);
  const win = colaHann(DN_FRAME, DN_HOP);
  const bins = DN_FRAME / 2 + 1;
  const re = new Float32Array(DN_FRAME);
  const im = new Float32Array(DN_FRAME);
  const noise = new Float32Array(bins);

  const n = buffer.length;
  const frames = Math.max(1, Math.floor((n - DN_FRAME) / DN_HOP) + 1);

  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const src = buffer.getChannelData(c);
    const dst = out.getChannelData(c);
    const norm = new Float32Array(n);

    // 1. frame energies, in the time domain.
    const energy = new Float32Array(frames);
    for (let f = 0; f < frames; f++) {
      const base = f * DN_HOP;
      let e = 0;
      for (let i = 0; i < DN_FRAME; i++) {
        const v = src[base + i] ?? 0;
        e += v * v;
      }
      energy[f] = e;
    }

    // 2. noise floor from the quietest frames.
    const order = Array.from({ length: frames }, (_, i) => i).sort(
      (a, b) => energy[a] - energy[b],
    );
    const take = Math.max(1, Math.round(frames * NOISE_QUANTILE));
    noise.fill(0);
    for (let k = 0; k < take; k++) {
      const base = order[k] * DN_HOP;
      for (let i = 0; i < DN_FRAME; i++) re[i] = (src[base + i] ?? 0) * win[i];
      im.fill(0);
      fft.forward(re, im);
      for (let b = 0; b < bins; b++) noise[b] += Math.hypot(re[b], im[b]);
    }
    for (let b = 0; b < bins; b++) noise[b] /= take;

    // 3. subtract, inverse, overlap-add.
    for (let f = 0; f < frames; f++) {
      const base = f * DN_HOP;
      for (let i = 0; i < DN_FRAME; i++) re[i] = (src[base + i] ?? 0) * win[i];
      im.fill(0);
      fft.forward(re, im);
      for (let b = 0; b < bins; b++) {
        const mag = Math.hypot(re[b], im[b]);
        const g =
          mag > 1e-12
            ? clamp((mag - OVERSUBTRACT * noise[b]) / mag, SPECTRAL_FLOOR, 1)
            : 1;
        const applied = 1 - strength * (1 - g);
        re[b] *= applied;
        im[b] *= applied;
        // Keep the spectrum conjugate-symmetric so the inverse stays real.
        if (b > 0 && b < DN_FRAME - b) {
          re[DN_FRAME - b] *= applied;
          im[DN_FRAME - b] *= applied;
        }
      }
      fft.inverse(re, im);
      for (let i = 0; i < DN_FRAME; i++) {
        const k = base + i;
        if (k >= n) break;
        dst[k] += re[i] * win[i];
        norm[k] += win[i] * win[i];
      }
    }
    const floor = NORM_FLOOR * colaSum(win, DN_HOP, true);
    for (let i = 0; i < n; i++) {
      const d = norm[i] > floor ? norm[i] : floor;
      dst[i] /= d;
    }
  }
  return out;
}

/* ---------------------------------------------------------------------------
   Normalise
--------------------------------------------------------------------------- */

/** True peak ceiling, -1 dBFS, where the soft limiter starts bending. */
const CEILING = 0.891;

function softLimit(v: number): number {
  const a = Math.abs(v);
  if (a <= CEILING) return v;
  const over = (a - CEILING) / (1 - CEILING);
  const bent = CEILING + (1 - CEILING) * Math.tanh(over);
  return v < 0 ? -bent : bent;
}

/**
 * Brings a clip to `targetLufs` (-14 for the web, -23 for broadcast). Anything
 * the gain would push past -1 dBFS is bent through a tanh knee rather than
 * clipped, and rather than the whole clip being turned down to fit — a
 * normalise that silently misses its target is worse than a touch of
 * limiting on the two loudest transients.
 */
export function normalizeBuffer(buffer: AudioBuffer, targetLufs: number): AudioBuffer {
  const measured = loudness(buffer);
  if (!Number.isFinite(measured.lufs)) return copyBuffer(buffer);
  const gain = Math.pow(10, (targetLufs - measured.lufs) / 20);
  const out = likeBuffer(buffer);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const src = buffer.getChannelData(c);
    const dst = out.getChannelData(c);
    for (let i = 0; i < src.length; i++) dst[i] = softLimit(src[i] * gain);
  }
  return out;
}

/* ---------------------------------------------------------------------------
   Time stretch
--------------------------------------------------------------------------- */

const WSOLA_WINDOW = 2048;
const WSOLA_HOP = 512;
const WSOLA_SEARCH = 256;

export type StretchOptions = { window?: number; hop?: number; search?: number };

/**
 * Plain resample: reads the source at `rate` samples per output sample, so
 * the clip gets shorter and the pitch goes up, exactly like setting
 * `playbackRate` on a source node. Catmull-Rom interpolation rather than
 * linear, because linear interpolation of audio is a lowpass filter and a
 * sped-up clip should not also sound muffled.
 */
export function resampleBuffer(buffer: AudioBuffer, rate: number): AudioBuffer {
  const r = clamp(rate, 0.05, 16);
  const outLen = Math.max(1, Math.round(buffer.length / r));
  const out = createBuffer(buffer.numberOfChannels, outLen, buffer.sampleRate);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const src = buffer.getChannelData(c);
    const dst = out.getChannelData(c);
    const n = src.length;
    for (let i = 0; i < outLen; i++) {
      const pos = i * r;
      const k = Math.floor(pos);
      const t = pos - k;
      const p0 = src[k - 1 < 0 ? 0 : k - 1];
      const p1 = src[k < n ? k : n - 1];
      const p2 = src[k + 1 < n ? k + 1 : n - 1];
      const p3 = src[k + 2 < n ? k + 2 : n - 1];
      dst[i] =
        0.5 *
        (2 * p1 +
          (-p0 + p2) * t +
          (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t +
          (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t);
    }
  }
  return out;
}

/**
 * Changes a clip's speed by `rate` (2 = twice as fast).
 *
 * With `preservePitch`, a WSOLA overlap-add: each output window is taken from
 * the neighbourhood of its nominal position, at the offset whose overlap best
 * correlates with the natural continuation of the window before it. The
 * correlation is measured on a mono mix and the same offset is used for every
 * channel, so the stereo image survives the stretch — picking offsets per
 * channel is what makes naive stretchers sound like they are underwater.
 *
 * Without it, this is `resampleBuffer`.
 */
export function timeStretch(
  buffer: AudioBuffer,
  rate: number,
  preservePitch: boolean,
  opts: StretchOptions = {},
): AudioBuffer {
  const r = clamp(rate, 0.05, 16);
  if (Math.abs(r - 1) < 1e-4) return copyBuffer(buffer);
  if (!preservePitch) return resampleBuffer(buffer, r);

  const N = opts.window ?? WSOLA_WINDOW;
  const Hs = opts.hop ?? WSOLA_HOP;
  const search = opts.search ?? WSOLA_SEARCH;
  const Ha = Hs * r;
  const n = buffer.length;
  if (n < N * 2) return resampleBuffer(buffer, r);

  const outLen = Math.max(1, Math.round(n / r));
  const out = createBuffer(buffer.numberOfChannels, outLen, buffer.sampleRate);
  const win = hann(N);
  const mono = buffer.numberOfChannels === 1 ? buffer.getChannelData(0) : toMono(buffer);
  const channels = buffer.numberOfChannels;
  const dst: Float32Array[] = [];
  const src: Float32Array[] = [];
  for (let c = 0; c < channels; c++) {
    dst.push(out.getChannelData(c));
    src.push(buffer.getChannelData(c));
  }
  const norm = new Float32Array(outLen);
  const overlap = Hs;

  let prev = 0;
  const frames = Math.max(1, Math.ceil(outLen / Hs));
  for (let f = 0; f < frames; f++) {
    const synth = f * Hs;
    const nominal = Math.round(f * Ha);
    let p = nominal;

    if (f > 0) {
      // Reference: how the previous window would have continued.
      const ref = prev + Hs;
      let bestScore = -Infinity;
      let bestP = nominal;
      const lo = Math.max(0, nominal - search);
      const hi = Math.min(n - N - 1, nominal + search);
      for (let cand = lo; cand <= hi; cand++) {
        let num = 0;
        let den = 1e-9;
        for (let i = 0; i < overlap; i += 2) {
          const a = mono[ref + i] ?? 0;
          const b = mono[cand + i] ?? 0;
          num += a * b;
          den += b * b;
        }
        const score = num / Math.sqrt(den);
        if (score > bestScore) {
          bestScore = score;
          bestP = cand;
        }
      }
      p = bestP;
    }
    p = clamp(Math.round(p), 0, Math.max(0, n - N));

    for (let i = 0; i < N; i++) {
      const o = synth + i;
      if (o >= outLen) break;
      const w = win[i];
      for (let c = 0; c < channels; c++) {
        dst[c][o] += src[c][p + i] * w;
      }
      norm[o] += w;
    }
    prev = p;
  }

  // One window is applied on the way in and none on the way out, so the
  // reconstruction divisor is the sum of the window, not of its square.
  const floor = NORM_FLOOR * colaSum(win, Hs, false);
  for (let c = 0; c < channels; c++) {
    const d = dst[c];
    for (let i = 0; i < outLen; i++) d[i] /= norm[i] > floor ? norm[i] : floor;
  }
  return out;
}

/** A detached copy, so the pure functions never hand back their input. */
export function copyBuffer(buffer: AudioBuffer): AudioBuffer {
  const out = likeBuffer(buffer);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    out.getChannelData(c).set(buffer.getChannelData(c));
  }
  return out;
}
