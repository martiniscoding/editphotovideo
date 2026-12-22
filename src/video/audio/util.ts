/**
 * Small shared helpers for the audio engine.
 *
 * The one non-obvious decision: every AudioBuffer this engine produces is made
 * through `createBuffer` rather than `ctx.createBuffer`, because the offline
 * processors (denoise, normalise, time-stretch) are pure functions that must
 * not own — or leak — an AudioContext. A spare unstarted OfflineAudioContext is
 * kept as a factory only for the browsers that lack the `new AudioBuffer()`
 * constructor; an OfflineAudioContext that never renders holds no audio device.
 */

/** Thrown when an AbortSignal fires. Matches the platform's own abort error. */
export function abortError(): DOMException {
  return new DOMException("Aborted", "AbortError");
}

export function isAbort(e: unknown): boolean {
  return e instanceof DOMException && e.name === "AbortError";
}

export function throwIfAborted(signal?: AbortSignal | null): void {
  if (signal?.aborted) throw abortError();
}

/** Hands the main thread back so a long loop never blocks paint (house rule 4). */
export function yieldToUi(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

export const dbToGain = (db: number): number => Math.pow(10, db / 20);
export const gainToDb = (g: number): number =>
  20 * Math.log10(Math.max(1e-10, g));

export const clamp = (v: number, lo: number, hi: number): number =>
  v < lo ? lo : v > hi ? hi : v;

let factory: OfflineAudioContext | null = null;

/**
 * Allocates a silent AudioBuffer without needing a live AudioContext.
 * Returns null only when the browser has no Web Audio at all, which the
 * callers treat as "audio unavailable" rather than crashing.
 */
export function createBuffer(
  channels: number,
  length: number,
  sampleRate: number,
): AudioBuffer {
  const ch = Math.max(1, Math.floor(channels));
  const len = Math.max(1, Math.floor(length));
  const rate = clamp(sampleRate || 48000, 3000, 384000);
  if (typeof AudioBuffer === "function") {
    try {
      return new AudioBuffer({
        numberOfChannels: ch,
        length: len,
        sampleRate: rate,
      });
    } catch {
      // Fall through to the OfflineAudioContext factory.
    }
  }
  if (!factory) factory = new OfflineAudioContext(1, 1, 48000);
  return factory.createBuffer(ch, len, rate);
}

/** Copies a buffer's shape; channel data starts silent. */
export function likeBuffer(src: AudioBuffer, length = src.length): AudioBuffer {
  return createBuffer(src.numberOfChannels, length, src.sampleRate);
}

/** Mono sum of a buffer, allocated fresh. Used by every analyser here. */
export function toMono(buffer: AudioBuffer): Float32Array {
  const n = buffer.length;
  const out = new Float32Array(n);
  const ch = buffer.numberOfChannels;
  for (let c = 0; c < ch; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < n; i++) out[i] += data[i];
  }
  if (ch > 1) {
    const inv = 1 / ch;
    for (let i = 0; i < n; i++) out[i] *= inv;
  }
  return out;
}

/**
 * Resolves when the signal fires, so a render loop can race it. The listener is
 * removed on settle; a dangling listener on a long-lived signal is a leak.
 */
export function onAbort(
  signal: AbortSignal | undefined | null,
  fn: () => void,
): () => void {
  if (!signal) return () => {};
  if (signal.aborted) {
    fn();
    return () => {};
  }
  signal.addEventListener("abort", fn, { once: true });
  return () => signal.removeEventListener("abort", fn);
}
