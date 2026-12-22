/**
 * The machinery `export.ts` renders each output frame with.
 *
 * Split out of `export.ts` so that file can stay about the *pipeline* —
 * encode, mux, progress, cancel — while this one owns the three fiddly
 * stateful bits: a pool of decoders that opens lazily and closes early, the
 * GL-plus-2D canvas sandwich the picture is assembled in, and the rolling
 * ETA.
 *
 * The decoder pool is the reason this file exists. A ten-clip project will
 * happily hold ten hardware decoders open at once if you let it, and Chrome
 * starts failing `configure()` long before that on a laptop. So sources are
 * opened the first frame they are needed and closed the moment the playhead
 * passes the last clip that uses them, which for a normal edit means two or
 * three live at a time no matter how long the timeline is.
 */

import { openFrameSource, type FrameSource } from "./frames";
import { Renderer, type RenderLayer } from "./gl/renderer";
import { lutForClip } from "./gl/lut";
import { drawCaptions, drawOverlays } from "./overlay";
import { rampedMediaTime } from "./anim";
import { frameBackground, pushBackdropUnder } from "./backdrop";
import { stabilisedTransform } from "./stabilise";
import { clipsAt, resolveClipAt } from "./timeline";
import type { ResolvedClip } from "./timeline.keyframes";
import {
  clipEnd,
  type Clip,
  type ExportSettings,
  type MediaAsset,
  type Project,
} from "./types";

/* ---------------------------------------------------------------------------
   Talking to the timeline module

   `resolveClipAt(clip, tLocal)` collapses a clip's static values with
   whatever its keyframes say, and takes time measured from the start of the
   clip rather than from the start of the timeline — which is also how
   keyframes are stored, so moving a clip never disturbs its animation.
   Blend mode and the LUT are not animatable, so they are read off the clip.
--------------------------------------------------------------------------- */

/* ---------------------------------------------------------------------------
   Decoders
--------------------------------------------------------------------------- */

export class SourcePool {
  private readonly project: Project;
  private readonly blobs: Map<string, Blob>;
  private readonly lastUse = new Map<string, number>();
  private readonly open = new Map<string, FrameSource>();
  /** Assets we already tried and failed to open; do not keep retrying. */
  private readonly dead = new Set<string>();

  constructor(project: Project, blobs: Map<string, Blob>) {
    this.project = project;
    this.blobs = blobs;
    for (const clip of project.clips) {
      const end = clipEnd(clip);
      const prev = this.lastUse.get(clip.assetId) ?? 0;
      if (end > prev) this.lastUse.set(clip.assetId, end);
    }
    for (const o of project.overlays) {
      if (o.kind !== "image") continue;
      const prev = this.lastUse.get(o.assetId) ?? 0;
      if (o.end > prev) this.lastUse.set(o.assetId, o.end);
    }
  }

  private assetById(id: string): MediaAsset | null {
    return this.project.assets.find((a) => a.id === id) ?? null;
  }

  async get(assetId: string): Promise<FrameSource | null> {
    const existing = this.open.get(assetId);
    if (existing) return existing;
    if (this.dead.has(assetId)) return null;
    const asset = this.assetById(assetId);
    const blob = this.blobs.get(assetId);
    if (!asset || !blob) {
      this.dead.add(assetId);
      return null;
    }
    try {
      const src = await openFrameSource(asset, blob);
      this.open.set(assetId, src);
      return src;
    } catch {
      this.dead.add(assetId);
      return null;
    }
  }

  /** Close anything the playhead has gone past. Cheap; call it every frame. */
  releasePast(t: number): void {
    for (const [id, src] of this.open) {
      const last = this.lastUse.get(id);
      if (last === undefined || t <= last + 0.05) continue;
      try {
        src.close();
      } catch {
        /* a source that failed to close is not worth failing an export over */
      }
      this.open.delete(id);
    }
  }

  closeAll(): void {
    for (const src of this.open.values()) {
      try {
        src.close();
      } catch {
        /* same */
      }
    }
    this.open.clear();
  }
}

