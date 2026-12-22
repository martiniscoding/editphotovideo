/**
 * What the monitor needs in order to turn a project into a layer stack: which
 * clips are live, how opaque they are, whether an overlay is going to read
 * pixels back out of the canvas, and the Canvas2D fallback for a machine that
 * cannot shade.
 *
 * Split out of `Preview.tsx` so that file is the loop and this is the
 * arithmetic. Everything here is pure and testable; none of it touches React.
 */

import { clipDuration, clipEnd, type Clip, type Project } from "@/video/types";
import { liveOverlays } from "@/video/overlay";
import type { RenderLayer } from "@/video/gl/renderer";
import * as T from "@/video/timeline";

export type Texture = Exclude<RenderLayer["texture"], HTMLCanvasElement>;

export function trackIndex(p: Project, trackId: string): number {
  const i = p.tracks.findIndex((t) => t.id === trackId);
  return i < 0 ? 0 : i;
}

/** Clips live at `t`, bottom track first, hidden ones dropped. */
export function visibleClipsAt(p: Project, t: number): Clip[] {
  let live: Clip[];
  try {
    live = T.clipsAt(p, t);
  } catch {
    live = p.clips.filter((c) => t >= c.start - 1e-6 && t < clipEnd(c));
  }
  return live
    .filter((c) => {
      const track = p.tracks.find((tr) => tr.id === c.trackId);
      return Boolean(track) && track?.kind === "video" && !track.hidden && !c.hidden;
    })
    .sort((a, b) => trackIndex(p, a.trackId) - trackIndex(p, b.trackId));
}

/** Opacity after the clip's own fade handles, applied to a resolved value. */
export function fadedOpacity(c: Clip, t: number, base: number): number {
  const d = clipDuration(c);
  const local = t - c.start;
  let o = base;
  if (c.fadeIn > 0 && local < c.fadeIn) o *= Math.max(0, local / c.fadeIn);
  if (c.fadeOut > 0 && local > d - c.fadeOut) o *= Math.max(0, (d - local) / c.fadeOut);
  return Math.max(0, Math.min(1, o));
}

/**
 * True when something on screen reads pixels back out of the overlay canvas.
 *
 * A blur or pixelate mask copies the picture underneath it, blurs it and puts
 * it back. The exporter blits the GL output into the overlay canvas before
 * calling `drawOverlays`, so there is something there to copy; the monitor
 * keeps a *transparent* overlay canvas over the GL one, so without this check
 * the mask would blur nothing and draw nothing. The blit is a full-canvas
 * copy, so it is only paid for when a patch is actually live.
 */
export function needsBackingCopy(p: Project, t: number): boolean {
  for (const o of liveOverlays(p, t)) {
    if (o.kind === "mask" && o.mode !== "black") return true;
  }
  return false;
}

/**
 * The Canvas2D path, used only when WebGL2 is missing. It honours the crop and
 * the opacity and nothing else, which is enough to keep the editor usable on a
 * machine that cannot shade — and the badge in the corner says as much.
 */
export function fallbackDraw(
  ctx: CanvasRenderingContext2D,
  layers: RenderLayer[],
  background: string,
  w: number,
  h: number,
): void {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, w, h);
  for (const layer of layers) {
    const tex = layer.texture;
    const tw =
      "displayWidth" in tex
        ? tex.displayWidth
        : "videoWidth" in tex
          ? tex.videoWidth
          : tex.width;
    const th =
      "displayHeight" in tex
        ? tex.displayHeight
        : "videoHeight" in tex
          ? tex.videoHeight
          : tex.height;
    if (!tw || !th) continue;
    const crop = layer.crop ?? { x: 0, y: 0, w: 1, h: 1 };
    const sx = crop.x * tw;
    const sy = crop.y * th;
    const sw = crop.w * tw;
    const sh = crop.h * th;
    const scale = Math.min(w / sw, h / sh) * Math.max(0.01, layer.transform.scale);
    const dw = sw * scale;
    const dh = sh * scale;
    ctx.globalAlpha = layer.opacity;
    try {
      ctx.drawImage(
        tex as CanvasImageSource,
        sx,
        sy,
        sw,
        sh,
        (w - dw) / 2,
        (h - dh) / 2,
        dw,
        dh,
      );
    } catch {
      // An unsupported texture type is skipped rather than fatal.
    }
  }
  ctx.globalAlpha = 1;
  ctx.restore();
}
