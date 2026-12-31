/**
 * Container conversion without re-encoding.
 *
 * MP4 and MOV are the same format wearing different hats: both are ISO base
 * media files, both hold a `moov` describing tracks and an `mdat` holding the
 * media, and the differences amount to a brand in the `ftyp`, the layout of
 * the metadata box and the MIME type. So converting between them does not
 * need a decoder at all. We read the compressed samples out of one container
 * and write the same bytes into the other.
 *
 * That matters for more than speed, though the speed is the part people
 * notice — a 2 GB file converts in the time it takes to read it, rather than
 * the twenty minutes a decode-and-re-encode would cost. The real win is that
 * the output is *bit-identical* in its picture and sound. Generational loss is
 * the thing that quietly ruins a file that gets converted twice, and here
 * there is none to have.
 *
 * Two details carry the whole correctness of this module.
 *
 * **Edit lists.** The demuxer folds `elst` into every `cts` it reports, so a
 * decoder gets presentation times it can use directly. A remuxer cannot take
 * those at face value: if it feeds them straight back to the muxer, which then
 * writes an edit list of its own, the correction lands twice. Both halves are
 * undone here (`sourceTimestamp`) so the muxer sees the media's own clock and
 * rebuilds an equivalent edit list from scratch.
 *
 * **Priming.** AAC encoders emit a few silent frames before the real audio,
 * and the edit list is what hides them. The muxer normally asks this browser's
 * encoder how many it adds — correct when we did the encoding, wrong when the
 * samples came from a file made somewhere else. Apple's AudioToolbox primes
 * 2112 samples and Chrome's bundled encoder 1024, so taking the local answer
 * for a foreign file shifts the audio by about 22 ms. The source's own count
 * is recovered from its edit list and passed through explicitly.
 *
 * One incidental gain: samples are fed in timeline order, so the output is
 * interleaved in roughly half-second runs rather than all-video-then-all-audio.
 * A player that reads only the first part of the file still finds sound there.
 */

import type { AudioCodecId } from "../types";
import { type Mp4File, type Mp4Sample, type Mp4Track, demuxMp4, readSamples } from "./demux";
import { Mp4Muxer } from "./mux";
import type { Mp4Tags } from "./tags";

export type RemuxOptions = {
  /** The container to write. The source's own flavour is not consulted. */
  brand: "mp4" | "mov";
  tags?: Mp4Tags;
  creationTime?: Date | null;
  signal?: AbortSignal;
  /** Fraction of samples written, 0..1. Called a few times a second at most. */
  onProgress?: (fraction: number) => void;
};

export type RemuxResult = {
  blob: Blob;
  /** The source container, for telling someone what they actually gave us. */
  from: "mp4" | "mov";
  to: "mp4" | "mov";
  videoCodec: string | null;
  audioCodec: string | null;
  videoSamples: number;
  audioSamples: number;
  width: number;
  height: number;
  duration: number;
};

/**
 * Codecs whose sample entry the muxer can write.
 *
 * Checked rather than assumed because `sampleEntryFormat` falls back to
 * `avc1` for anything it does not recognise, which would produce a file
 * claiming to hold H.264 and holding something else — exactly the kind of
 * lie that plays locally and is rejected on upload.
 */
const VIDEO_OK = /^(avc1|avc3|hvc1|hev1|vp09|vp8|av01)/i;

function audioCodecId(codec: string): AudioCodecId | null {
  const c = codec.toLowerCase();
  if (c.startsWith("opus")) return "opus";
  if (c.startsWith("mp4a.40") || c.startsWith("aac")) return "aac";
  return null;
}

/** Which flavour the source was, read from its `ftyp` brands. */
function sourceBrand(file: Mp4File): "mp4" | "mov" {
  return file.brands.some((b) => b.trim().toLowerCase() === "qt") ? "mov" : "mp4";
}

/**
 * Undo the demuxer's edit-list correction, keeping any deliberate late start.
 *
 * `cts` arrives as `raw + emptyLead - mediaStart`. Adding `mediaStart` back
 * gives `raw + emptyLead`: the media's own clock, offset only by the silence
 * the source asked for. The priming that `mediaStart` represents is then
 * handed to the muxer separately, so it is expressed once, in the edit list,
 * where it belongs.
 */
function sourceTimestamp(s: Mp4Sample, track: Mp4Track): number {
  return Math.round((s.cts + track.edit.mediaStart) * 1e6);
}

/** Frames per second, falling back to the sample table when the header lies. */
function frameRateOf(track: Mp4Track): number {
  if (track.frameRate > 0) return track.frameRate;
  const span = track.duration;
  if (span > 0 && track.samples.length > 1) return track.samples.length / span;
  return 30;
}

type Entry = { track: Mp4Track; sample: Mp4Sample; video: boolean };

/** Samples from both tracks in timeline order, so the output interleaves. */
function interleave(video: Mp4Track | null, audio: Mp4Track | null): Entry[] {
  const all: Entry[] = [];
  if (video) for (const s of video.samples) all.push({ track: video, sample: s, video: true });
  if (audio) for (const s of audio.samples) all.push({ track: audio, sample: s, video: false });
  // Decode order, not composition order: `dts` is what a reader consumes in.
  // Ties go to video so a frame and the audio beside it stay in that order.
  all.sort((a, b) => a.sample.dts - b.sample.dts || Number(b.video) - Number(a.video));
  return all;
}

/** Bytes to gather before handing a batch to the muxer. */
const BATCH_BYTES = 8 << 20;

