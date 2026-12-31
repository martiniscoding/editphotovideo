/**
 * The export pipeline.
 *
 * One function walks the project's output timebase frame by frame, composites
 * each frame through the same renderer the preview uses, encodes it and hands
 * it to a muxer. Everything else in this file — stills, audio-only, GIF — is
 * the same walk with a different thing on the end.
 *
 * Three decisions are worth stating, because they are what makes this usable
 * on a real twenty-minute timeline rather than a demo:
 *
 *  - **Nothing fails the whole job.** A frame that will not decode repeats the
 *    previous picture and increments a counter. An overlay that throws loses
 *    itself. A codec the browser will not take degrades down the chain, and if
 *    all of them fail we record the canvas with MediaRecorder in real time.
 *    The one thing the caller always gets back is a file and an honest
 *    message about what happened to it.
 *
 *  - **Cancellation resolves, it does not reject.** An `AbortSignal` fires and
 *    the promise settles with stage `"cancelled"` after every frame, decoder,
 *    encoder and renderer has been closed. A rejection here means a `catch`
 *    somewhere in the UI treats a deliberate stop as a crash.
 *
 *  - **The progress bar is measured, not modelled.** The ETA comes from the
 *    rate of the last thirty frames plus the known cost of the audio and mux
 *    tail, and the video phase deliberately stops at 80% so audio does not
 *    have to be a lie told between 90 and 100.
 */

import {
  AudioTrackEncoder,
  RecorderEncoder,
  VideoTrackEncoder,
  type CodecChoice,
} from "./encode";
import { mixdown } from "./audio/mix";
import { primeOverlayImages } from "./overlay";
import {
  Meter,
  SourcePool,
  breathe,
  createStage,
  get2d,
  makeCanvas,
  now,
  projectHasOverlays,
  renderFrame,
  type Stage,
} from "./export-stage";
import { capabilities, estimateSize, validateSettings } from "./quality";
import {
  projectDuration,
  type AudioCodecId,
  type Capabilities,
  type ExportProgress,
  type ExportResult,
  type ExportSettings,
  type ExportStage,
  type Project,
} from "./types";
import {
  SPAN_AUDIO_END,
  SPAN_PREPARE,
  SPAN_VIDEO_END,
  clamp01,
  emptyResult,
  extensionFor,
  loadFonts,
  makeMuxer,
  type ExportDeps,
  type Muxer,
  type Report,
  type VideoExportResult,
} from "./export-common";

export type { ExportDeps, VideoExportResult } from "./export-common";
export {
  DEFAULT_GIF,
  exportAudioOnly,
  exportGif,
  exportStill,
  type GifSettings,
  type StillFormat,
} from "./export-extras";

/* ---------------------------------------------------------------------------
   exportProject
--------------------------------------------------------------------------- */