/* ---------------------------------------------------------------------------
   The canvas sandwich

   The GL renderer owns one canvas and draws the composited, scaled, enhanced
   picture into it. Overlays and captions are 2D drawing — text metrics,
   shadows, rounded rects — which WebGL has no business doing, so when the
   project has any they are painted into a second 2D canvas on top of the GL
   output. When it has none, that copy is skipped entirely and the GL canvas
   goes straight to the encoder.
--------------------------------------------------------------------------- */

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export type Stage = {
  readonly renderer: Renderer;
  /**
   * Aspect of the buffer clips are composited into — which is the output's
   * shape, not always the project's. Anything that has to know where the
   * letterbox bars fall (the backdrop) must use this and not `settings`.
   */
  readonly compositeAspect: number;
  /** What to hand the encoder each frame. */
  readonly output: AnyCanvas;
  /** 2D context over `output` when overlays are in play, else null. */
  readonly overlayCtx: Ctx2D | null;
  dispose(): void;
};

function makeCanvas(width: number, height: number): AnyCanvas {
  if (typeof document !== "undefined") {
    const c = document.createElement("canvas");
    c.width = width;
    c.height = height;
    return c;
  }
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(width, height);
  throw new Error("This environment has no canvas to render into.");
}

function get2d(c: AnyCanvas): Ctx2D | null {
  // `willReadFrequently` matters for the GIF path, which reads back every
  // frame; it costs nothing on the paths that do not.
  const ctx = c.getContext("2d", { willReadFrequently: true });
  return (ctx as Ctx2D | null) ?? null;
}

export function projectHasOverlays(p: Project, burnCaptions: boolean): boolean {
  const overlays = p.overlays.some((o) => !o.hidden);
  const captions = burnCaptions && p.captions.length > 0;
  return overlays || captions;
}

/**
 * Build the render target. `existing` lets the editor hand in the renderer it
 * is already using for the preview so the export does not need a second WebGL
 * context — browsers cap those at around sixteen per page.
 */
export function createStage(
  settings: ExportSettings,
  composite: { width: number; height: number },
  existing: Renderer | undefined,
  needOverlayLayer: boolean,
): Stage | null {
  // Clips are composited at the PROJECT's resolution and only then resampled
  // to the export size, which is what lets `present` do the Lanczos work.
  // Compositing straight into the output size would upscale every layer with
  // a plain bilinear texture fetch and leave the resample pass with nothing
  // to do — the quality settings would be silently inert.
  let width = Math.max(1, Math.round(composite.width));
  let height = Math.max(1, Math.round(composite.height));

  // ...but the resample is a plain stretch, so the composite has to be the
  // OUTPUT's shape. The export dialog lets width and height be typed
  // independently, and a 16:9 project exported at 1080x1920 was squeezing the
  // whole picture into the tall frame. Re-shaping here instead letterboxes it,
  // because the renderer contain-fits every layer into the frame it is given —
  // and it is also what makes the blurred backdrop appear in the bars.
  const outAspect = settings.width / Math.max(1, settings.height);
  const inAspect = width / height;
  if (Math.abs(outAspect - inAspect) > 0.01 * inAspect) {
    const area = width * height;
    width = Math.max(2, Math.round(Math.sqrt(area * outAspect)));
    height = Math.max(2, Math.round(Math.sqrt(area / outAspect)));
  }

  let renderer = existing ?? null;
  let ownsRenderer = false;
  if (!renderer) {
    const glCanvas = makeCanvas(width, height);
    renderer = Renderer.create(glCanvas);
    ownsRenderer = true;
  }
  if (!renderer) return null;
  renderer.resize(width, height);

  let overlayCanvas: AnyCanvas | null = null;
  let overlayCtx: Ctx2D | null = null;
  if (needOverlayLayer) {
    // Overlays and captions are drawn at the OUTPUT size so text stays crisp
    // rather than being scaled up with the picture.
    overlayCanvas = makeCanvas(settings.width, settings.height);
    overlayCtx = get2d(overlayCanvas);
    if (!overlayCtx) overlayCanvas = null;
  }

  const output = overlayCanvas ?? renderer.canvas;
  const captured = renderer;

  return {
    renderer: captured,
    compositeAspect: width / height,
    output,
    overlayCtx,
    dispose(): void {
      if (ownsRenderer) captured.dispose();
    },
  };
}

