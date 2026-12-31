/**
 * How much silence an audio encoder puts in front of the sound.
 *
 * Every transform codec needs a lead-in: AAC's MDCT has to see a window
 * before it can emit the first valid frame, so the first samples that come
 * back out of the decoder are not the first samples that went in. The offset
 * is the encoder's *priming delay*, and it is real audio data in the
 * bitstream — the container has to say "skip this much" or every player
 * presents the padding as if it were the start of the take. At 48 kHz the
 * delay measured here is 44 ms, which is squarely in the range where a
 * viewer sees the lips move before they hear the word.
 *
 * Two things make this worth measuring instead of hardcoding.
 *
 * 1. **WebCodecs does not report it.** `AudioEncoder` hands out chunks whose
 *    timestamps are copied from the input, so chunk 0 claims to start at the
 *    same instant as the audio we fed in, which is exactly the lie. Nothing
 *    in `decoderConfig` carries the number either.
 *
 * 2. **The number is the platform's, not the spec's.** Chrome on macOS goes
 *    through AudioToolbox and primes 2112 samples; builds that use the
 *    bundled AAC encoder prime 1024; other browsers and other codecs differ
 *    again. A constant that is right on one machine is a 20 ms error on the
 *    next, in the opposite direction — worse than doing nothing.
 *
 * So the delay is measured, once per codec configuration, by encoding a
 * known chirp and decoding it straight back: the lag between what went in
 * and what came out *is* the number the container needs. Running the signal
 * through `AudioDecoder` as well as `AudioEncoder` is deliberate, because it
 * measures what is left undeclared rather than what the codec does
 * internally. Opus carries its pre-skip in the `OpusHead` that rides along
 * in `decoderConfig.description`, the decoder honours it, and this probe
 * correctly reports 0 — there is nothing for the container to fix. AAC has
 * no such field, the decoder cannot know, and the probe reports the full
 * 2112.
 *
 * A chirp is used rather than a click or a noise burst because transform
 * codecs smear transients across a whole window (pre-echo), which moves an
 * onset detector by up to a window's width, while a continuous sweep is
 * reproduced almost exactly and cross-correlates to a sharp, unambiguous
 * peak one sample wide.
 */

/** Priming, in samples, for each configuration we have already measured. */
const measured = new Map<string, number>();
/** Probes in flight, so two exports starting at once measure once. */
const pending = new Map<string, Promise<number>>();

/**
 * The memo key. Codec strings vary in their profile suffix between the
 * encoder config we ask for ("mp4a.40.2") and what a `decoderConfig` reports,
 * so only the family is used; priming is a property of the implementation,
 * not of the profile or the bitrate.
 */
function keyFor(codec: string, sampleRate: number, channels: number): string {
  const family = codec.toLowerCase().split(".")[0];
  return `${family}|${Math.round(sampleRate)}|${Math.round(channels)}`;
}

/**
 * What a previous `measureAudioPriming` found for this configuration, in
 * samples, or 0 if nothing has measured it.
 *
 * The muxers call this because they cannot do the asynchronous work
 * themselves — `finish()` is synchronous and has to stay that way. The
 * ordering is not a hope: an encoded chunk cannot exist unless an
 * `AudioTrackEncoder` was created for it, and creating one awaits the probe.
 * A muxer fed chunks from somewhere else simply gets 0 and writes the file
 * the way it did before this module existed.
 */
export function knownAudioPriming(
  codec: string,
  sampleRate: number,
  channels: number,
): number {
  return measured.get(keyFor(codec, sampleRate, channels)) ?? 0;
}

/**
 * Measure this encoder configuration's priming delay in samples. Memoised;
 * safe to call on every export. Returns 0 if anything at all goes wrong,
 * which leaves the caller exactly where it would have been without a
 * measurement rather than writing a wrong number into the file.
 */
export function measureAudioPriming(config: AudioEncoderConfig): Promise<number> {
  const rate = Math.round(config.sampleRate);
  const channels = Math.max(1, Math.round(config.numberOfChannels));
  const key = keyFor(config.codec, rate, channels);
  const done = measured.get(key);
  if (done !== undefined) return Promise.resolve(done);
  const inFlight = pending.get(key);
  if (inFlight) return inFlight;

  const run = probe(config, rate, channels)
    .catch(() => 0)
    .then((n) => {
      measured.set(key, n);
      pending.delete(key);
      return n;
    });
  pending.set(key, run);
  return run;
}

/* ---------------------------------------------------------------------------
   The probe
--------------------------------------------------------------------------- */

/** Geometry of the test signal, all derived from the sample rate. */
function planFor(rate: number): { window: number; maxLag: number; start: number; total: number } {
  // 100 ms of search covers every priming delay any shipping encoder has;
  // the window is long enough that the chirp sweeps well across it, which is
  // what makes the correlation peak narrow.
  const maxLag = Math.min(4800, Math.max(256, Math.round(rate * 0.1)));
  const window = Math.min(4096, Math.max(512, Math.round(rate * 0.085)));
  const start = Math.max(64, Math.round(rate * 0.05));
  const total = start + window + maxLag + Math.round(rate * 0.03);
  return { window, maxLag, start, total };
}

/** A linear chirp. Cheap to generate, reproduced faithfully by every codec. */
function chirp(n: number, rate: number): Float32Array {
  const f0 = 200;
  const f1 = Math.min(6000, rate * 0.35);
  const seconds = n / rate;
  const k = (f1 - f0) / Math.max(1e-6, seconds);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    // Phase of a linear sweep is the integral of the frequency.
    out[i] = 0.4 * Math.sin(2 * Math.PI * (f0 * t + 0.5 * k * t * t));
  }
  return out;
}

