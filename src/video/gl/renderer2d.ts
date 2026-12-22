/**
 * The Canvas2D fallback.
 *
 * It exists so that a browser without WebGL2 — an old iPad, a locked-down
 * enterprise build, a machine where the GPU process has crashed once too
 * often — still gets a working editor rather than an error screen. It
 * implements the same `draw`/`present` interface as the GL renderer and gets
 * as close to the same picture as `ctx.filter` can manage.
 *
 * What it cannot do, stated honestly rather than faked badly: there is no
 * linear-light compositing (so a crossfade dips a little dark), no per-pixel
 * tone masks (highlights/shadows/whites/blacks are folded into a single
 * brightness and contrast nudge), no LUTs, no denoise, no deblock and no
 * Lanczos. `precision` reports `"byte"` and `gpu` reports false so the UI can
 * say which one the user is on, which matters: someone wondering why their
 * grade looks flat deserves to be told the reason.
 */

import type { ColorAdjust, Enhance, ScaleKernel } from "../types";
import { sourceSize, type TextureSource } from "./glcore";
import type { DrawOptions, RenderLayer, VideoRenderer } from "./renderer";

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const BLEND_2D: Record<string, GlobalCompositeOperation> = {
  normal: "source-over",
  multiply: "multiply",
  screen: "screen",
  overlay: "overlay",
  add: "lighter",
  difference: "difference",
};

/** The subset of the grade `ctx.filter` can express, as a filter string. */
function filterFor(c: ColorAdjust): string {
  const parts: string[] = [];
  // Exposure plus the four tone sliders, collapsed into one brightness: the
  // alternative is a per-pixel ImageData pass, which at 1080p30 would make
  // the preview unusable on exactly the machines this path exists for.
  const bright = c.exposure / 110 + (c.shadows + c.blacks) / 900 + (c.highlights + c.whites) / 900;
  if (bright) parts.push(`brightness(${(1 + bright).toFixed(4)})`);
  if (c.contrast) parts.push(`contrast(${(1 + c.contrast / 110).toFixed(4)})`);
  const sat = c.saturation / 100 + (c.vibrance / 100) * 0.6;
  if (sat) parts.push(`saturate(${Math.max(0, 1 + sat).toFixed(4)})`);
  if (c.hue) parts.push(`hue-rotate(${c.hue.toFixed(2)}deg)`);
  if (c.grayscale) parts.push(`grayscale(${(c.grayscale / 100).toFixed(3)})`);
  if (c.sepia) parts.push(`sepia(${(c.sepia / 100).toFixed(3)})`);
  if (c.fade) parts.push(`opacity(${(1 - (c.fade / 100) * 0.18).toFixed(3)})`);
  if (c.blur) parts.push(`blur(${((c.blur / 100) * 24).toFixed(2)}px)`);
  return parts.length ? parts.join(" ") : "none";
}

function makeCanvas(w: number, h: number): HTMLCanvasElement | OffscreenCanvas {
  if (typeof document !== "undefined") {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return c;
  }
  return new OffscreenCanvas(w, h);
}

function ctx2d(c: HTMLCanvasElement | OffscreenCanvas): Ctx2D | null {
  const got = c.getContext("2d", { alpha: true });
  return (got as Ctx2D | null) ?? null;
}

class Renderer2D implements VideoRenderer {
  readonly gpu = false;
  readonly precision = "byte" as const;
  lost = false;

  private width = 1;
  private height = 1;
  private work = makeCanvas(1, 1);
  private scratch = makeCanvas(1, 1);

  constructor(readonly canvas: HTMLCanvasElement | OffscreenCanvas) {}

  resize(w: number, h: number): void {
    this.width = Math.max(1, Math.round(w));
    this.height = Math.max(1, Math.round(h));
    for (const c of [this.work, this.scratch]) {
      c.width = this.width;
      c.height = this.height;
    }
  }

  draw(layers: RenderLayer[], background: string, options: DrawOptions = {}): void {
    const ctx = ctx2d(this.work);
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.filter = "none";
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, this.width, this.height);

