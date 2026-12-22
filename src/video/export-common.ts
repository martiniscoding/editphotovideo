/**
 * The pieces every export path shares.
 *
 * `export.ts` runs the video pipeline and `export-extras.ts` runs the stills,
 * audio-only and GIF paths; both need the same dependency contract, the same
 * result shape, the same muxer adapter and the same progress bands. They live
 * here so neither file owns them and the two cannot drift apart.
 */

import { Mp4Muxer } from "./mp4/mux";
import { WebmMuxer } from "./mp4/webm";
import { Renderer } from "./gl/renderer";
import type {
  AudioCodecId,
  ContainerId,
  ExportResult,
  ExportSettings,
  ExportStage,
} from "./types";

/* ---------------------------------------------------------------------------
   Contract with the caller
--------------------------------------------------------------------------- */

export type ExportDeps = {
  /**
   * The original bytes, keyed by `MediaAsset.id`. The project only holds
   * session-scoped object URLs, so the exporter cannot get at the files on its
   * own — the media bin owns them and passes them in.
   */
  blobs: Map<string, Blob>;
  /**
   * The preview's renderer, if there is one. Reusing it avoids a second WebGL
   * context, which matters because browsers cap them per page. When it is
   * omitted the exporter makes and disposes its own.
   */
  renderer?: Renderer;
  /** Fonts used by text overlays, so they are loaded before the first frame. */
  fonts?: FontFace[];
};

/** What `exportProject` resolves with. Assignable to `ExportResult`. */
export type VideoExportResult = ExportResult & {
  stage: ExportStage;
  message: string;
  /** Frames whose source could not be decoded; the previous frame was reused. */
  droppedFrames: number;
  /** The codec string actually used, for the "what did I get" line. */
  codec: string;
  /** True when this was the realtime MediaRecorder path. */
  realtime: boolean;
};

export type Muxer = {
  addVideoChunk(chunk: EncodedVideoChunk, meta?: EncodedVideoChunkMetadata): void;
  addAudioChunk(chunk: EncodedAudioChunk, meta?: EncodedAudioChunkMetadata): void;
  finish(): Blob;
};

export type MuxerOptions = {
  width: number;
  height: number;
  frameRate: number;
  audio?: { sampleRate: number; channels: number; codec: AudioCodecId };
};

/**
 * Both muxers are built by the same module against the same options, but they
 * are separate classes, so the choice is made through one adapter rather than
 * by duplicating the construction at four call sites.
 */
export function makeMuxer(container: ContainerId, opts: MuxerOptions): Muxer {
  const Ctor = (container === "mp4" ? Mp4Muxer : WebmMuxer) as unknown as new (
    o: MuxerOptions,
  ) => Muxer;
  return new Ctor(opts);
}

/* ---------------------------------------------------------------------------
   Progress bookkeeping

   The whole job is one 0..1 bar. These are the boundaries between its phases.
   Video gets the lion's share because it genuinely takes that share of the
   time; the audio band is wide enough that mixing a long soundtrack visibly
   moves the bar instead of parking it at 90%.
--------------------------------------------------------------------------- */

export const SPAN_PREPARE = 0.02;
export const SPAN_VIDEO_END = 0.8;
export const SPAN_AUDIO_END = 0.95;

export function clamp01(n: number): number {
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

export function emptyResult(
  settings: ExportSettings,
  stage: ExportStage,
  message: string,
  elapsed: number,
): VideoExportResult {
  return {
    blob: new Blob([], { type: "application/octet-stream" }),
    fileName: settings.fileName,
    width: settings.width,
    height: settings.height,
    duration: 0,
    elapsed,
    stage,
    message,
    droppedFrames: 0,
    codec: "",
    realtime: false,
  };
}

export function extensionFor(container: ContainerId): string {
  return container === "webm" ? "webm" : "mp4";
}

export async function loadFonts(fonts: FontFace[] | undefined): Promise<void> {
  if (!fonts || fonts.length === 0) return;
  if (typeof document === "undefined") return;
  await Promise.all(
    fonts.map(async (f) => {
      try {
        document.fonts.add(f);
        await f.load();
      } catch {
        // A font that will not load falls back to the family's next choice,
        // which is a worse-looking caption rather than a failed export.
      }
    }),
  );
}

/** The shape of the progress reporter the pipelines build for themselves. */
export type Report = (
  stage: ExportStage,
  progress: number,
  frame: number,
  eta: number | null,
  message: string,
) => void;