async function probe(
  config: AudioEncoderConfig,
  rate: number,
  channels: number,
): Promise<number> {
  if (typeof AudioEncoder === "undefined" || typeof AudioDecoder === "undefined") return 0;
  const plan = planFor(rate);
  const signal = chirp(plan.total, rate);

  const { chunks, decoderConfig } = await encodeProbe(config, rate, channels, signal);
  if (chunks.length === 0) return 0;
  const decoded = await decodeProbe(config.codec, rate, channels, decoderConfig, chunks);
  if (decoded === null) return 0;

  return correlate(signal, decoded, plan.start, plan.window, plan.maxLag);
}

type ProbeChunk = { type: EncodedAudioChunkType; timestamp: number; duration: number | null; data: Uint8Array };

async function encodeProbe(
  config: AudioEncoderConfig,
  rate: number,
  channels: number,
  signal: Float32Array,
): Promise<{ chunks: ProbeChunk[]; decoderConfig: AudioDecoderConfig | null }> {
  const chunks: ProbeChunk[] = [];
  let decoderConfig: AudioDecoderConfig | null = null;
  let failed = false;

  const enc = new AudioEncoder({
    output: (chunk, meta) => {
      if (meta?.decoderConfig && !decoderConfig) decoderConfig = meta.decoderConfig;
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      chunks.push({ type: chunk.type, timestamp: chunk.timestamp, duration: chunk.duration, data });
    },
    error: () => {
      failed = true;
    },
  });

  try {
    enc.configure(config);
    const frame = 1024;
    const scratch = new Float32Array(frame * channels);
    for (let off = 0; off < signal.length && !failed; off += frame) {
      const n = Math.min(frame, signal.length - off);
      // "f32-planar" is channel after channel, and every channel gets the
      // same chirp — a mono probe would not exercise a stereo configuration.
      for (let c = 0; c < channels; c++) {
        for (let i = 0; i < n; i++) scratch[c * n + i] = signal[off + i];
      }
      const data = new AudioData({
        format: "f32-planar",
        sampleRate: rate,
        numberOfFrames: n,
        numberOfChannels: channels,
        timestamp: Math.round((off * 1e6) / rate),
        data: scratch.subarray(0, n * channels),
      });
      try {
        enc.encode(data);
      } finally {
        data.close();
      }
    }
    if (!failed) await enc.flush();
  } catch {
    return { chunks: [], decoderConfig: null };
  } finally {
    try {
      if (enc.state !== "closed") enc.close();
    } catch {
      /* already torn down */
    }
  }

  return failed ? { chunks: [], decoderConfig: null } : { chunks, decoderConfig };
}

async function decodeProbe(
  codec: string,
  rate: number,
  channels: number,
  decoderConfig: AudioDecoderConfig | null,
  chunks: ProbeChunk[],
): Promise<Float32Array | null> {
  const planes: Float32Array[] = [];
  let failed = false;

  const dec = new AudioDecoder({
    output: (frame) => {
      // Only channel 0 is needed: every channel carries the same chirp.
      try {
        const plane = new Float32Array(frame.numberOfFrames);
        frame.copyTo(plane, { planeIndex: 0, format: "f32-planar" });
        planes.push(plane);
      } catch {
        failed = true;
      } finally {
        frame.close();
      }
    },
    error: () => {
      failed = true;
    },
  });

  try {
    const cfg: AudioDecoderConfig = {
      codec: decoderConfig?.codec ?? codec,
      sampleRate: decoderConfig?.sampleRate ?? rate,
      numberOfChannels: decoderConfig?.numberOfChannels ?? channels,
    };
    if (decoderConfig?.description) cfg.description = decoderConfig.description;
    dec.configure(cfg);
    for (const c of chunks) {
      if (failed) break;
      dec.decode(
        new EncodedAudioChunk({
          type: c.type,
          timestamp: c.timestamp,
          ...(c.duration === null ? {} : { duration: c.duration }),
          data: c.data,
        }),
      );
    }
    if (!failed) await dec.flush();
  } catch {
    return null;
  } finally {
    try {
      if (dec.state !== "closed") dec.close();
    } catch {
      /* already torn down */
    }
  }

  if (failed || planes.length === 0) return null;
  let total = 0;
  for (const p of planes) total += p.length;
  const out = new Float32Array(total);
  let at = 0;
  for (const p of planes) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/**
 * The lag, in samples, at which `test` best matches a window of `ref`.
 *
 * Normalised cross-correlation, so a codec that changed the level does not
 * move the answer. A few negative lags are searched as well: a sane encoder
 * never returns audio *early*, so a peak below zero means the measurement is
 * not to be trusted, and the caller gets 0.
 */
function correlate(
  ref: Float32Array,
  test: Float32Array,
  start: number,
  window: number,
  maxLag: number,
): number {
  const minLag = -32;
  if (test.length < start + window + maxLag) return 0;

  let refNorm = 0;
  for (let i = 0; i < window; i++) refNorm += ref[start + i] * ref[start + i];
  refNorm = Math.sqrt(refNorm);
  if (refNorm <= 0) return 0;

  let bestLag = 0;
  let bestScore = -2;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const base = start + lag;
    if (base < 0) continue;
    let dot = 0;
    let energy = 0;
    for (let i = 0; i < window; i++) {
      const t = test[base + i];
      dot += ref[start + i] * t;
      energy += t * t;
    }
    if (energy <= 0) continue;
    const score = dot / (refNorm * Math.sqrt(energy));
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  // A clean match on a chirp sits above 0.99; anything under 0.5 means the
  // codec mangled the probe and the peak is noise. A peak pinned to the end
  // of the search means the real delay is off the end of it. Both are
  // reported as "no measurement" rather than as a number.
  if (bestScore < 0.5 || bestLag < 0 || bestLag >= maxLag) return 0;
  return bestLag;
}