export async function exportProject(
  project: Project,
  rawSettings: ExportSettings,
  deps: ExportDeps,
  onProgress: (p: ExportProgress) => void,
  signal: AbortSignal,
): Promise<VideoExportResult> {
  // Defence in depth on the frame size. Three paths upstream already round to
  // even — the crop tool, the typed width/height fields and the destination
  // presets — and `exportWarnings` has always *told* the user odd dimensions
  // get rounded. Nothing actually did it here, so the promise was empty and
  // any new path that skipped those guards would hand 4:2:0 chroma an odd
  // dimension: the encoder rounds silently, the muxer writes what it was
  // given, and the file contradicts itself. One chokepoint, once.
  const settings: ExportSettings =
    rawSettings.width % 2 === 0 && rawSettings.height % 2 === 0
      ? rawSettings
      : {
          ...rawSettings,
          width: rawSettings.width + (rawSettings.width % 2),
          height: rawSettings.height + (rawSettings.height % 2),
        };

  const started = now();
  const duration = projectDuration(project);
  const fps = Math.max(1, settings.frameRate);
  const totalFrames = Math.max(1, Math.ceil(duration * fps));
  let bytes = 0;
  let dropped = 0;

  const report = (
    stage: ExportStage,
    progress: number,
    frame: number,
    eta: number | null,
    message: string,
  ): void => {
    onProgress({
      stage,
      progress: clamp01(progress),
      frame,
      frames: totalFrames,
      eta,
      bytes,
      message,
    });
  };

  report("preparing", 0, 0, null, "Checking what this browser can encode…");

  const caps = await capabilities();
  const problems = validateSettings(settings, caps);
  if (problems.fatal.length > 0) {
    const message = problems.fatal[0];
    report("failed", 0, 0, null, message);
    return emptyResult(settings, "failed", message, now() - started);
  }
  if (duration <= 0) {
    const message = "There is nothing on the timeline to export.";
    report("failed", 0, 0, null, message);
    return emptyResult(settings, "failed", message, now() - started);
  }
  if (signal.aborted) return cancelled(settings, started, report);

  await loadFonts(deps.fonts);
  // Image overlays draw from a bitmap cache that is empty until it is primed,
  // so without this every ImageOverlay silently renders nothing.
  await primeOverlayImages(project, deps.blobs);

  const needOverlay = projectHasOverlays(project, settings.burnCaptions);
  const stage = createStage(
    settings,
    { width: project.width, height: project.height },
    deps.renderer,
    needOverlay,
  );
  if (!stage) {
    const message = "This browser could not create a WebGL2 context to render with.";
    report("failed", 0, 0, null, message);
    return emptyResult(settings, "failed", message, now() - started);
  }

  const pool = new SourcePool(project, deps.blobs);

  // Audio first, as a decision rather than as work: the realtime fallback has
  // to have the mixed buffer before it starts recording.
  const wantAudio = settings.includeAudio && caps.encodeAudio.length > 0;

  let muxer: Muxer | null = null;

  try {
    const video = await VideoTrackEncoder.create(settings, caps, (chunk, meta) => {
      bytes += chunk.byteLength;
      muxer?.addVideoChunk(chunk, meta);
    });

    if (!video) {
      return await exportRealtime(
        project,
        settings,
        deps,
        stage,
        pool,
        totalFrames,
        duration,
        started,
        report,
        signal,
      );
    }

    // The video codec may have degraded (say VP9 -> H.264), which flips the
    // container to MP4. The audio codec has to follow, or a WebM request that
    // fell back to H.264 would write Opus into an MP4 — a file most players
    // refuse to open. AAC rides in MP4, Opus in WebM.
    const audioCodec: AudioCodecId = video.container === "mp4" ? "aac" : "opus";
    const audioSettings: ExportSettings =
      audioCodec === settings.audioCodec ? settings : { ...settings, audioCodec };

    muxer = makeMuxer(video.container, {
      width: settings.width,
      height: settings.height,
      frameRate: fps,
      ...(wantAudio
        ? {
            audio: {
              sampleRate: settings.sampleRate,
              channels: settings.channels,
              codec: audioCodec,
            },
          }
        : {}),
    });

    /* ---- video ------------------------------------------------------- */

    report("video", SPAN_PREPARE, 0, null, video.note);
    const meter = new Meter();
    // Rough cost of the audio and mux tail, so the ETA does not promise zero
    // while there is still a minute of mixing to do.
    const tail = wantAudio ? duration * 0.08 + 1.5 : 1;

    for (let i = 0; i < totalFrames; i++) {
      if (signal.aborted) {
        video.dispose();
        return cancelled(settings, started, report);
      }
      const t = i / fps;
      pool.releasePast(t);

      const res = await renderFrame(stage, project, settings, pool, t, signal, i);
      if (!res.drew) dropped++;

      const frame = new VideoFrame(stage.output as CanvasImageSource, {
        timestamp: Math.round((i * 1e6) / fps),
        duration: Math.round(1e6 / fps),
      });
      try {
        await video.encode(frame, i);
      } finally {
        frame.close();
      }

      const rate = meter.tick();
      const done = (i + 1) / totalFrames;
      const eta = meter.eta(totalFrames - i - 1, tail);
      report(
        "video",
        SPAN_PREPARE + (SPAN_VIDEO_END - SPAN_PREPARE) * done,
        i + 1,
        eta,
        rate > 0
          ? `Encoding frame ${i + 1} of ${totalFrames} — ${rate.toFixed(1)} fps`
          : `Encoding frame ${i + 1} of ${totalFrames}`,
      );

      // Every sixteen frames is often enough to keep the tab responsive and
      // rare enough that the yields do not dominate a fast export.
      if (i % 16 === 15) await breathe();
    }

    await video.flush();
    const codec = video.codec;
    video.dispose();
    pool.closeAll();

    if (signal.aborted) return cancelled(settings, started, report);

    /* ---- audio ------------------------------------------------------- */

    if (wantAudio) {
      report("audio", SPAN_VIDEO_END, totalFrames, null, "Mixing audio…");
      try {
        const buffer = await mixdown(
          project,
          deps.blobs,
          settings.sampleRate,
          settings.channels,
          (f) => {
            report(
              "audio",
              SPAN_VIDEO_END + (SPAN_AUDIO_END - SPAN_VIDEO_END) * 0.7 * clamp01(f),
              totalFrames,
              null,
              "Mixing audio…",
            );
          },
          signal,
        );
        if (signal.aborted) return cancelled(settings, started, report);

        const audio = await AudioTrackEncoder.create(audioSettings, (chunk, meta) => {
          bytes += chunk.byteLength;
          muxer?.addAudioChunk(chunk, meta);
        });
        if (audio) {
          try {
            await audio.encodeBuffer(
              buffer,
              (f) => {
                report(
                  "audio",
                  SPAN_VIDEO_END +
                    (SPAN_AUDIO_END - SPAN_VIDEO_END) * (0.7 + 0.3 * clamp01(f)),
                  totalFrames,
                  null,
                  "Encoding audio…",
                );
              },
              signal,
            );
            await audio.flush();
          } finally {
            audio.dispose();
          }
        }
      } catch {
        // A soundtrack that will not mix should not cost someone the picture;
        // the file still gets written, silently.
      }
    }

    if (signal.aborted) return cancelled(settings, started, report);

    /* ---- mux --------------------------------------------------------- */

    report("muxing", SPAN_AUDIO_END, totalFrames, null, "Writing the file…");
    const blob = muxer.finish();
    muxer = null;
    const elapsed = now() - started;

    const parts: string[] = [];
    parts.push(`${settings.width}x${settings.height} at ${fps} fps`);
    if (video.degraded) parts.push(video.note);
    if (dropped > 0) {
      parts.push(
        `${dropped} frame${dropped === 1 ? "" : "s"} could not be decoded and repeated the frame before.`,
      );
    }
    const message = `Done — ${parts.join(". ")}.`;
    bytes = blob.size;
    report("done", 1, totalFrames, 0, message);

    return {
      blob,
      fileName: `${settings.fileName}.${extensionFor(video.container)}`,
      width: settings.width,
      height: settings.height,
      duration,
      elapsed,
      stage: "done",
      message,
      droppedFrames: dropped,
      codec,
      realtime: false,
    } satisfies VideoExportResult;
  } catch (err) {
    const message = err instanceof Error ? err.message : "The export failed.";
    report("failed", 0, 0, null, message);
    return emptyResult(settings, "failed", message, now() - started);
  } finally {
    pool.closeAll();
    stage.dispose();
  }
}

