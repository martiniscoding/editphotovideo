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
  projectDuration,
  type Clip,
  type Project,
  type Track,
} from "../types";
import { decodeAt } from "./decode";
import { timeStretch } from "./dsp";
import { buildClipGraph, type AudioFx } from "./graph";
import { fxForClip } from "./mix";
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
  /** Pitch-preserved speed changes, pre-rendered in the background. */
  private stretched = new Map<string, AudioBuffer>();
  private stretching = new Set<string>();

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
    if (this.playing) {
      const t = this.currentTime;
      this.stopVoices();
      this.scheduledTo = t;
      this.schedule();
    }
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
    this.stretched.clear();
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
      const key = `${clip.id}@${startAt.toFixed(3)}`;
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
    const fx = this.opts.fxFor ? this.opts.fxFor(clip, track) : fxForClip(clip, track);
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
    const stretchKey = `${clip.assetId}|${clip.inPoint.toFixed(3)}|${clip.outPoint.toFixed(3)}|${speed.toFixed(3)}`;
    const pre = fx.pitchPreserved ? this.stretched.get(stretchKey) : undefined;

    let offset: number;
    let sourceDuration: number;
    if (pre) {
      node.buffer = pre;
      offset = elapsed;
      sourceDuration = remaining;
    } else {
      node.buffer = asset;
      // Reversal and pitch-preserved stretching both need a rewritten buffer;
      // until one exists the preview falls back to a plain rate change, which
      // is audibly a pitch shift but keeps playback in sync.
      node.playbackRate.value = speed;
      offset = clip.inPoint + elapsed * speed;
      sourceDuration = remaining * speed;
      if (fx.pitchPreserved && Math.abs(speed - 1) > 1e-4) {
        this.prepareStretch(stretchKey, clip, asset, speed);
      }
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
   * WSOLA is far too slow to run inside the scheduler, so it is deferred to a
   * macrotask; the clip plays rate-shifted once and correctly from then on.
   */
  private prepareStretch(
    key: string,
    clip: Clip,
    asset: AudioBuffer,
    speed: number,
  ): void {
    if (this.stretched.has(key) || this.stretching.has(key)) return;
    this.stretching.add(key);
    setTimeout(() => {
      if (this.disposed) return;
      try {
        const rate = asset.sampleRate;
        const a = clamp(Math.floor(clip.inPoint * rate), 0, asset.length);
        const b = clamp(Math.ceil(clip.outPoint * rate), a, asset.length);
        const slice = this.context.createBuffer(
          asset.numberOfChannels,
          Math.max(1, b - a),
          rate,
        );
        for (let c = 0; c < asset.numberOfChannels; c++) {
          slice.getChannelData(c).set(asset.getChannelData(c).subarray(a, b));
        }
        if (clip.reversed) {
          for (let c = 0; c < slice.numberOfChannels; c++) {
            slice.getChannelData(c).reverse();
          }
        }
        this.stretched.set(key, timeStretch(slice, speed, true));
      } catch {
        // Leave the rate-shifted fallback in place.
      } finally {
        this.stretching.delete(key);
      }
    }, 0);
  }
}