export async function remuxContainer(file: Blob, opts: RemuxOptions): Promise<RemuxResult> {
  const parsed = await demuxMp4(file);
  if (opts.signal?.aborted) throw new DOMException("aborted", "AbortError");

  const video = parsed.tracks.find((t) => t.kind === "video" && t.samples.length > 0) ?? null;
  const audio = parsed.tracks.find((t) => t.kind === "audio" && t.samples.length > 0) ?? null;

  if (!video && !audio) {
    throw new Error("That file has no video or audio track we can read.");
  }
  if (video && !VIDEO_OK.test(video.codec)) {
    throw new Error(
      `This file's video is ${video.codec || "an unrecognised codec"}, which cannot be copied ` +
        `into ${opts.brand.toUpperCase()} without re-encoding.`,
    );
  }
  const audioId = audio ? audioCodecId(audio.codec) : null;
  if (audio && !audioId) {
    throw new Error(
      `This file's audio is ${audio.codec || "an unrecognised codec"}, which cannot be copied ` +
        `into ${opts.brand.toUpperCase()} without re-encoding.`,
    );
  }

  // The source's own priming, recovered from its edit list. `timescale` is the
  // sample rate for an audio track, so this is already a count of samples.
  const priming = audio ? Math.max(0, Math.round(audio.edit.mediaStart * audio.timescale)) : 0;

  // And the padding at the other end. An AAC encoder flushes a final partial
  // frame, so the media runs past the real end; the source's edit list says
  // how far. Without this the output's audio is a few hundred samples longer
  // than its video — inaudible, but it leaves the two streams disagreeing
  // about where the file ends, which is the kind of detail a strict reader
  // notices. Zero when the source had no edit list to learn it from.
  const tailTrim =
    audio && audio.edit.presented > 0
      ? Math.max(
          0,
          Math.round(
            (audio.duration - audio.edit.mediaStart - audio.edit.presented) * audio.timescale,
          ),
        )
      : 0;

  const muxer = new Mp4Muxer({
    width: video?.width || 2,
    height: video?.height || 2,
    frameRate: video ? frameRateOf(video) : 30,
    audio:
      audio && audioId
        ? { sampleRate: audio.sampleRate, channels: audio.channels, codec: audioId }
        : undefined,
    brand: opts.brand,
    // Carried through, not re-derived: a portrait phone video is a landscape
    // frame plus a quarter turn, and dropping the turn plays it on its side.
    rotation: video?.rotation ?? 0,
    tags: opts.tags,
    creationTime: opts.creationTime,
    audioPriming: priming,
    audioTailTrim: tailTrim,
  });

  const entries = interleave(video, audio);
  let videoConfigured = false;
  let audioConfigured = false;
  let done = 0;
  let lastReport = 0;

  for (let i = 0; i < entries.length; ) {
    // Gather a batch by byte budget rather than sample count: one batch of
    // 4K keyframes and one of AAC frames are wildly different sizes.
    let bytes = 0;
    let j = i;
    while (j < entries.length && (j === i || bytes + entries[j].sample.size <= BATCH_BYTES)) {
      bytes += entries[j].sample.size;
      j++;
    }
    const batch = entries.slice(i, j);

    // Read each track's samples together so the coalescing in `readSamples`
    // can do its job; interleaved offsets would defeat it.
    const vIdx = batch.map((e, k) => (e.video ? k : -1)).filter((k) => k >= 0);
    const aIdx = batch.map((e, k) => (e.video ? -1 : k)).filter((k) => k >= 0);
    const [vBytes, aBytes] = await Promise.all([
      readSamples(
        file,
        vIdx.map((k) => batch[k].sample),
        { signal: opts.signal },
      ),
      readSamples(
        file,
        aIdx.map((k) => batch[k].sample),
        { signal: opts.signal },
      ),
    ]);
    if (opts.signal?.aborted) throw new DOMException("aborted", "AbortError");

    const data: Uint8Array[] = new Array(batch.length);
    vIdx.forEach((k, n) => (data[k] = vBytes[n]));
    aIdx.forEach((k, n) => (data[k] = aBytes[n]));

    for (let k = 0; k < batch.length; k++) {
      const e = batch[k];
      const payload = data[k];
      if (!payload || payload.length === 0) continue;
      const timestamp = sourceTimestamp(e.sample, e.track);
      const duration = Math.max(0, Math.round(e.sample.duration * 1e6));

      if (e.video) {
        muxer.addVideoChunk(
          new EncodedVideoChunk({
            type: e.sample.sync ? "key" : "delta",
            timestamp,
            duration,
            data: payload,
          }),
          videoConfigured
            ? undefined
            : {
                decoderConfig: {
                  codec: e.track.codec,
                  codedWidth: e.track.width,
                  codedHeight: e.track.height,
                  description: e.track.description ?? undefined,
                },
              },
        );
        videoConfigured = true;
      } else {
        muxer.addAudioChunk(
          new EncodedAudioChunk({
            type: e.sample.sync ? "key" : "delta",
            timestamp,
            duration,
            data: payload,
          }),
          audioConfigured
            ? undefined
            : {
                decoderConfig: {
                  codec: e.track.codec,
                  sampleRate: e.track.sampleRate,
                  numberOfChannels: e.track.channels,
                  description: e.track.description ?? undefined,
                },
              },
        );
        audioConfigured = true;
      }
      done++;
    }

    i = j;
    const now = performance.now();
    if (opts.onProgress && now - lastReport > 100) {
      lastReport = now;
      opts.onProgress(done / Math.max(1, entries.length));
    }
  }

  opts.onProgress?.(1);

  return {
    blob: muxer.finish(),
    from: sourceBrand(parsed),
    to: opts.brand,
    videoCodec: video?.codec ?? null,
    audioCodec: audio?.codec ?? null,
    videoSamples: video?.samples.length ?? 0,
    audioSamples: audio?.samples.length ?? 0,
    width: video?.width ?? 0,
    height: video?.height ?? 0,
    duration: parsed.duration,
  };
}