function cancelled(
  settings: ExportSettings,
  started: number,
  report: Report,
): VideoExportResult {
  const message = "Export cancelled.";
  report("cancelled", 0, 0, null, message);
  return emptyResult(settings, "cancelled", message, now() - started);
}

/* ---------------------------------------------------------------------------
   The realtime path

   No WebCodecs encoder: render into a plain canvas at wall-clock pace and let
   MediaRecorder capture it. The frame rate is whatever the machine keeps up
   with, and a two-minute video takes two minutes — which is in every progress
   message, because a silent four-hundred-percent slowdown is the sort of
   thing people file bugs about.
--------------------------------------------------------------------------- */

async function exportRealtime(
  project: Project,
  settings: ExportSettings,
  deps: ExportDeps,
  stage: Stage,
  pool: SourcePool,
  totalFrames: number,
  duration: number,
  started: number,
  report: Report,
  signal: AbortSignal,
): Promise<VideoExportResult> {
  const fps = Math.max(1, settings.frameRate);

  // MediaRecorder captures a DOM canvas; the stage may be drawing into an
  // OffscreenCanvas, so the frames are blitted into one it can see.
  const visible = makeCanvas(settings.width, settings.height);
  if (!(typeof HTMLCanvasElement !== "undefined" && visible instanceof HTMLCanvasElement)) {
    const message = "This browser has no WebCodecs encoder and no canvas to record from.";
    report("failed", 0, 0, null, message);
    return emptyResult(settings, "failed", message, now() - started);
  }
  const vctx = get2d(visible);
  if (!vctx) {
    const message = "This browser could not create a 2D context to record from.";
    report("failed", 0, 0, null, message);
    return emptyResult(settings, "failed", message, now() - started);
  }

  let audioBuffer: AudioBuffer | null = null;
  if (settings.includeAudio) {
    report("audio", SPAN_PREPARE, 0, null, "Mixing audio…");
    try {
      audioBuffer = await mixdown(
        project,
        deps.blobs,
        settings.sampleRate,
        settings.channels,
        () => undefined,
        signal,
      );
    } catch {
      audioBuffer = null;
    }
  }
  if (signal.aborted) return cancelled(settings, started, report);

  const rec = RecorderEncoder.create({ canvas: visible, settings, audio: audioBuffer });
  if (!rec) {
    const message = "This browser cannot encode video: neither WebCodecs nor MediaRecorder works here.";
    report("failed", 0, 0, null, message);
    return emptyResult(settings, "failed", message, now() - started);
  }

  const warn = `Recording in real time — this browser has no frame-accurate encoder, so the export takes about as long as the video (${Math.round(duration)} s).`;
  report("video", SPAN_PREPARE, 0, duration, warn);

  let dropped = 0;
  const wallStart = now();
  rec.start();
  try {
    for (let i = 0; i < totalFrames; i++) {
      if (signal.aborted) {
        rec.abort();
        return cancelled(settings, started, report);
      }
      const t = i / fps;
      pool.releasePast(t);
      const res = await renderFrame(stage, project, settings, pool, t, signal, i);
      if (!res.drew) dropped++;
      vctx.drawImage(stage.output as CanvasImageSource, 0, 0, settings.width, settings.height);

      // Hold the wall clock to the timeline; MediaRecorder samples the canvas
      // as it goes, so running ahead would make the video play back fast.
      const target = wallStart + t + 1 / fps;
      const wait = (target - now()) * 1000;
      await new Promise((r) => setTimeout(r, Math.max(0, wait)));

      const done = (i + 1) / totalFrames;
      report(
        "video",
        SPAN_PREPARE + (SPAN_AUDIO_END - SPAN_PREPARE) * done,
        i + 1,
        Math.max(0, duration - t),
        warn,
      );
    }
    report("muxing", SPAN_AUDIO_END, totalFrames, null, "Finishing the recording…");
    const blob = await rec.stop();
    const message = `Done — recorded in real time as ${rec.container.toUpperCase()}${dropped > 0 ? `, ${dropped} frames repeated` : ""}.`;
    report("done", 1, totalFrames, 0, message);
    return {
      blob,
      fileName: `${settings.fileName}.${extensionFor(rec.container)}`,
      width: settings.width,
      height: settings.height,
      duration,
      elapsed: now() - started,
      stage: "done",
      message,
      droppedFrames: dropped,
      codec: rec.mimeType,
      realtime: true,
    };
  } catch (err) {
    rec.abort();
    const message = err instanceof Error ? err.message : "The recording failed.";
    report("failed", 0, 0, null, message);
    return emptyResult(settings, "failed", message, now() - started);
  }
}

