/**
 * Getting samples out of a file, cheaply.
 *
 * The non-obvious decision is how we keep a 90-minute file from eating the
 * tab. You cannot byte-slice an MP4 or an Ogg and decode the pieces — the
 * frames are interleaved and the decoder is stateful — so the usual advice to
 * "decode in chunks" does not apply to a compressed container. What does work
 * is the spec's own rule that `decodeAudioData` resamples to the context's
 * sample rate: decoding into an 8 kHz OfflineAudioContext gives us a 90-minute
 * envelope in about 43 MB per channel instead of 1 GB, with no extra code.
 *
 * For WAV, where slicing genuinely is possible, there is a real streaming
 * path: the header is parsed, the data chunk is read a few megabytes at a
 * time, and each slice is peak-decimated straight into the 8 kHz mono track.
 * Nothing beyond one slice is ever resident.
 */
import { clamp, createBuffer, throwIfAborted, yieldToUi } from "./util";

/** Lowest rate an OfflineAudioContext will accept; plenty for an envelope. */
export const ENVELOPE_RATE = 8000;

export function hasWebAudio(): boolean {
  return (
    typeof OfflineAudioContext === "function" || typeof AudioContext === "function"
  );
}

/**
 * `decodeAudioData` is promise-based everywhere current, but Safari kept the
 * callback form for years and still accepts both. Normalise to a promise and
 * resolve to null rather than throwing, so "this file has no audio" is a
 * value and not an exception (house rule 3).
 */
function decodeInto(
  ctx: BaseAudioContext,
  bytes: ArrayBuffer,
): Promise<AudioBuffer | null> {
  return new Promise((resolve) => {
    let settled = false;
    const ok = (b: AudioBuffer) => {
      if (!settled) {
        settled = true;
        resolve(b);
      }
    };
    const fail = () => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    };
    try {
      const r = ctx.decodeAudioData(bytes, ok, fail);
      if (r && typeof r.then === "function") r.then(ok, fail);
    } catch {
      fail();
    }
  });
}

/**
 * Decodes a whole file at `sampleRate`. Returns null when the file holds no
 * audio the browser can read. The OfflineAudioContext used for decoding is
 * never started, so it owns no audio device and needs no close().
 */
export async function decodeAt(
  blob: Blob,
  sampleRate: number,
  signal?: AbortSignal | null,
): Promise<AudioBuffer | null> {
  if (!hasWebAudio()) return null;
  throwIfAborted(signal);
  let bytes: ArrayBuffer;
  try {
    bytes = await blob.arrayBuffer();
  } catch {
    return null;
  }
  throwIfAborted(signal);
  let ctx: OfflineAudioContext;
  try {
    ctx = new OfflineAudioContext(1, 1, clamp(sampleRate, 8000, 96000));
  } catch {
    return null;
  }
  const buf = await decodeInto(ctx, bytes);
  throwIfAborted(signal);
  return buf;
}

/* ---------------------------------------------------------------------------
   WAV: the one format we can genuinely stream
--------------------------------------------------------------------------- */

export type WavInfo = {
  dataOffset: number;
  dataLength: number;
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  /** 1 = integer PCM, 3 = IEEE float. Anything else we decline. */
  format: number;
};

/** Parses a RIFF/WAVE header out of the first few kilobytes. */
export function parseWavHeader(head: ArrayBuffer): WavInfo | null {
  const v = new DataView(head);
  if (v.byteLength < 44) return null;
  const tag = (o: number) =>
    String.fromCharCode(
      v.getUint8(o),
      v.getUint8(o + 1),
      v.getUint8(o + 2),
      v.getUint8(o + 3),
    );
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;
  let p = 12;
  let fmt: Omit<WavInfo, "dataOffset" | "dataLength"> | null = null;
  while (p + 8 <= v.byteLength) {
    const id = tag(p);
    const size = v.getUint32(p + 4, true);
    const body = p + 8;
    if (id === "fmt " && body + 16 <= v.byteLength) {
      let format = v.getUint16(body, true);
      const channels = v.getUint16(body + 2, true);
      const sampleRate = v.getUint32(body + 4, true);
      const bitsPerSample = v.getUint16(body + 14, true);
      // WAVE_FORMAT_EXTENSIBLE carries the real tag in its sub-format GUID.
      if (format === 0xfffe && body + 26 <= v.byteLength) {
        format = v.getUint16(body + 24, true);
      }
      fmt = { format, channels, sampleRate, bitsPerSample };
    } else if (id === "data") {
      if (!fmt) return null;
      return { ...fmt, dataOffset: body, dataLength: size };
    }
    p = body + size + (size & 1);
  }
  return null;
}

function readSample(
  v: DataView,
  off: number,
  bits: number,
  format: number,
): number {
  if (format === 3) {
    return bits === 64 ? v.getFloat64(off, true) : v.getFloat32(off, true);
  }
  if (bits === 8) return (v.getUint8(off) - 128) / 128;
  if (bits === 16) return v.getInt16(off, true) / 32768;
  if (bits === 24) {
    const b0 = v.getUint8(off);
    const b1 = v.getUint8(off + 1);
    const b2 = v.getUint8(off + 2);
    let x = b0 | (b1 << 8) | (b2 << 16);
    if (x & 0x800000) x -= 0x1000000;
    return x / 8388608;
  }
  if (bits === 32) return v.getInt32(off, true) / 2147483648;
  return 0;
}

