/**
 * The offline mixdown, and the file-level audio utilities around it.
 *
 * Everything the user hears comes from here: the exporter asks for a single
 * AudioBuffer of the whole timeline, and the preview uses the same per-clip
 * processing one clip at a time. There is no second mixer.
 *
 * Two decisions worth writing down.
 *
 * Each asset is decoded exactly once, into a cache keyed by asset id, and
 * every clip that uses it slices its own segment out. A talking-head edit is
 * commonly forty clips off three files; decoding per clip would be forty
 * decodes of the same megabytes.
 *
 * An OfflineAudioContext cannot be cancelled once `startRendering` is called.
 * So the render is broken up with `suspend()` at regular points on the
 * timeline: at each one we check the signal, and either resume or reject and
 * walk away. The context is then garbage — it drives no audio device, so an
 * abandoned one costs memory and nothing else, unlike a live AudioContext.
 */
import {
  clipDuration,
  clipRamp,
  projectDuration,
  type Clip,
  type Project,
  type Track,
} from "../types";
import { clipVoice, enhanceVoiceSync, voiceKey, voiceSettings } from "./clarity";
import { decodeAt } from "./decode";
import { denoiseBuffer, normalizeBuffer, timeStretch } from "./dsp";
import { NEUTRAL_FX, buildClipGraph, type AudioFx } from "./graph";
import { FFT, hann } from "./fft";
import { rampKey, warpToRamp } from "./warp";
import {
  abortError,
  clamp,
  createBuffer,
  gainToDb,
  throwIfAborted,
  toMono,
  yieldToUi,
} from "./util";

/** Web-standard target; the normalise button and the mixdown agree on it. */
export const DEFAULT_TARGET_LUFS = -14;

export type MixOptions = {
  /** Loudness target used by clips whose fx ask to be normalised. */
  targetLufs?: number;
  /** Per-clip effect overrides; defaults are derived from the Clip itself. */
  fxFor?: (clip: Clip, track: Track) => AudioFx;
};

/* ---------------------------------------------------------------------------
   Buffer surgery
--------------------------------------------------------------------------- */

/** A new buffer holding [from, to) seconds of `buffer`. */
export function sliceBuffer(
  buffer: AudioBuffer,
  from: number,
  to: number,
): AudioBuffer {
  const rate = buffer.sampleRate;
  const a = clamp(Math.floor(from * rate), 0, buffer.length);
  const b = clamp(Math.ceil(to * rate), a, buffer.length);
  const out = createBuffer(buffer.numberOfChannels, Math.max(1, b - a), rate);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    out.getChannelData(c).set(buffer.getChannelData(c).subarray(a, b));
  }
  return out;
}

/** Reverses a buffer in place and returns it. */
export function reverseBuffer(buffer: AudioBuffer): AudioBuffer {
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    buffer.getChannelData(c).reverse();
  }
  return buffer;
}

/**
 * The effects a clip implies when nobody has overridden them.
 *
 * `clip.fx` is merged in here rather than left to the caller, so a pan or an
 * EQ set in the inspector reaches the export without anyone having to
 * remember to pass an `fxFor` option.
 */
export function fxForClip(clip: Clip, track: Track): AudioFx {
  const fx = clip.fx ?? {};
  return {
    ...NEUTRAL_FX,
    eq: { ...NEUTRAL_FX.eq, ...(fx.eq ?? {}) },
    gain: clamp(clip.volume, 0, 4) * clamp(track.volume, 0, 4),
    fadeIn: Math.max(0, clip.audioFadeIn),
    fadeOut: Math.max(0, clip.audioFadeOut),
    pan: fx.pan ?? NEUTRAL_FX.pan,
    denoise: fx.denoise ?? NEUTRAL_FX.denoise,
    normalize: fx.normalize ?? NEUTRAL_FX.normalize,
    pitchPreserved: fx.pitchPreserved ?? NEUTRAL_FX.pitchPreserved,
  };
}

/* ---------------------------------------------------------------------------
   Speed ramps

   The warp itself lives in `warp.ts`; what is here is the composition — slice,
   reverse, denoise, normalise, then warp — because the mixdown and the
   preview must do those five things in exactly the same order.
--------------------------------------------------------------------------- */

