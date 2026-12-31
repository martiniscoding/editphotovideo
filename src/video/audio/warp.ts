/**
 * Warping a clip's audio onto its speed ramp.
 *
 * The picture resamples time through the ramp integral (`clipConsumed`), so
 * the sound has to walk the same curve or it desynchronises — and sound that
 * drifts away from the picture is worse than no sound at all.
 *
 * An `AudioBufferSourceNode` has one `playbackRate`, so a varying rate means
 * either a chain of segments each at its own rate, or rewriting the samples
 * against the curve. This does the second. Segments would need a splice every
 * thirty-odd milliseconds, and `start()` lands on the nearest sample frame, so
 * every splice is up to half a sample out of place — sixty faint clicks a
 * second that no amount of crossfading fully hides. Rewriting the buffer has
 * no splices at all: output sample i reads source position
 * `clipConsumed(clip, i / rate)`, the *same function* the renderer asks for
 * the frame at that instant. The mixdown and the preview both come through
 * here with the same inputs and get the same samples back.
 *
 * The cost is one buffer per ramped clip, built once and cached. On the
 * preview that happens off the scheduling path, as the pitch-preserved
 * stretch already did.
 */
import { clipConsumed, clipDuration, clipRamp, rampSpeedAt, type Clip, type SpeedRamp } from "../types";
import { hann } from "./fft";
import { clamp, createBuffer, toMono } from "./util";

/**
 * Below this ramp speed the clip is a freeze and its sound is gone: resampling
 * a held frame's audio reads the same few samples over and over, which is a
 * drone, not slow motion. The gate is on the *ramp multiplier*, not on the
 * effective rate, because that is the number the curve in the panel shows and
 * `MIN_RAMP_SPEED` (0.02, what a freeze is written as) is in those units.
 */
const RAMP_SILENT_BELOW = 0.05;
/** At and above this the clip plays at full level. */
const RAMP_AUDIBLE_ABOVE = 0.15;
/**
 * Shortest time the freeze gate may take to open or close. The speed curve
 * can step — `freezeAt` writes a `hold` that drops to a standstill between
 * one sample and the next — and a gain that steps with it is a click.
 */
const GATE_SLEW = 0.012;

/** Window and hop for the variable-rate WSOLA; matched to `dsp.ts`. */
const WSOLA_WINDOW = 2048;
const WSOLA_HOP = 512;
const WSOLA_SEARCH = 256;
/** Edge divisor floor, as a share of the steady-state window sum. */
const NORM_FLOOR = 0.15;

/** Identifies a ramp in a cache key. */
export function rampKey(ramp: SpeedRamp | null): string {
  if (!ramp) return "-";
  return ramp.points
    .map((p) => `${p.t.toFixed(4)}@${p.speed.toFixed(4)}${p.ease[0]}`)
    .join(",");
}

/**
 * Resamples (or WSOLAs) a source-time segment onto the clip's speed curve.
 * `segment` must already be sliced to the clip's in/out points and reversed if
 * the clip is, which is what `prepareSegment` in `mix.ts` does.
 */
export function warpToRamp(segment: AudioBuffer, clip: Clip, preservePitch: boolean): AudioBuffer {
  const rate = segment.sampleRate;
  const outLen = Math.max(1, Math.round(clipDuration(clip) * rate));
  const out = preservePitch
    ? wsolaAlongRamp(segment, clip, outLen)
    : resampleAlongRamp(segment, clip, outLen);
  applyFreezeGate(out, clip);
  return out;
}

/**
 * Reads the source at whatever position the ramp says, sample by sample.
 *
 * Catmull-Rom rather than linear, for the same reason `resampleBuffer` in
 * `dsp.ts` uses it: linear interpolation of audio is a lowpass filter, and a
 * sped-up clip should not also sound muffled. The pitch moves with the speed,
 * which is the classic ramp sound and what you get without `pitchPreserved`.
 */
