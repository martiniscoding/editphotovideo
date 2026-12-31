/**
 * The export paths that are not "render the whole timeline to a video file":
 * a single still, the soundtrack on its own, and an animated GIF.
 *
 * They share the frame loop and the dependency contract with `export.ts` and
 * are re-exported from it, so callers still have one import. They live apart
 * because each is a different ending bolted onto the same walk, and keeping
 * them here leaves the main pipeline readable.
 */

import { AudioTrackEncoder } from "./encode";
import { mixdown } from "./audio/mix";
import { primeOverlayImages } from "./overlay";
import { GifEncoder } from "./export-gif";
import {
  Meter,
  SourcePool,
  breathe,
  createStage,
  get2d,
  makeCanvas,
  now,
  projectHasOverlays,
  readPixels,
  renderFrame,
} from "./export-stage";
import {
  SPAN_AUDIO_END,
  SPAN_PREPARE,
  clamp01,
  emptyResult,
  loadFonts,
  makeMuxer,
  type ExportDeps,
  type VideoExportResult,
} from "./export-common";
import { capabilities } from "./quality";
import {
  projectDuration,
  type AudioCodecId,
  type Capabilities,
  type ContainerId,
  type ExportProgress,
  type ExportSettings,
  type ExportStage,
  type Project,
} from "./types";

/* ---------------------------------------------------------------------------
   Stills
--------------------------------------------------------------------------- */

export type StillFormat = "image/png" | "image/jpeg";

/**
 * One frame at `t`, at the export's full resolution and with the enhance pass
 * applied. PNG by default because the usual reason to grab a still is a
 * thumbnail or a poster frame and a second round of JPEG would be a shame.
 */
export async function exportStill(
  project: Project,
  t: number,
  settings: ExportSettings,
  deps: ExportDeps,
  format: StillFormat = "image/png",
  quality = 0.95,
): Promise<Blob | null> {
  const needOverlay = projectHasOverlays(project, settings.burnCaptions);
  const stage = createStage(
    settings,
    { width: project.width, height: project.height },
    deps.renderer,
    needOverlay,
  );
  if (!stage) return null;
  const pool = new SourcePool(project, deps.blobs);
  try {
    await loadFonts(deps.fonts);
    await primeOverlayImages(project, deps.blobs);
    await renderFrame(stage, project, settings, pool, Math.max(0, t));
    const data = readPixels(stage, settings.width, settings.height);
    if (!data) return null;
    const out = makeCanvas(settings.width, settings.height);
    const ctx = get2d(out);
    if (!ctx) return null;
    ctx.putImageData(data, 0, 0);
    return await canvasToBlob(out, format, quality);
  } catch {
    return null;
  } finally {
    pool.closeAll();
    stage.dispose();
  }
}

function canvasToBlob(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  type: string,
  quality: number,
): Promise<Blob | null> {
  if (typeof OffscreenCanvas !== "undefined" && canvas instanceof OffscreenCanvas) {
    return canvas.convertToBlob({ type, quality }).catch(() => null);
  }
  return new Promise((resolve) => {
    (canvas as HTMLCanvasElement).toBlob((b) => resolve(b), type, quality);
  });
}

/* ---------------------------------------------------------------------------
   Audio only
--------------------------------------------------------------------------- */

/**
 * The mixed soundtrack as an .m4a — an MP4 with no video track. Exports in
 * seconds no matter how long the video is, which is why it has its own preset.
 */