/**
 * The clip's source slice, reversed if the clip is, with the sample-rewriting
 * effects applied. Still in *source* time: the speed warp comes after.
 *
 * The order is slice, reverse, denoise, **voice**, normalise, and each step is
 * where it is for a reason:
 *
 *  - Denoise before the voice chain. The chain's compressor and de-esser both
 *    set their thresholds from percentiles of the signal they are handed, and
 *    hiss raises those percentiles; on a noisy recording a chain fed the raw
 *    signal compresses the noise up between words instead of the voice.
 *  - The voice chain before an explicit normalise, so that a user who has
 *    asked for the project's loudness target gets it: the chain finishes at
 *    its own -16 LUFS, and `normalizeBuffer` then has the last word.
 *  - All of it before `warpToRamp`. A speed ramp resamples time, so a 5 ms
 *    compressor attack applied after the warp would be 2.5 ms of *source*
 *    where the ramp runs at 2x and 10 ms where it runs at 0.5x — the chain
 *    would behave differently depending on the speed curve drawn over it.
 *    Running it in source time means the ramp changes when the voice is
 *    heard, never how it was processed.
 */
export function prepareSegment(
  source: AudioBuffer,
  clip: Clip,
  fx: AudioFx,
  targetLufs: number,
): AudioBuffer {
  let segment = sliceBuffer(source, clip.inPoint, clip.outPoint);
  if (clip.reversed) reverseBuffer(segment);
  if (fx.denoise > 0) segment = denoiseBuffer(segment, fx.denoise);
  // "Make the voice clear". The synchronous entry point is the same code the
  // panel's "Check what it did" runs in slices, so the number the panel
  // quotes is the number the file gets.
  const voice = voiceSettings(clipVoice(clip));
  if (voice) segment = enhanceVoiceSync(segment, voice);
  if (fx.normalize) segment = normalizeBuffer(segment, targetLufs);
  return segment;
}

/**
 * Identifies the samples `prepareSegment` (plus the stretch or warp after it)
 * will produce for a clip.
 *
 * One function, used by the mixdown's segment cache, by the preview's
 * prepared-buffer cache and by its warp cache. Three hand-written keys is how
 * the preview ends up playing yesterday's buffer after a setting changes —
 * every input to the samples has to appear in every key, so there is one key.
 */
export function segmentKey(clip: Clip, fx: AudioFx): string {
  return [
    clip.assetId,
    clip.inPoint.toFixed(4),
    clip.outPoint.toFixed(4),
    clip.reversed ? "r" : "f",
    clip.speed.toFixed(4),
    fx.pitchPreserved ? "p" : "s",
    fx.denoise.toFixed(2),
    fx.normalize ? "n" : "-",
    voiceKey(clip),
    rampKey(clipRamp(clip)),
  ].join("|");
}

/**
 * A ramped clip's audio, in output time and ready to schedule at rate 1.
 *
 * The single entry point for ramped sound. `mixdown` calls it; so does
 * `AudioPreview`. If you are tempted to write a second one, read the note at
 * the top of `warp.ts` first — preview/export disagreement is the most
 * expensive bug class in this project.
 */
export function rampedClipAudio(
  source: AudioBuffer,
  clip: Clip,
  fx: AudioFx,
  targetLufs: number = DEFAULT_TARGET_LUFS,
): AudioBuffer {
  return warpToRamp(prepareSegment(source, clip, fx, targetLufs), clip, fx.pitchPreserved);
}

function audibleClips(project: Project): { clip: Clip; track: Track }[] {
  const tracks = new Map(project.tracks.map((t) => [t.id, t]));
  const out: { clip: Clip; track: Track }[] = [];
  for (const clip of project.clips) {
    const track = tracks.get(clip.trackId);
    if (!track || track.muted) continue;
    if (clip.muted || clip.volume <= 0 || track.volume <= 0) continue;
    if (clipDuration(clip) <= 0) continue;
    const asset = project.assets.find((a) => a.id === clip.assetId);
    if (asset && !asset.hasAudio) continue;
    out.push({ clip, track });
  }
  return out;
}

/* ---------------------------------------------------------------------------
   Mixdown
--------------------------------------------------------------------------- */