/* ---------------------------------------------------------------------------
   Convenience
--------------------------------------------------------------------------- */

/** What the dialog should warn about before someone starts a long job. */
export function exportWarnings(
  project: Project,
  settings: ExportSettings,
  caps: Capabilities,
): string[] {
  const out = validateSettings(settings, caps).warnings;
  // Width and height are typed independently in the dialog, so an aspect that
  // does not match the project is one keystroke away. The export letterboxes
  // rather than stretching, but that is still not what the monitor is showing.
  const projAspect = project.width / Math.max(1, project.height);
  const outAspect = settings.width / Math.max(1, settings.height);
  if (Math.abs(outAspect - projAspect) > 0.01 * projAspect) {
    out.push(
      `The export frame is a different shape from the project (${settings.width}×${settings.height} against ${project.width}×${project.height}), so the picture will have bars the monitor does not show. Change the project's frame shape to match if that is not what you want.`,
    );
  }
  const size = estimateSize(settings, projectDuration(project));
  if (size > 2 * 1024 * 1024 * 1024) {
    out.push("This export is over 2 GB, which some filesystems and most upload forms will refuse.");
  }
  return out;
}

/** Save a finished export. Revokes the object URL once the click has landed. */
export function downloadResult(result: ExportResult): void {
  if (typeof document === "undefined" || result.blob.size === 0) return;
  const url = URL.createObjectURL(result.blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = result.fileName;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export type { CodecChoice };
