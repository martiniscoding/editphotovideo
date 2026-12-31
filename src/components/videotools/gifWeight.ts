"use client";

import { GifEncoder } from "../../video/export-gif";
import {
  SourcePool,
  breathe,
  createStage,
  readPixels,
  renderFrame,
} from "../../video/export-stage";
import type { ExportDeps } from "../../video/export-common";
import type { GifSettings } from "../../video/export-extras";
import { projectDuration, type ExportSettings, type Project } from "../../video/types";

/**
 * How heavy will this GIF be?
 *
 * This is the whole problem with GIFs and the reason ezgif takes six million
 * visits a month: the format has no inter-frame compression worth the name,
 * so size is roughly linear in frames × pixels and a careless choice produces
 * a forty-megabyte file that Discord will refuse. A number that appears only
 * after a two-minute encode is no use at all.
 *
 * So rather than modelling it — every bytes-per-pixel guess I tried was out
 * by a factor of three on real footage — this *measures* it: render three
 * frames spread across the clip through the same stage the real export uses,
 * encode them with the same `GifEncoder` at the same palette and dither, and
 * multiply. Because the encoder writes a local palette per frame and never
 * diffs against the frame before, per-frame cost really is close to constant
 * and the extrapolation holds.
 *
 * It costs about as much as encoding three frames, which is why the caller
 * debounces it behind `useSettled`.
 */

/** GIF89a header plus the Netscape looping block, plus the one-byte trailer. */
const GIF_FIXED_BYTES = 33;

const SAMPLES = 3;

export type GifWeight = {
  /** Bytes we expect the finished GIF to be. */
  bytes: number;
  frames: number;
  width: number;
  height: number;
  /** Seconds the sample encode took, which is what the full one scales from. */
  sampleSeconds: number;
};

export async function weighGif(
  project: Project,
  settings: ExportSettings,
  deps: ExportDeps,
  gif: GifSettings,
  signal: AbortSignal,
): Promise<GifWeight | null> {
  const duration = projectDuration(project);
  if (duration <= 0) return null;
  const fps = Math.max(1, Math.min(50, gif.frameRate));
  const frames = Math.max(1, Math.ceil(duration * fps));
  const samples = Math.min(frames, SAMPLES);

  const started = performance.now();
  const stage = createStage(
    settings,
    { width: project.width, height: project.height },
    deps.renderer,
    // `true` matches the real GIF path: it always wants the 2D layer, because
    // it reads pixels back every frame anyway.
    true,
  );
  if (!stage) return null;

  const pool = new SourcePool(project, deps.blobs);
  const encoder = new GifEncoder({
    width: settings.width,
    height: settings.height,
    loop: gif.loop,
    colors: gif.colors,
    dither: gif.dither,
  });

  try {
    for (let i = 0; i < samples; i++) {
      if (signal.aborted) return null;
      // Mid-cell, spread across the clip: sampling only the first frames of a
      // fade-in would weigh three nearly-black pictures and under-read badly.
      const t = ((i + 0.5) / samples) * duration;
      await renderFrame(stage, project, settings, pool, t, signal);
      const data = readPixels(stage, settings.width, settings.height);
      if (!data) return null;
      encoder.addFrame(data.data, Math.max(2, Math.round(100 / fps)));
      await breathe();
    }
    if (signal.aborted) return null;
    const blob = encoder.finish();
    const perFrame = Math.max(1, (blob.size - GIF_FIXED_BYTES) / samples);
    return {
      bytes: Math.round(GIF_FIXED_BYTES + perFrame * frames),
      frames,
      width: settings.width,
      height: settings.height,
      sampleSeconds: (performance.now() - started) / 1000,
    };
  } catch {
    // A weight we could not measure is a missing readout, not a failed page.
    return null;
  } finally {
    pool.closeAll();
    stage.dispose();
  }
}