    for (const layer of layers) {
      if (layer.transition && layer.transition.kind !== "none") {
        this.drawTransitioned(ctx, layer);
      } else {
        ctx.save();
        ctx.globalAlpha = Math.max(0, Math.min(1, layer.opacity));
        ctx.globalCompositeOperation = BLEND_2D[layer.blend] ?? "source-over";
        ctx.filter = filterFor(layer.color);
        this.placeLayer(ctx, layer);
        ctx.restore();
      }
    }

    if (options.present !== false) {
      this.present(this.width, this.height, "none", NEUTRAL);
    }
  }

  /** Draw the layer alone onto the scratch canvas, then blend it in by kind. */
  private drawTransitioned(ctx: Ctx2D, layer: RenderLayer): void {
    const t = Math.max(0, Math.min(1, layer.transition?.progress ?? 1));
    const kind = layer.transition?.kind ?? "crossfade";
    const sc = ctx2d(this.scratch);
    if (!sc) return;
    sc.setTransform(1, 0, 0, 1, 0, 0);
    sc.globalCompositeOperation = "copy";
    sc.filter = "none";
    sc.globalAlpha = 1;
    sc.clearRect(0, 0, this.width, this.height);
    sc.globalCompositeOperation = "source-over";
    sc.filter = filterFor(layer.color);
    this.placeLayer(sc, layer);
    sc.filter = "none";

    const w = this.width;
    const h = this.height;
    const soft = Math.round(Math.min(w, h) * 0.035);
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, layer.opacity));

    switch (kind) {
      case "dipToBlack":
      case "dipToWhite": {
        const colour = kind === "dipToBlack" ? "#000000" : "#ffffff";
        if (t < 0.5) {
          ctx.globalAlpha *= t * 2;
          ctx.fillStyle = colour;
          ctx.fillRect(0, 0, w, h);
        } else {
          ctx.fillStyle = colour;
          ctx.fillRect(0, 0, w, h);
          ctx.globalAlpha *= (t - 0.5) * 2;
          ctx.drawImage(this.scratch, 0, 0);
        }
        break;
      }
      case "wipeLeft":
      case "wipeRight":
      case "wipeUp":
      case "wipeDown": {
        ctx.beginPath();
        const span = kind === "wipeLeft" || kind === "wipeRight" ? w : h;
        const edge = Math.round(t * (span + soft)) - soft;
        if (kind === "wipeRight") ctx.rect(0, 0, edge, h);
        else if (kind === "wipeLeft") ctx.rect(w - edge, 0, edge, h);
        else if (kind === "wipeDown") ctx.rect(0, 0, w, edge);
        else ctx.rect(0, h - edge, w, edge);
        ctx.clip();
        ctx.drawImage(this.scratch, 0, 0);
        break;
      }
      case "slideLeft":
      case "slideRight": {
        const dir = kind === "slideLeft" ? 1 : -1;
        // Shove the backdrop out as the new picture comes in.
        const below = this.snapshot(ctx);
        ctx.clearRect(0, 0, w, h);
        if (below) ctx.drawImage(below, -dir * t * w, 0);
        ctx.drawImage(this.scratch, dir * (1 - t) * w, 0);
        break;
      }
      case "circle": {
        const r = t * Math.hypot(w, h) * 0.5;
        ctx.beginPath();
        ctx.arc(w / 2, h / 2, r, 0, Math.PI * 2);
        ctx.clip();
        ctx.drawImage(this.scratch, 0, 0);
        break;
      }
      case "blur": {
        const bell = Math.sin(t * Math.PI) * Math.min(w, h) * 0.02;
        ctx.filter = `blur(${bell.toFixed(2)}px)`;
        ctx.globalAlpha *= t;
        ctx.drawImage(this.scratch, 0, 0);
        break;
      }
      case "whipPan": {
        const ease = t * t * (3 - 2 * t);
        const smear = Math.sin(t * Math.PI) * Math.min(w, h) * 0.05;
        ctx.filter = `blur(${smear.toFixed(2)}px)`;
        ctx.globalAlpha *= t < 0.35 ? 0 : t > 0.65 ? 1 : (t - 0.35) / 0.3;
        ctx.drawImage(this.scratch, -(1 - ease) * w * 0.6, 0);
        break;
      }
      default: {
        ctx.globalAlpha *= t;
        ctx.drawImage(this.scratch, 0, 0);
        break;
      }
    }
    ctx.restore();
  }

  /** A copy of the current working canvas, for transitions that move it. */
  private snapshot(ctx: Ctx2D): HTMLCanvasElement | OffscreenCanvas | null {
    const copy = makeCanvas(this.width, this.height);
    const c = ctx2d(copy);
    if (!c) return null;
    c.drawImage(ctx.canvas as CanvasImageSource, 0, 0);
    return copy;
  }

  /** Crop, quarter turns, flips, straighten, fit, scale and pan. */
  private placeLayer(ctx: Ctx2D, layer: RenderLayer): void {
    const size = sourceSize(layer.texture);
    if (size.w <= 0 || size.h <= 0) return;
    const crop = layer.crop ?? { x: 0, y: 0, w: 1, h: 1 };
    const sx = crop.x * size.w;
    const sy = crop.y * size.h;
    const sw = Math.max(1, crop.w * size.w);
    const sh = Math.max(1, crop.h * size.h);

    const t = layer.transform;
    const swap = t.rotate90 % 2 === 1;
    const cw = swap ? sh : sw;
    const ch = swap ? sw : sh;
    const fit = Math.min(this.width / cw, this.height / ch);
    // Straightening inside a frame bares the corners unless the picture is
    // scaled up to cover; same factor as the GL path and the photo engine.
    const a = (t.straighten * Math.PI) / 180;
    const ca = Math.abs(Math.cos(a));
    const sa = Math.abs(Math.sin(a));
    const cover = a === 0 ? 1 : Math.max((cw * ca + ch * sa) / cw, (cw * sa + ch * ca) / ch);
    const scale = fit * t.scale * cover;

    ctx.translate(this.width / 2 + t.offsetX * this.width, this.height / 2 + t.offsetY * this.height);
    ctx.rotate(a);
    ctx.rotate((t.rotate90 * Math.PI) / 2);
    ctx.scale(t.flipH ? -1 : 1, t.flipV ? -1 : 1);
    ctx.scale(scale, scale);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(layer.texture as CanvasImageSource, sx, sy, sw, sh, -sw / 2, -sh / 2, sw, sh);
  }

  /**
   * Scale into the output canvas. `kernel` is noted and ignored: a 2D context
   * offers exactly one resampler, and reimplementing Lanczos on the CPU here
   * would take longer than the frame it is trying to improve. The enhance
   * pass that *can* be honoured cheaply — saturation — is, through a filter.
   */
  present(width: number, height: number, _kernel: ScaleKernel, enhance: Enhance): void {
    const outW = Math.max(1, Math.round(width));
    const outH = Math.max(1, Math.round(height));
    if (this.canvas.width !== outW || this.canvas.height !== outH) {
      this.canvas.width = outW;
      this.canvas.height = outH;
    }
    const ctx = ctx2d(this.canvas);
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "copy";
    ctx.globalAlpha = 1;
    const parts: string[] = [];
    if (enhance.saturation) parts.push(`saturate(${(1 + enhance.saturation / 100).toFixed(3)})`);
    if (enhance.clarity) parts.push(`contrast(${(1 + enhance.clarity / 400).toFixed(3)})`);
    ctx.filter = parts.length ? parts.join(" ") : "none";
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(this.work, 0, 0, outW, outH);
    ctx.filter = "none";
    ctx.globalCompositeOperation = "source-over";
  }

  dispose(): void {
    this.work.width = 1;
    this.work.height = 1;
    this.scratch.width = 1;
    this.scratch.height = 1;
    this.lost = true;
  }
}

const NEUTRAL: Enhance = {
  sharpen: 0, denoise: 0, deblock: 0, clarity: 0, saturation: 0, grain: 0, dither: false,
};

/**
 * The fallback renderer. Always succeeds if the browser has a 2D context at
 * all; returns null only on the kind of machine where nothing would work.
 */
export function createRenderer2D(canvas: HTMLCanvasElement | OffscreenCanvas): VideoRenderer | null {
  const probe = canvas.getContext("2d");
  if (!probe) return null;
  return new Renderer2D(canvas);
}

export type { TextureSource };