/**
 * Renders the project's audio to one buffer. Clips on muted tracks, muted
 * clips and assets with no audio are skipped; a project with nothing audible
 * still returns a correctly sized silent buffer, so the exporter never has to
 * special-case it.
 */
export async function mixdown(
  project: Project,
  blobs: Map<string, Blob>,
  sampleRate: number,
  channels: number,
  onProgress: (f: number) => void,
  signal: AbortSignal,
  options: MixOptions = {},
): Promise<AudioBuffer> {
  const rate = clamp(Math.round(sampleRate) || 48000, 8000, 96000);
  const ch = clamp(Math.round(channels) || 2, 1, 32);
  const duration = Math.max(projectDuration(project), project.duration, 0);
  const frames = Math.max(1, Math.ceil(duration * rate));
  throwIfAborted(signal);

  const items = audibleClips(project);
  if (items.length === 0 || duration <= 0) {
    onProgress(1);
    return createBuffer(ch, frames, rate);
  }

  // 1. Decode each distinct asset once. Half the progress bar lives here
  //    because on a long timeline decoding genuinely is half the work.
  const needed = Array.from(new Set(items.map((i) => i.clip.assetId)));
  const decoded = new Map<string, AudioBuffer | null>();
  for (let i = 0; i < needed.length; i++) {
    throwIfAborted(signal);
    const id = needed[i];
    const blob = blobs.get(id);
    decoded.set(id, blob ? await decodeAt(blob, rate, signal) : null);
    onProgress(((i + 1) / needed.length) * 0.5);
  }
  throwIfAborted(signal);

  let ctx: OfflineAudioContext;
  try {
    ctx = new OfflineAudioContext(ch, frames, rate);
  } catch {
    // No Web Audio: hand back silence rather than throwing into the exporter.
    onProgress(1);
    return createBuffer(ch, frames, rate);
  }

  const targetLufs = options.targetLufs ?? DEFAULT_TARGET_LUFS;
  // Processed segments are cached too: ten cuts of the same take at the same
  // speed are one stretch, not ten.
  const segments = new Map<string, AudioBuffer>();

  for (const { clip, track } of items) {
    throwIfAborted(signal);
    const source = decoded.get(clip.assetId);
    if (!source) continue;
    const fx = options.fxFor ? options.fxFor(clip, track) : fxForClip(clip, track);

    const ramp = clipRamp(clip);
    const key = segmentKey(clip, fx);

    let segment = segments.get(key);
    if (!segment) {
      if (ramp) {
        // A ramped clip comes back already in output time, warped by the same
        // integral that picks the picture's frames.
        segment = rampedClipAudio(source, clip, fx, targetLufs);
      } else {
        segment = prepareSegment(source, clip, fx, targetLufs);
        if (fx.pitchPreserved && Math.abs(clip.speed - 1) > 1e-4) {
          segment = timeStretch(segment, clip.speed, true);
        }
      }
      segments.set(key, segment);
      // Warping a long clip is seconds of work; hand the main thread back
      // between clips so a long mixdown never freezes the page.
      await yieldToUi();
      throwIfAborted(signal);
    }

    const node = ctx.createBufferSource();
    node.buffer = segment;
    // When the pitch is allowed to move, the rate change is free: the source
    // node resamples for us and no buffer is rewritten. A ramped clip is
    // never rate-shifted here — its buffer already runs in output time.
    let rateUsed = 1;
    if (!ramp && !fx.pitchPreserved && Math.abs(clip.speed - 1) > 1e-4) {
      rateUsed = clamp(clip.speed, 0.05, 16);
      node.playbackRate.value = rateUsed;
    }
    const when = Math.max(0, clip.start);
    const dur = Math.min(clipDuration(clip), Math.max(0, duration - when));
    if (dur <= 0) continue;
    buildClipGraph(ctx, node, fx, ctx.destination, when, dur);
    // `start`'s duration argument is measured in BUFFER time, which
    // playbackRate advances — so over `dur` output seconds the node consumes
    // `dur * rateUsed` seconds of buffer. Passing `dur` directly would cut a
    // 2x clip's audio off halfway through the picture. When the pitch is
    // preserved the buffer was already rewritten, so the rate is 1.
    node.start(when, 0, dur * rateUsed);
    node.stop(when + dur);
  }

  return renderCancellable(ctx, duration, rate, signal, (f) =>
    onProgress(0.5 + 0.5 * f),
  );
}

