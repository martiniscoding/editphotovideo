/**
 * The audio engine's public surface, in one place for the integrator.
 *
 * Preview and export share every processing function here deliberately: the
 * mixdown and `AudioPreview` both build their per-clip chain with
 * `buildClipGraph`, so what you scrub is what you download.
 */
export { FFT, hann, colaHann, nextPow2, isPow2 } from "./fft";
export {
  ENVELOPE_RATE,
  decodeAt,
  hasWebAudio,
  monoEnvelope,
  parseWavHeader,
  probeDuration,
  silentBuffer,
  streamWavMono,
} from "./decode";
export type { MonoTrack, WavInfo } from "./decode";
export {
  bucketCount,
  bucketMono,
  cachedWaveformFor,
  loudness,
  magnitudeAt,
  peakAt,
  rebucket,
  waveformCache,
  waveformFor,
  waveKey,
} from "./waveform";
export type {
  Loudness,
  Peak,
  WaveKeyInput,
  Waveform,
  WaveformCache,
  WaveformOptions,
} from "./waveform";
export {
  DEFAULT_COMPRESSOR,
  EQ_HIGH_HZ,
  EQ_LOW_HZ,
  EQ_MID_HZ,
  NEUTRAL_FX,
  applyFades,
  buildClipGraph,
  denoiseBuffer,
  fxFrom,
  normalizeBuffer,
  resampleBuffer,
  timeStretch,
} from "./graph";
export type { AudioFx, CompressorFx, StretchOptions } from "./graph";
export { copyBuffer } from "./dsp";
export {
  DEFAULT_TARGET_LUFS,
  audioBufferToWav,
  beatsOf,
  detectSilence,
  extractAudio,
  fxForClip,
  mixdown,
  renderCancellable,
  reverseBuffer,
  sliceBuffer,
  rampedClipAudio,
  prepareSegment,
} from "./mix";
export type { MixOptions, Span } from "./mix";
export { AudioPreview } from "./preview";
export type { AudioPreviewOptions } from "./preview";
export { dbToGain, gainToDb, createBuffer, likeBuffer, toMono } from "./util";
export { rampKey, warpToRamp } from "./warp";
