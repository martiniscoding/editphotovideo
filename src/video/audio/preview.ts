/**
 * Realtime audio for the editor preview.
 *
 * The audio clock is the master. The video renderer asks this object what
 * time it is and draws the frame for that time; it never tells the audio
 * where to be. That is the only arrangement that survives a dropped frame —
 * a video-driven clock makes the sound stutter whenever a decode runs late,
 * and the ear notices a 20 ms audio glitch that the eye would not have
 * noticed as a missing frame.
 *
 * Clips are scheduled in a rolling two-second window rather than all at once.
 * Scheduling a thirty-minute timeline up front means building thousands of
 * nodes before the first sample plays, which is the difference between the
 * play button responding instantly and responding in four seconds.
 */
import {
  clipDuration,
  clipRamp,
  projectDuration,
  type Clip,
  type Project,
  type Track,
} from "../types";
import { needsRewrittenBuffer } from "./clarity";
import { decodeAt } from "./decode";
import { timeStretch } from "./dsp";
import { buildClipGraph, type AudioFx } from "./graph";
import {
  DEFAULT_TARGET_LUFS,
  fxForClip,
  prepareSegment,
  rampedClipAudio,
  segmentKey,
} from "./mix";
import { clamp } from "./util";

/** Seconds of timeline scheduled ahead of the playhead. */
const LOOKAHEAD = 2;
/** How often the scheduler wakes. Well under LOOKAHEAD, so a late tick is safe. */
const TICK_MS = 250;
/** Meter window. 1024 frames is ~21 ms at 48 kHz: responsive, not jittery. */
const METER_FFT = 1024;

type Voice = {
  key: string;
  node: AudioBufferSourceNode;
  /** Context time this voice stops; used to retire it. */
  until: number;
};

export type AudioPreviewOptions = {
  /** Per-clip effect overrides, matching the mixdown's. */
  fxFor?: (clip: Clip, track: Track) => AudioFx;
  /** Called when the playhead runs off the end of the project. */
  onEnded?: () => void;
};

export class AudioPreview {
  /** Exposed so the UI can resume it inside a click handler (autoplay policy). */
  readonly context: AudioContext;

  private readonly master: GainNode;
  private readonly splitter: ChannelSplitterNode;
  private readonly analysers: AnalyserNode[];
  /** Inferred as Float32Array<ArrayBuffer>; AnalyserNode will not take the
   *  ArrayBufferLike-generic form an explicit annotation would give it. */
  private readonly meterBuf = new Float32Array(METER_FFT);

  private project: Project | null = null;
  private blobs = new Map<string, Blob>();
  private decoded = new Map<string, AudioBuffer | null>();
  private decoding = new Set<string>();
  /**
   * Clips whose samples have to be rewritten before they can be played —
   * reversed, denoised, normalised, voice-enhanced, or pitch-preserved at a
   * speed other than 1. Built in the background by `prepareFor`, which runs
   * `prepareSegment`: the *same* function the mixdown runs, so what is heard
   * here and what lands in the file are the same samples.
   *
   * Before this existed the preview played the decoded asset straight through
   * a rate change for every one of those cases, so denoise and normalise were
   * export-only and inaudible until the file came out.
   */
  private prepared = new Map<string, AudioBuffer>();
  private preparing = new Set<string>();
  /**
   * Speed-ramped clips, warped onto their curve in the background. Separate
   * from `prepared` because a missing one means silence rather than a
   * rate-shifted fallback: see `startVoice`.
   */
  private warped = new Map<string, AudioBuffer>();
  private warping = new Set<string>();