/**
 * Runs an OfflineAudioContext with checkpoints, so a long render can be
 * abandoned and can report progress. Checkpoints must land on a render
 * quantum (128 frames) or `suspend` rejects.
 */
export function renderCancellable(
  ctx: OfflineAudioContext,
  duration: number,
  rate: number,
  signal: AbortSignal,
  onProgress: (f: number) => void,
): Promise<AudioBuffer> {
  const quantum = 128 / rate;
  const steps = clamp(Math.ceil(duration / 0.5), 1, 200);
  const step = Math.max(quantum, duration / steps);

  let cancelled = false;
  for (let i = 1; i < steps; i++) {
    const at = Math.round((i * step) / quantum) * quantum;
    if (at <= 0 || at >= duration) continue;
    ctx.suspend(at).then(
      () => {
        if (signal.aborted) {
          cancelled = true;
          return; // Never resumed: startRendering simply never settles.
        }
        onProgress(at / duration);
        void ctx.resume();
      },
      () => {
        // A checkpoint that could not be scheduled is not worth failing over.
      },
    );
  }

  return new Promise<AudioBuffer>((resolve, reject) => {
    const stop = () => reject(abortError());
    if (signal.aborted) {
      stop();
      return;
    }
    signal.addEventListener("abort", stop, { once: true });
    ctx.startRendering().then(
      (buffer) => {
        signal.removeEventListener("abort", stop);
        if (cancelled) reject(abortError());
        else {
          onProgress(1);
          resolve(buffer);
        }
      },
      (err: unknown) => {
        signal.removeEventListener("abort", stop);
        reject(err instanceof Error ? err : new Error("Render failed"));
      },
    );
  });
}

/* ---------------------------------------------------------------------------
   WAV
--------------------------------------------------------------------------- */

/**
 * Writes a RIFF/WAVE file. 16-bit integer by default — what every tool on
 * earth reads — or 32-bit float, which is what you want when the mixdown is
 * going to be processed again and you would rather not quantise twice.
 */
export function audioBufferToWav(buffer: AudioBuffer, bitDepth: 16 | 32 = 16): Blob {
  const channels = buffer.numberOfChannels;
  const frames = buffer.length;
  const bytesPerSample = bitDepth === 32 ? 4 : 2;
  const blockAlign = channels * bytesPerSample;
  const dataBytes = frames * blockAlign;
  const header = 44;
  const out = new ArrayBuffer(header + dataBytes);
  const v = new DataView(out);

  const ascii = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i));
  };
  ascii(0, "RIFF");
  v.setUint32(4, 36 + dataBytes, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, bitDepth === 32 ? 3 : 1, true); // 3 = IEEE float
  v.setUint16(22, channels, true);
  v.setUint32(24, buffer.sampleRate, true);
  v.setUint32(28, buffer.sampleRate * blockAlign, true);
  v.setUint16(32, blockAlign, true);
  v.setUint16(34, bitDepth, true);
  ascii(36, "data");
  v.setUint32(40, dataBytes, true);

  const data: Float32Array[] = [];
  for (let c = 0; c < channels; c++) data.push(buffer.getChannelData(c));

  let off = header;
  if (bitDepth === 32) {
    for (let i = 0; i < frames; i++) {
      for (let c = 0; c < channels; c++) {
        v.setFloat32(off, data[c][i], true);
        off += 4;
      }
    }
  } else {
    for (let i = 0; i < frames; i++) {
      for (let c = 0; c < channels; c++) {
        const s = clamp(data[c][i], -1, 1);
        v.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
        off += 2;
      }
    }
  }
  return new Blob([out], { type: "audio/wav" });
}

/* ---------------------------------------------------------------------------
   Analysis
--------------------------------------------------------------------------- */

/** Pulls the audio track out of any media file. Null when there is none. */
export async function extractAudio(
  blob: Blob,
  signal?: AbortSignal | null,
  sampleRate = 48000,
): Promise<AudioBuffer | null> {
  try {
    return await decodeAt(blob, sampleRate, signal);
  } catch (e) {
    if (signal?.aborted) throw e;
    return null;
  }
}

export type Span = { start: number; end: number };