export async function exportAudioOnly(
  project: Project,
  settings: ExportSettings,
  deps: ExportDeps,
  onProgress: (p: ExportProgress) => void = () => undefined,
  signal: AbortSignal = new AbortController().signal,
): Promise<VideoExportResult> {
  const started = now();
  const duration = projectDuration(project);
  let bytes = 0;
  const report = (stage: ExportStage, progress: number, message: string): void => {
    onProgress({ stage, progress: clamp01(progress), frame: 0, frames: 0, eta: null, bytes, message });
  };

  const caps: Capabilities = await capabilities();
  if (caps.encodeAudio.length === 0) {
    const message = "This browser has no audio encoder.";
    report("failed", 0, message);
    return emptyResult(settings, "failed", message, now() - started);
  }
  if (duration <= 0) {
    const message = "There is no audio on the timeline.";
    report("failed", 0, message);
    return emptyResult(settings, "failed", message, now() - started);
  }

  const codec: AudioCodecId = caps.encodeAudio.includes("aac") ? "aac" : "opus";
  const container: ContainerId = codec === "aac" ? "mp4" : "webm";
  const effective: ExportSettings = { ...settings, audioCodec: codec, container, includeAudio: true };

  const muxer = makeMuxer(container, {
    width: 0,
    height: 0,
    frameRate: 0,
    audio: { sampleRate: effective.sampleRate, channels: effective.channels, codec },
  });

  try {
    report("audio", 0.05, "Mixing audio…");
    const buffer = await mixdown(
      project,
      deps.blobs,
      effective.sampleRate,
      effective.channels,
      (f) => report("audio", 0.05 + 0.55 * clamp01(f), "Mixing audio…"),
      signal,
    );
    if (signal.aborted) {
      report("cancelled", 0, "Export cancelled.");
      return emptyResult(effective, "cancelled", "Export cancelled.", now() - started);
    }

    const enc = await AudioTrackEncoder.create(effective, (chunk, meta) => {
      bytes += chunk.byteLength;
      muxer.addAudioChunk(chunk, meta);
    });
    if (!enc) {
      const message = "This browser refused the audio encoder configuration.";
      report("failed", 0, message);
      return emptyResult(effective, "failed", message, now() - started);
    }
    try {
      await enc.encodeBuffer(buffer, (f) => report("audio", 0.6 + 0.35 * clamp01(f), "Encoding audio…"), signal);
      await enc.flush();
    } finally {
      enc.dispose();
    }

    report("muxing", 0.97, "Writing the file…");
    const blob = muxer.finish();
    bytes = blob.size;
    const message = `Done — ${codec === "aac" ? "AAC" : "Opus"} at ${Math.round(effective.audioBitrate / 1000)} kbps.`;
    report("done", 1, message);
    return {
      blob,
      fileName: `${effective.fileName}.${codec === "aac" ? "m4a" : "webm"}`,
      width: 0,
      height: 0,
      duration,
      elapsed: now() - started,
      stage: "done",
      message,
      droppedFrames: 0,
      codec,
      realtime: false,
    } satisfies VideoExportResult;
  } catch (err) {
    const message = err instanceof Error ? err.message : "The audio export failed.";
    report("failed", 0, message);
    return emptyResult(effective, "failed", message, now() - started);
  }
}

/* ---------------------------------------------------------------------------
   GIF
--------------------------------------------------------------------------- */

export type GifSettings = {
  /** Frames per second. 10-15 is the usual sweet spot; 25 triples the size. */
  frameRate: number;
  /** Palette entries per frame, 2..256. */
  colors: number;
  /** 0..1 Floyd-Steinberg strength. */
  dither: number;
  /** 0 loops forever. */
  loop: number;
};

export const DEFAULT_GIF: GifSettings = { frameRate: 12, colors: 256, dither: 1, loop: 0 };

/** A GIF is 8-bit, uncompressed-ish and per-frame; past this it is unusable. */
const GIF_MAX_EDGE = 1280;

/**
 * Render the timeline to an animated GIF.
 *
 * GIF has no inter-frame compression worth the name, so the honest thing to
 * do is cap the frame size and warn: a 1080p GIF is hundreds of megabytes and
 * will lock up whatever opens it. The long edge is clamped to 1280 and the
 * progress message says when that happened.
 */