  private voices: Voice[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;

  private playing = false;
  private anchorContext = 0;
  private anchorTimeline = 0;
  private pausedAt = 0;
  /** Timeline position everything up to has already been scheduled. */
  private scheduledTo = 0;
  private disposed = false;

  private readonly opts: AudioPreviewOptions;

  /** Null when the browser has no Web Audio; callers degrade to silent preview. */
  static create(opts: AudioPreviewOptions = {}): AudioPreview | null {
    if (typeof AudioContext !== "function") return null;
    try {
      return new AudioPreview(opts);
    } catch {
      return null;
    }
  }

  constructor(opts: AudioPreviewOptions = {}) {
    this.opts = opts;
    this.context = new AudioContext({ latencyHint: "interactive" });
    this.master = this.context.createGain();
    this.splitter = this.context.createChannelSplitter(2);
    this.analysers = [this.context.createAnalyser(), this.context.createAnalyser()];
    for (const a of this.analysers) {
      a.fftSize = METER_FFT;
      a.smoothingTimeConstant = 0;
    }
    this.master.connect(this.context.destination);
    this.master.connect(this.splitter);
    this.splitter.connect(this.analysers[0], 0);
    this.splitter.connect(this.analysers[1], 1);
  }

  /* ----- state in ----------------------------------------------------- */

  /**
   * Swaps in a new project. Anything already scheduled past the playhead is
   * dropped and rebuilt, so an edit made during playback is heard at once.
   */
  setProject(project: Project): void {
    this.project = project;
    this.pruneBuffers();
    if (this.playing) {
      const t = this.currentTime;
      this.stopVoices();
      this.scheduledTo = t;
      this.schedule();
    }
  }

  /**
   * A rewritten buffer is the length of the whole clip — tens of megabytes
   * for a long shot — so both caches are swept whenever the project changes.
   * Dragging the strength slider on "Make the voice clear", or a ramp point,
   * would otherwise leave a copy behind on every frame of the drag.
   */
  private pruneBuffers(): void {
    const p = this.project;
    if (!p) return;
    const liveWarp = new Set<string>();
    const livePrep = new Set<string>();
    for (const clip of p.clips) {
      const track = p.tracks.find((t) => t.id === clip.trackId);
      if (!track) continue;
      const fx = this.fxOf(clip, track);
      const key = segmentKey(clip, fx);
      if (clipRamp(clip)) liveWarp.add(key);
      else if (needsRewrittenBuffer(clip, fx)) livePrep.add(key);
    }
    for (const key of Array.from(this.warped.keys())) {
      if (!liveWarp.has(key)) this.warped.delete(key);
    }
    for (const key of Array.from(this.prepared.keys())) {
      if (!livePrep.has(key)) this.prepared.delete(key);
    }
  }

  private fxOf(clip: Clip, track: Track): AudioFx {
    return this.opts.fxFor ? this.opts.fxFor(clip, track) : fxForClip(clip, track);
  }

  /** The asset bytes. Decoding happens lazily, off the scheduling path. */
  setMedia(blobs: Map<string, Blob>): void {
    this.blobs = blobs;
    for (const id of Array.from(this.decoded.keys())) {
      if (!blobs.has(id)) this.decoded.delete(id);
    }
  }

  /** Decodes everything the project needs; resolves when the preview is warm. */
  async prime(signal?: AbortSignal): Promise<void> {
    const p = this.project;
    if (!p) return;
    const ids = new Set(p.clips.map((c) => c.assetId));
    for (const id of Array.from(ids)) {
      if (signal?.aborted || this.disposed) return;
      await this.decode(id);
    }
    // A ramped clip is silent until its warped buffer exists, and a clip whose
    // samples have to be rewritten plays unprocessed until its buffer exists,
    // so both are warmed here. This is the difference between pressing play
    // and hearing the edit, and pressing play and hearing the raw recording
    // for a second before it swaps.
    for (const clip of p.clips) {
      if (signal?.aborted || this.disposed) return;
      const track = p.tracks.find((t) => t.id === clip.trackId);
      const asset = this.decoded.get(clip.assetId);
      if (!track || !asset) continue;
      const fx = this.fxOf(clip, track);
      if (clipRamp(clip)) this.prepareWarp(clip, fx, asset);
      else if (needsRewrittenBuffer(clip, fx)) this.prepareFor(clip, fx, asset);
      else continue;
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  /* ----- transport ----------------------------------------------------- */

  get currentTime(): number {
    if (!this.playing) return this.pausedAt;
    return this.anchorTimeline + (this.context.currentTime - this.anchorContext);
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  get duration(): number {
    return this.project ? projectDuration(this.project) : 0;
  }

  /**
   * Must be called from inside a user gesture the first time, or the context
   * stays suspended and nothing is audible. Safe to call repeatedly.
   */
  async resume(): Promise<boolean> {
    if (this.disposed) return false;
    try {
      if (this.context.state !== "running") await this.context.resume();
      return this.context.state === "running";
    } catch {
      return false;
    }
  }

  async play(fromTime?: number): Promise<void> {
    if (this.disposed) return;
    await this.resume();
    const at = fromTime === undefined ? this.pausedAt : Math.max(0, fromTime);
    this.stopVoices();
    this.anchorTimeline = at;
    this.anchorContext = this.context.currentTime + 0.03; // a hair of headroom
    this.scheduledTo = at;
    this.playing = true;
    this.schedule();
    if (!this.timer) this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  pause(): void {
    if (!this.playing) return;
    this.pausedAt = clamp(this.currentTime, 0, Math.max(0, this.duration));
    this.playing = false;
    this.stopVoices();
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** Moves the playhead. Keeps playing if it was playing. */
  seek(t: number): void {
    const at = Math.max(0, t);
    if (this.playing) {
      void this.play(at);
    } else {
      this.pausedAt = at;
    }
  }

  setVolume(v: number): void {
    this.master.gain.value = clamp(v, 0, 2);
  }

  getVolume(): number {
    return this.master.gain.value;
  }

  /** Peak levels in 0..1 for a meter. Cheap enough to call every frame. */
  levels(): { left: number; right: number } {
    const read = (a: AnalyserNode) => {
      a.getFloatTimeDomainData(this.meterBuf);
      let peak = 0;
      for (let i = 0; i < this.meterBuf.length; i++) {
        const v = Math.abs(this.meterBuf[i]);
        if (v > peak) peak = v;
      }
      return peak;
    };
    return { left: read(this.analysers[0]), right: read(this.analysers[1]) };
  }

  /** Stops everything and releases the audio device. Call on unmount. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pause();
    this.stopVoices();
    this.decoded.clear();
    this.prepared.clear();
    this.warped.clear();
    try {
      this.master.disconnect();
      this.splitter.disconnect();
    } catch {
      // ignore
    }
    void this.context.close().catch(() => {});
  }

  /* ----- scheduling ---------------------------------------------------- */

  private tick(): void {
    if (this.disposed || !this.playing) return;
    const end = this.duration;
    if (this.currentTime >= end + 0.05) {
      this.pause();
      this.pausedAt = end;
      this.opts.onEnded?.();
      return;
    }
    this.retire();
    this.schedule();
  }

  private retire(): void {
    const now = this.context.currentTime;
    const keep: Voice[] = [];
    for (const v of this.voices) {
      if (v.until < now - 0.1) {
        try {
          v.node.disconnect();
        } catch {
          // ignore
        }
      } else keep.push(v);
    }
    this.voices = keep;
  }

  private stopVoices(): void {
    for (const v of this.voices) {
      try {
        v.node.stop();
      } catch {
        // Already stopped; harmless.
      }
      try {
        v.node.disconnect();
      } catch {
        // ignore
      }
    }
    this.voices = [];
  }

  private contextTimeFor(timeline: number): number {
    return this.anchorContext + (timeline - this.anchorTimeline);
  }

  private schedule(): void {
    const p = this.project;
    if (!p || !this.playing) return;
    const now = this.currentTime;
    const until = now + LOOKAHEAD;
    const from = Math.max(this.scheduledTo, now);
    if (until <= from) return;

    const tracks = new Map(p.tracks.map((t) => [t.id, t]));
    for (const clip of p.clips) {
      const track = tracks.get(clip.trackId);
      if (!track || track.muted || clip.muted) continue;
      if (clip.volume <= 0 || track.volume <= 0) continue;
      const len = clipDuration(clip);
      if (len <= 0) continue;
      const end = clip.start + len;
      // A clip qualifies if it is live anywhere in the window and has not
      // already been started by an earlier pass.
      if (end <= from || clip.start >= until) continue;
      const startAt = Math.max(clip.start, from);
      if (startAt >= end) continue;
      // One voice per clip, keyed by the clip and not by where in it this
      // pass happened to begin. A voice runs to the clip's end, not to the
      // end of the lookahead window, so a clip longer than the window comes
      // round again every tick with a different `startAt` — and a key with
      // `startAt` in it did not match the voice already playing, so each tick
      // laid a second copy on top of the first. Measured before this line
      // went in: a nine-second clip reached twenty-two overlapping voices and
      // twenty-two times the level, hard-clipped, by the time it ended.
      const key = clip.id;
      if (this.voices.some((v) => v.key === key)) continue;

      const buffer = this.decoded.get(clip.assetId);
      if (buffer === undefined) {
        void this.decode(clip.assetId);
        continue;
      }
      if (buffer === null) continue;
      this.startVoice(key, clip, track, buffer, startAt, end);
    }
    this.scheduledTo = until;
  }

  private startVoice(
    key: string,
    clip: Clip,
    track: Track,
    asset: AudioBuffer,
    startAt: number,
    end: number,
  ): void {
    const fx = this.fxOf(clip, track);
    const speed = clamp(clip.speed, 0.05, 16);
    const elapsed = startAt - clip.start;
    const remaining = end - startAt;

    // Joining a clip part-way through: the fade-in is already partly done, so
    // only its remainder is scheduled. Without this a seek into the middle of
    // a clip re-fades it in and the edit audibly ducks.
    const voiceFx: AudioFx = {
      ...fx,
      fadeIn: Math.max(0, fx.fadeIn - elapsed),
      fadeOut: Math.min(fx.fadeOut, remaining),
    };

    const node = this.context.createBufferSource();
    const key2 = segmentKey(clip, fx);
    const ramp = clipRamp(clip);
    // Everything the export rewrites, the preview rewrites — reversal,
    // denoise, normalise and the voice chain included. `needsRewrittenBuffer`
    // is the mixdown's own question, asked here so the two cannot drift.
    const rewrite = !ramp && needsRewrittenBuffer(clip, fx);
    const pre = rewrite ? this.prepared.get(key2) : undefined;
    // A rewritten buffer is in output time only when the pitch was preserved
    // across a speed change; otherwise it is the source slice and still has
    // to be rate-shifted, exactly as the mixdown rate-shifts it.
    const preIsOutputTime = fx.pitchPreserved && Math.abs(speed - 1) > 1e-4;

    let offset: number;
    let sourceDuration: number;
    if (ramp) {
      // A ramped clip has no honest fallback. Rate-shifting it would start in
      // the right place and then slide away from the picture over the length
      // of the shot, and a voice here is scheduled to the clip's end, not to
      // the end of the lookahead window — so the drift would be the whole
      // clip's worth. Silence until the warp lands is the lesser evil, and
      // `finishWarp` re-schedules the moment it does.
      const warped = this.warped.get(key2);
      if (!warped) {
        this.prepareWarp(clip, fx, asset);
        return;
      }
      node.buffer = warped;
      offset = elapsed;
      sourceDuration = remaining;
    } else if (pre) {
      node.buffer = pre;
      if (preIsOutputTime) {
        offset = elapsed;
        sourceDuration = remaining;
      } else {
        // The slice starts at the clip's in-point, so the offset into it is
        // measured from the clip's own start, not from the asset's.
        node.playbackRate.value = speed;
        offset = elapsed * speed;
        sourceDuration = remaining * speed;
      }
    } else {
      node.buffer = asset;
      // No rewritten buffer yet: play the raw asset through a rate change.
      // It is in sync and audible, which beats silence, and `prepareFor`
      // re-schedules the moment the processed buffer lands — usually before
      // a note has been heard, because `prime` builds them before play.
      node.playbackRate.value = speed;
      offset = clip.inPoint + elapsed * speed;
      sourceDuration = remaining * speed;
      if (rewrite) this.prepareFor(clip, fx, asset);
    }

    const when = Math.max(this.context.currentTime, this.contextTimeFor(startAt));
    buildClipGraph(this.context, node, voiceFx, this.master, when, remaining);
    try {
      node.start(when, Math.max(0, offset), Math.max(0, sourceDuration));
    } catch {
      try {
        node.disconnect();
      } catch {
        // ignore
      }
      return;
    }
    this.voices.push({ key, node, until: when + remaining });
  }

  /* ----- lazy work ----------------------------------------------------- */

  /**
   * Warps a ramped clip onto its curve, off the scheduling path.
   *
   * Deferred to a macrotask for the same reason as `prepareStretch`: this is
   * hundreds of milliseconds of arithmetic on a long clip, and the scheduler
   * runs every 250 ms. Unlike a stretch, though, the clip is *silent* until
   * this lands, so when it does the schedule is torn down and rebuilt from
   * the playhead rather than waiting for the next seek.
   */
  private prepareWarp(clip: Clip, fx: AudioFx, asset: AudioBuffer): void {
    const key = segmentKey(clip, fx);
    if (this.warped.has(key) || this.warping.has(key)) return;
    this.warping.add(key);
    setTimeout(() => {
      if (this.disposed) return;
      try {
        this.warped.set(key, rampedClipAudio(asset, clip, fx));
      } catch {
        // Out of memory on an absurdly long freeze, most likely. The clip
        // stays silent; the picture is unaffected.
      } finally {
        this.warping.delete(key);
      }
      if (this.warped.has(key)) this.refresh();
    }, 0);
  }

  /** Rebuilds everything scheduled from the playhead on. */
  private refresh(): void {
    if (!this.playing || this.disposed) return;
    const t = this.currentTime;
    this.stopVoices();
    this.scheduledTo = t;
    this.schedule();
  }

  private async decode(assetId: string): Promise<void> {
    if (this.decoded.has(assetId) || this.decoding.has(assetId)) return;
    const blob = this.blobs.get(assetId);
    if (!blob) return;
    this.decoding.add(assetId);
    try {
      const buf = await decodeAt(blob, this.context.sampleRate);
      if (!this.disposed) this.decoded.set(assetId, buf);
    } catch {
      if (!this.disposed) this.decoded.set(assetId, null);
    } finally {
      this.decoding.delete(assetId);
    }
  }

  /**
   * Rewrites a clip's samples the way the mixdown will, off the scheduling
   * path.
   *
   * The whole chain — denoise, the voice enhancement, normalise, WSOLA — is
   * far too slow to run inside a scheduler that wakes every 250 ms, so it is
   * deferred to a macrotask. The clip plays raw for at most one tick and
   * correctly from then on, and `refresh` makes that swap happen immediately
   * rather than at the next seek.
   *
   * This is deliberately the same two calls `mixdown` makes, in the same
   * order, with the same arguments. If you change one, change both — or
   * better, do not: put the change in `prepareSegment`.
   */
  private prepareFor(clip: Clip, fx: AudioFx, asset: AudioBuffer): void {
    const key = segmentKey(clip, fx);
    if (this.prepared.has(key) || this.preparing.has(key)) return;
    this.preparing.add(key);
    setTimeout(() => {
      if (this.disposed) return;
      try {
        let buffer = prepareSegment(asset, clip, fx, DEFAULT_TARGET_LUFS);
        if (fx.pitchPreserved && Math.abs(clip.speed - 1) > 1e-4) {
          buffer = timeStretch(buffer, clip.speed, true);
        }
        this.prepared.set(key, buffer);
      } catch {
        // Out of memory, most likely. The raw fallback stays in place: the
        // clip is heard unprocessed rather than not at all.
      } finally {
        this.preparing.delete(key);
      }
      if (this.prepared.has(key)) this.refresh();
    }, 0);
  }
}