function resampleAlongRamp(segment: AudioBuffer, clip: Clip, outLen: number): AudioBuffer {
  const rate = segment.sampleRate;
  const channels = segment.numberOfChannels;
  const out = createBuffer(channels, outLen, rate);
  const src: Float32Array[] = [];
  const dst: Float32Array[] = [];
  for (let c = 0; c < channels; c++) {
    src.push(segment.getChannelData(c));
    dst.push(out.getChannelData(c));
  }
  const n = segment.length;

  for (let i = 0; i < outLen; i++) {
    // The one line that matters: the same mapping the renderer uses to pick
    // the frame for this instant.
    const pos = clipConsumed(clip, i / rate) * rate;
    const k = Math.floor(pos);
    const t = pos - k;
    const i0 = k - 1 < 0 ? 0 : k - 1;
    const i1 = k < n ? k : n - 1;
    const i2 = k + 1 < n ? k + 1 : n - 1;
    const i3 = k + 2 < n ? k + 2 : n - 1;
    for (let c = 0; c < channels; c++) {
      const s = src[c];
      const p0 = s[i0];
      const p1 = s[i1];
      const p2 = s[i2];
      const p3 = s[i3];
      dst[c][i] =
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
 * WSOLA with a read pointer that follows the ramp instead of advancing by a
 * fixed analysis hop: the pitch stays put while the speed varies.
 *
 * It is the same overlap-add as `timeStretch` in `dsp.ts` — same window, same
 * hop, same search radius, same mono-correlation so the stereo image survives
 * — with one difference: the nominal read position for output frame f is
 * `clipConsumed(clip, f·Hs / rate)` rather than `f·Hs·rate`. Everything the
 * constant-rate stretcher does is the special case where the ramp is flat.
 */
function wsolaAlongRamp(segment: AudioBuffer, clip: Clip, outLen: number): AudioBuffer {
  const rate = segment.sampleRate;
  const n = segment.length;
  const N = WSOLA_WINDOW;
  const Hs = WSOLA_HOP;
  if (n < N * 2) return resampleAlongRamp(segment, clip, outLen);

  const channels = segment.numberOfChannels;
  const out = createBuffer(channels, outLen, rate);
  const win = hann(N);
  const mono = channels === 1 ? segment.getChannelData(0) : toMono(segment);
  const src: Float32Array[] = [];
  const dst: Float32Array[] = [];
  for (let c = 0; c < channels; c++) {
    src.push(segment.getChannelData(c));
    dst.push(out.getChannelData(c));
  }
  const norm = new Float32Array(outLen);
  const frames = Math.max(1, Math.ceil(outLen / Hs));
  let prev = 0;

  for (let f = 0; f < frames; f++) {
    const synth = f * Hs;
    const nominal = Math.round(clipConsumed(clip, synth / rate) * rate);
    let p = nominal;

    if (f > 0) {
      // Reference: how the previous window would have continued.
      const ref = prev + Hs;
      let bestScore = -Infinity;
      let bestP = nominal;
      const lo = Math.max(0, nominal - WSOLA_SEARCH);
      const hi = Math.min(n - N - 1, nominal + WSOLA_SEARCH);
      for (let cand = lo; cand <= hi; cand++) {
        let num = 0;
        let den = 1e-9;
        for (let i = 0; i < Hs; i += 2) {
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
      for (let c = 0; c < channels; c++) dst[c][o] += src[c][p + i] * w;
      norm[o] += w;
    }
    prev = p;
  }

  // One window on the way in and none on the way out, so the reconstruction
  // divisor is the sum of the window, not of its square. The floor is what
  // stops the first and last window — where only one frame contributes —
  // from being divided by nearly zero and spiking.
  const acc = new Float32Array(Hs);
  for (let i = 0; i < N; i++) acc[i % Hs] += win[i];
  let steady = 0;
  for (let i = 0; i < Hs; i++) steady = Math.max(steady, acc[i]);
  const floor = NORM_FLOOR * (steady || 1);
  for (let c = 0; c < channels; c++) {
    const d = dst[c];
    for (let i = 0; i < outLen; i++) d[i] /= norm[i] > floor ? norm[i] : floor;
  }
  return out;
}

/**
 * Fades the clip out over the parts of the ramp that are a standstill.
 *
 * Built as a gain envelope rather than by zeroing samples, and rate-limited in
 * both directions, so a `hold` point that drops the speed to a standstill in
 * one sample still fades over 12 ms. The backward pass is what makes the
 * close anticipatory: the gain is already on its way down when the freeze
 * arrives, instead of catching up 12 ms late.
 */
function applyFreezeGate(buffer: AudioBuffer, clip: Clip): void {
  const ramp = clipRamp(clip);
  if (!ramp) return;
  const rate = buffer.sampleRate;
  const n = buffer.length;
  const gate = new Float32Array(n);
  let anyGated = false;

  const span = RAMP_AUDIBLE_ABOVE - RAMP_SILENT_BELOW;
  for (let i = 0; i < n; i++) {
    const s = rampSpeedAt(ramp, i / rate);
    let g: number;
    if (s >= RAMP_AUDIBLE_ABOVE) g = 1;
    else if (s <= RAMP_SILENT_BELOW) {
      g = 0;
      anyGated = true;
    } else {
      // Equal power across the band, so the fall sounds linear in loudness.
      g = Math.sin((((s - RAMP_SILENT_BELOW) / span) * Math.PI) / 2);
      anyGated = true;
    }
    gate[i] = g;
  }
  if (!anyGated) return;

  const step = 1 / Math.max(1, GATE_SLEW * rate);
  for (let i = 1; i < n; i++) {
    const cap = gate[i - 1] + step;
    if (gate[i] > cap) gate[i] = cap;
  }
  for (let i = n - 2; i >= 0; i--) {
    const cap = gate[i + 1] + step;
    if (gate[i] > cap) gate[i] = cap;
  }
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const d = buffer.getChannelData(c);
    for (let i = 0; i < n; i++) d[i] *= gate[i];
  }
}