/* ---------------------------------------------------------------------------
   One frame
--------------------------------------------------------------------------- */

function trackIndex(project: Project, trackId: string): number {
  const i = project.tracks.findIndex((t) => t.id === trackId);
  return i < 0 ? 0 : i;
}

export type FrameRenderResult = {
  /** True when at least one layer actually got pixels. */
  drew: boolean;
  /** Clips whose frame could not be decoded at this time. */
  missed: number;
};

/**
 * Compose the frame at timeline second `t` into the stage.
 *
 * Returns rather than throws when a decode fails: a twenty-minute export must
 * not die because one frame in the middle of one clip came back empty. The
 * caller repeats the previous picture, counts the miss and carries on.
 */
export async function renderFrame(
  stage: Stage,
  project: Project,
  settings: ExportSettings,
  pool: SourcePool,
  t: number,
  signal?: AbortSignal,
  /** Output frame index; seeds the grain so a re-run looks the same. */
  frame = 0,
): Promise<FrameRenderResult> {
  const live = clipsAt(project, t)
    // A hidden *track* has to be dropped as well as a hidden clip, or the
    // preview and the exported file disagree about what is in the picture.
    .filter((c) => !c.hidden && !isHiddenTrack(project, c.trackId) && !isAudioTrack(project, c.trackId))
    .sort((a, b) => trackIndex(project, a.trackId) - trackIndex(project, b.trackId));

  const layers: RenderLayer[] = [];
  let missed = 0;

  for (const clip of live) {
    const src = await pool.get(clip.assetId);
    if (!src) {
      missed++;
      continue;
    }
    // `rampedMediaTime` is identical to `clipMediaTime` when the clip has
    // no speed ramp, so this is safe for every ordinary clip. The same value
    // keys the stabilisation correction below, so the correction is always
    // the one measured for the frame actually being drawn.
    const mediaT = rampedMediaTime(clip, t - clip.start);
    let texture: Awaited<ReturnType<FrameSource["frameAt"]>> = null;
    try {
      texture = await src.frameAt(mediaT, signal);
    } catch {
      texture = null;
    }
    if (!texture) {
      missed++;
      continue;
    }

    const r: ResolvedClip = resolveClipAt(clip, t - clip.start);
    const lut = lutForClip(project, clip.lutId);
    const trans = clip.transition;
    const kind = trans?.kind ?? "none";
    const dur = trans?.duration ?? 0;
    const into = t - clip.start;

    layers.push({
      texture,
      crop: r.crop,
      // Stabilisation is a per-frame corrective transform composed over the
      // clip's own. Keyed on media time, so a trimmed, reversed or
      // speed-changed clip still gets the correction measured for the frame
      // on screen. Neutral when the clip was never analysed.
      transform: stabilisedTransform(clip, r.transform, mediaT),
      key: clip.key ?? null,
      color: r.color,
      lut: lut ? { data: lut.data, size: lut.size, strength: clip.lutStrength } : null,
      opacity: r.opacity * fadeFactor(clip, t),
      blend: clip.blend,
      transition:
        kind !== "none" && dur > 0 && into >= 0 && into < dur
          ? { kind, progress: Math.min(1, Math.max(0, into / dur)) }
          : null,
    });

    // The blurred bed goes in directly beneath the shot it belongs to. The
    // preview makes the identical call, so the two cannot drift. The aspect
    // is the COMPOSITE's, not the export's: that is the frame the bars
    // actually appear in, and when the two differ the export used to decide
    // there was no gap to fill and drop the bed.
    pushBackdropUnder(layers, clip, stage.compositeAspect);
  }

  if (layers.length === 0 && missed > 0) {
    // Nothing to draw and something went wrong: tell the caller to repeat.
    return { drew: false, missed };
  }

  // `present: false` leaves the frame in the composite buffer so the single
  // present below does the scale and enhance once. `frame` seeds the grain so
  // an export is reproducible rather than re-rolling noise every run.
  // `mode: "colour"` paints instead of blurring, so it is answered by the
  // clear colour rather than by a layer.
  const background = frameBackground(live, project.background);
  stage.renderer.draw(layers, background, { present: false, frame });
  stage.renderer.present(settings.width, settings.height, settings.scaleKernel, settings.enhance);

  if (stage.overlayCtx) {
    const ctx = stage.overlayCtx;
    ctx.clearRect(0, 0, settings.width, settings.height);
    ctx.drawImage(
      stage.renderer.canvas as CanvasImageSource,
      0,
      0,
      settings.width,
      settings.height,
    );
    try {
      drawOverlays(ctx, project, t, settings.width, settings.height);
      if (settings.burnCaptions) drawCaptions(ctx, project, t, settings.width, settings.height);
    } catch {
      // An overlay that cannot draw itself loses its overlay, not the export.
    }
  }

  return { drew: true, missed };
}