export async function exportGif(
  project: Project,
  settings: ExportSettings,
  deps: ExportDeps,
  gif: GifSettings = DEFAULT_GIF,
  onProgress: (p: ExportProgress) => void = () => undefined,
  signal: AbortSignal = new AbortController().signal,
): Promise<VideoExportResult> {
  const started = now();
  const duration = projectDuration(project);
  const fps = Math.max(1, Math.min(50, gif.frameRate));

  const scale = Math.min(1, GIF_MAX_EDGE / Math.max(settings.width, settings.height));
  const width = Math.max(2, Math.round(settings.width * scale));
  const height = Math.max(2, Math.round(settings.height * scale));
  const clamped = scale < 1;

  const frameSettings: ExportSettings = { ...settings, width, height, frameRate: fps };
  const totalFrames = Math.max(1, Math.ceil(duration * fps));

  let bytes = 0;
  const report = (
    stage: ExportStage,
    progress: number,
    frame: number,
    eta: number | null,
    message: string,
  ): void => {
    onProgress({ stage, progress: clamp01(progress), frame, frames: totalFrames, eta, bytes, message });
  };

  if (duration <= 0) {
    const message = "There is nothing on the timeline to export.";
    report("failed", 0, 0, null, message);
    return emptyResult(settings, "failed", message, now() - started);
  }

  // Always give the GIF path a 2D layer: it has to read pixels back every
  // frame anyway, so the copy is free and it keeps overlays working.
  const stage = createStage(
    frameSettings,
    { width: project.width, height: project.height },
    deps.renderer,
    true,
  );
  if (!stage) {
    const message = "This browser could not create a WebGL2 context to render with.";
    report("failed", 0, 0, null, message);
    return emptyResult(settings, "failed", message, now() - started);
  }
  const pool = new SourcePool(project, deps.blobs);
  const encoder = new GifEncoder({ width, height, loop: gif.loop, colors: gif.colors, dither: gif.dither });
  // GIF can only express a delay in whole centiseconds, so a rate that is not
  // a factor of 100 — 8 fps wants 12.5 cs — drifts if every frame is rounded
  // the same way. Taking each delay as the gap between two rounded cumulative
  // times spreads the remainder (12, 13, 12, 13…) and keeps the total right:
  // a 5.000 s source used to come out as a 5.200 s GIF.
  const delayAt = (i: number) =>
    Math.max(2, Math.round(((i + 1) * 100) / fps) - Math.round((i * 100) / fps));
  const note = clamped
    ? `Encoding GIF at ${width}x${height} — GIF files get unusable above ${GIF_MAX_EDGE}px, so the frame was scaled down.`
    : `Encoding GIF at ${width}x${height}.`;

  try {
    await loadFonts(deps.fonts);
    await primeOverlayImages(project, deps.blobs);
    const meter = new Meter();
    for (let i = 0; i < totalFrames; i++) {
      if (signal.aborted) {
        report("cancelled", 0, i, null, "Export cancelled.");
        return emptyResult(settings, "cancelled", "Export cancelled.", now() - started);
      }
      const t = i / fps;
      pool.releasePast(t);
      await renderFrame(stage, project, frameSettings, pool, t, signal);
      const data = readPixels(stage, width, height);
      if (data) encoder.addFrame(data.data, delayAt(i));

      const rate = meter.tick();
      report(
        "video",
        SPAN_PREPARE + (SPAN_AUDIO_END - SPAN_PREPARE) * ((i + 1) / totalFrames),
        i + 1,
        meter.eta(totalFrames - i - 1, 1),
        `${note} Frame ${i + 1} of ${totalFrames}${rate > 0 ? ` — ${rate.toFixed(1)} fps` : ""}`,
      );
      // Quantising a frame is hundreds of milliseconds of straight-line work,
      // so yield after every one rather than every sixteen.
      await breathe();
    }

    report("muxing", SPAN_AUDIO_END, totalFrames, null, "Writing the GIF…");
    const blob = encoder.finish();
    bytes = blob.size;
    const message = `Done — ${width}x${height}, ${fps} fps, ${totalFrames} frames.`;
    report("done", 1, totalFrames, 0, message);
    return {
      blob,
      fileName: `${settings.fileName}.gif`,
      width,
      height,
      duration,
      elapsed: now() - started,
      stage: "done",
      message,
      droppedFrames: 0,
      codec: "gif",
      realtime: false,
    } satisfies VideoExportResult;
  } catch (err) {
    const message = err instanceof Error ? err.message : "The GIF export failed.";
    report("failed", 0, 0, null, message);
    return emptyResult(settings, "failed", message, now() - started);
  } finally {
    pool.closeAll();
    stage.dispose();
  }
}