export type MonoTrack = { data: Float32Array; sampleRate: number; duration: number };

/**
 * Streams a WAV down to a mono track at ~`targetRate`, a few megabytes at a
 * time. Decimation keeps the sample of largest magnitude in each window rather
 * than the mean, because a waveform that averages away transients is a lie.
 */
export async function streamWavMono(
  blob: Blob,
  targetRate: number,
  signal?: AbortSignal | null,
  onProgress?: (f: number) => void,
): Promise<MonoTrack | null> {
  let head: ArrayBuffer;
  try {
    head = await blob.slice(0, Math.min(blob.size, 65536)).arrayBuffer();
  } catch {
    return null;
  }
  const info = parseWavHeader(head);
  if (!info) return null;
  if (info.format !== 1 && info.format !== 3) return null;
  const bytesPerSample = info.bitsPerSample >> 3;
  if (bytesPerSample < 1 || info.channels < 1) return null;
  const frameBytes = bytesPerSample * info.channels;
  const end = Math.min(blob.size, info.dataOffset + (info.dataLength || blob.size));
  const totalFrames = Math.floor((end - info.dataOffset) / frameBytes);
  if (totalFrames <= 0) return null;

  const ratio = Math.max(1, info.sampleRate / targetRate);
  const outRate = info.sampleRate / ratio;
  const outLen = Math.max(1, Math.ceil(totalFrames / ratio));
  const out = new Float32Array(outLen);

  const SLICE = 4 << 20; // 4 MiB: big enough to amortise, small enough to free
  let pos = info.dataOffset;
  let frameIndex = 0;
  let outIndex = 0;
  let best = 0;
  let bestAbs = -1;
  let nextBoundary = ratio;
  let carry = new Uint8Array(0);

  while (pos < end) {
    throwIfAborted(signal);
    const stop = Math.min(end, pos + SLICE);
    const raw = new Uint8Array(await blob.slice(pos, stop).arrayBuffer());
    pos = stop;
    let chunk = raw;
    if (carry.length) {
      chunk = new Uint8Array(carry.length + raw.length);
      chunk.set(carry, 0);
      chunk.set(raw, carry.length);
    }
    const usable = Math.floor(chunk.length / frameBytes) * frameBytes;
    carry = chunk.slice(usable);
    const view = new DataView(chunk.buffer, chunk.byteOffset, usable);
    for (let o = 0; o < usable; o += frameBytes) {
      let sum = 0;
      for (let c = 0; c < info.channels; c++) {
        sum += readSample(
          view,
          o + c * bytesPerSample,
          info.bitsPerSample,
          info.format,
        );
      }
      const s = sum / info.channels;
      const a = s < 0 ? -s : s;
      if (a > bestAbs) {
        bestAbs = a;
        best = s;
      }
      frameIndex++;
      if (frameIndex >= nextBoundary) {
        if (outIndex < outLen) out[outIndex++] = best;
        bestAbs = -1;
        best = 0;
        nextBoundary += ratio;
      }
    }
    onProgress?.(Math.min(1, (pos - info.dataOffset) / (end - info.dataOffset)));
    await yieldToUi();
  }
  if (bestAbs >= 0 && outIndex < outLen) out[outIndex++] = best;

  return {
    data: out.subarray(0, Math.max(1, outIndex)),
    sampleRate: outRate,
    duration: totalFrames / info.sampleRate,
  };
}

/**
 * Mono envelope track for a file of any type, at ~8 kHz. Prefers the streaming
 * WAV path, falls back to a resample-on-decode, and returns null when the file
 * carries no audio.
 */
export async function monoEnvelope(
  blob: Blob,
  signal?: AbortSignal | null,
  onProgress?: (f: number) => void,
): Promise<MonoTrack | null> {
  const streamed = await streamWavMono(blob, ENVELOPE_RATE, signal, onProgress);
  if (streamed) return streamed;
  const buf = await decodeAt(blob, ENVELOPE_RATE, signal);
  if (!buf) return null;
  const n = buf.length;
  const data = new Float32Array(n);
  const ch = buf.numberOfChannels;
  for (let c = 0; c < ch; c++) {
    const src = buf.getChannelData(c);
    for (let i = 0; i < n; i++) data[i] += src[i];
  }
  if (ch > 1) for (let i = 0; i < n; i++) data[i] /= ch;
  onProgress?.(1);
  return { data, sampleRate: buf.sampleRate, duration: buf.duration };
}

/** Duration of a media file without decoding it, via a throwaway element. */
export function probeDuration(blob: Blob): Promise<number> {
  return new Promise((resolve) => {
    if (typeof document === "undefined") {
      resolve(0);
      return;
    }
    const url = URL.createObjectURL(blob);
    const el = document.createElement("audio");
    let done = false;
    const finish = (d: number) => {
      if (done) return;
      done = true;
      el.removeAttribute("src");
      el.load();
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(d) ? d : 0);
    };
    el.preload = "metadata";
    el.onloadedmetadata = () => finish(el.duration);
    el.onerror = () => finish(0);
    setTimeout(() => finish(el.duration || 0), 8000);
    el.src = url;
  });
}

/** An empty buffer of a given length; handy when a decode comes back null. */
export function silentBuffer(
  channels: number,
  seconds: number,
  sampleRate: number,
): AudioBuffer {
  return createBuffer(channels, Math.ceil(seconds * sampleRate), sampleRate);
}