function isAudioTrack(project: Project, trackId: string): boolean {
  return project.tracks.find((t) => t.id === trackId)?.kind === "audio";
}

function isHiddenTrack(project: Project, trackId: string): boolean {
  return project.tracks.find((t) => t.id === trackId)?.hidden === true;
}

/** Clip-level fade to and from black, as a plain opacity multiplier. */
function fadeFactor(clip: Clip, t: number): number {
  const into = t - clip.start;
  const left = clipEnd(clip) - t;
  let k = 1;
  if (clip.fadeIn > 0 && into < clip.fadeIn) k *= Math.max(0, into / clip.fadeIn);
  if (clip.fadeOut > 0 && left < clip.fadeOut) k *= Math.max(0, left / clip.fadeOut);
  return k;
}

/* ---------------------------------------------------------------------------
   Honest progress

   A linear "frame / total" guess is wrong for the whole of a real export: the
   first frames are slow while decoders warm up, and a project with four
   layers over one stretch and one over the rest changes pace halfway. So the
   rate is measured over the last thirty frames and nothing is claimed until
   there are enough samples to mean anything.
--------------------------------------------------------------------------- */

const WINDOW = 30;

export class Meter {
  private readonly times: number[] = [];
  private readonly started = now();

  /** Record a completed frame and return the current frames-per-second. */
  tick(): number {
    this.times.push(now());
    if (this.times.length > WINDOW) this.times.shift();
    return this.rate();
  }

  rate(): number {
    if (this.times.length < 4) return 0;
    const span = this.times[this.times.length - 1] - this.times[0];
    if (span <= 0) return 0;
    return (this.times.length - 1) / span;
  }

  /** Seconds remaining, or null while it is still settling. */
  eta(remaining: number, tailSeconds: number): number | null {
    const r = this.rate();
    if (r <= 0) return null;
    return remaining / r + tailSeconds;
  }

  get elapsed(): number {
    return now() - this.started;
  }
}

export function now(): number {
  return typeof performance !== "undefined" ? performance.now() / 1000 : Date.now() / 1000;
}

/** Yield to the event loop so the tab stays alive during a long export. */
export function breathe(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

/** Pull an ImageData out of whatever the stage ended up drawing into. */
export function readPixels(stage: Stage, width: number, height: number): ImageData | null {
  if (stage.overlayCtx) return stage.overlayCtx.getImageData(0, 0, width, height);
  const scratch = makeCanvas(width, height);
  const ctx = get2d(scratch);
  if (!ctx) return null;
  ctx.drawImage(stage.renderer.canvas as CanvasImageSource, 0, 0, width, height);
  return ctx.getImageData(0, 0, width, height);
}

export { makeCanvas, get2d };
export type { AnyCanvas, Ctx2D };