/**
 * Finds the silent stretches — the "remove silent gaps" button, which saves
 * more time on talking-head footage than every other feature here combined.
 *
 * Detection is on 20 ms RMS windows with a 100 ms hysteresis tail, so a
 * breath between words does not become a cut and a consonant does not
 * re-open the gate for one window.
 */
export function detectSilence(
  buffer: AudioBuffer,
  thresholdDb: number,
  minDuration: number,
): Span[] {
  const rate = buffer.sampleRate;
  const mono = toMono(buffer);
  const win = Math.max(1, Math.round(0.02 * rate));
  const tail = Math.max(1, Math.round(0.1 / 0.02));
  const windows = Math.floor(mono.length / win);
  const spans: Span[] = [];
  let runStart = -1;
  let loudStreak = 0;

  for (let w = 0; w < windows; w++) {
    let acc = 0;
    const base = w * win;
    for (let i = 0; i < win; i++) acc += mono[base + i] * mono[base + i];
    const quiet = gainToDb(Math.sqrt(acc / win)) < thresholdDb;

    if (quiet) {
      loudStreak = 0;
      if (runStart < 0) runStart = w;
    } else if (runStart >= 0) {
      loudStreak++;
      if (loudStreak >= tail) {
        const start = (runStart * win) / rate;
        const end = ((w - loudStreak + 1) * win) / rate;
        if (end - start >= minDuration) spans.push({ start, end });
        runStart = -1;
        loudStreak = 0;
      }
    }
  }
  if (runStart >= 0) {
    const start = (runStart * win) / rate;
    const end = buffer.duration;
    if (end - start >= minDuration) spans.push({ start, end });
  }
  return spans;
}

/** Analysis frame for onsets: 1024 at 44.1 kHz is ~23 ms, hop ~12 ms. */
const ONSET_FRAME = 1024;
const ONSET_HOP = 512;

/**
 * A beat grid from spectral flux, for snapping cuts to music.
 *
 * Flux (the sum of positive frame-to-frame magnitude changes) peaks on note
 * onsets. Peaks are picked against a local median rather than a fixed
 * threshold, so a track that gets louder in the chorus does not stop
 * producing beats, and a 100 ms refractory period keeps one drum hit from
 * registering as three.
 */
export function beatsOf(buffer: AudioBuffer): number[] {
  const rate = buffer.sampleRate;
  const mono = toMono(buffer);
  if (mono.length < ONSET_FRAME * 2) return [];

  const fft = new FFT(ONSET_FRAME);
  const win = hann(ONSET_FRAME);
  const bins = ONSET_FRAME / 2 + 1;
  const frame = new Float32Array(ONSET_FRAME);
  const mag = new Float32Array(bins);
  const prev = new Float32Array(bins);
  const frames = Math.floor((mono.length - ONSET_FRAME) / ONSET_HOP) + 1;
  const flux = new Float32Array(frames);

  for (let f = 0; f < frames; f++) {
    const base = f * ONSET_HOP;
    for (let i = 0; i < ONSET_FRAME; i++) frame[i] = mono[base + i] * win[i];
    fft.magnitudes(frame, mag);
    let acc = 0;
    for (let b = 0; b < bins; b++) {
      const d = mag[b] - prev[b];
      if (d > 0) acc += d;
      prev[b] = mag[b];
    }
    flux[f] = acc;
  }

  const span = 20; // ~0.25 s of context either side at 44.1 kHz
  const refractory = Math.max(1, Math.round(0.1 / (ONSET_HOP / rate)));
  const beats: number[] = [];
  const scratch: number[] = [];
  let last = -refractory;

  for (let f = 1; f < frames - 1; f++) {
    const lo = Math.max(0, f - span);
    const hi = Math.min(frames, f + span + 1);
    scratch.length = 0;
    for (let k = lo; k < hi; k++) scratch.push(flux[k]);
    scratch.sort((a, b) => a - b);
    const median = scratch[scratch.length >> 1];
    const threshold = median * 1.6 + 1e-6;
    if (
      flux[f] > threshold &&
      flux[f] >= flux[f - 1] &&
      flux[f] > flux[f + 1] &&
      f - last >= refractory
    ) {
      beats.push((f * ONSET_HOP) / rate);
      last = f;
    }
  }
  return beats;
}
