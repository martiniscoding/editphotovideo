/**
 * The one render pipeline for video.
 *
 * (decoded frames + per-clip looks) -> composite -> resample -> enhance -> canvas
 *
 * The preview runs this at whatever size the panel happens to be; the export
 * runs the identical code at the output size. There is no second path, which
 * is the only way "what you see is what you get" is ever true of an editor.
 *
 * Two decisions are worth stating, because everything else follows from them.
 *
 * **Linear light.** Every intermediate buffer holds linear values at half-float
 * precision. A crossfade, a Lanczos tap and a Gaussian are all weighted sums,
 * and a weighted sum of sRGB code values is not the weighted sum of the light
 * they stand for — that is exactly why a `globalAlpha` crossfade on a 2D canvas
 * goes muddy in the middle and this one does not. Where the device cannot render
 * to float at all we keep 8-bit buffers sRGB-encoded instead and tell the few
 * passes that care (`u_linear = 0`); 8 bits of *linear* would band visibly in
 * every shadow.
 *
 * **A neutral frame is a copy.** When one layer covers the frame with nothing
 * turned on and the output is the source size, the chain collapses to a single
 * blit with no colour conversion and no dither, so an "export at source
 * resolution, all sliders at zero" comes back bit-for-bit identical to what
 * went in. Anything less and an editor silently degrades footage that passes
 * through it untouched. See `fastPath` below for the exact conditions, and
 * `present` for why even the non-fast route survives a half-float round trip.
 *
 * This file is the pipeline — what happens in what order, and why. The GL
 * plumbing it drives (programs, the target pool, the individual effect
 * passes) lives in `passes.ts`, and the device-level detail in `glcore.ts`.
 */

import type { BlendMode, ColorAdjust, Crop, Enhance, ScaleKernel, Transform, TransitionKind } from "../types";
import { applyChromaKey, type ChromaKey } from "./keyer";
import {
  createContext,
  parseColor,
  sourceSize,
  TextureCache,
  uploadLut,
  type Pass,
  type Precision,
  type Target,
  type TextureSource,
} from "./glcore";
import { Passes, type PassName } from "./passes";
import { planResample, sharpenForScale } from "./scale";
import { TRANSITION_INDEX } from "./shaders.transitions";

export type RenderLayer = {
  texture: TextureSource;
  crop: Crop | null;
  transform: Transform;
  color: ColorAdjust;
  lut: { data: Float32Array; size: number; strength: number } | null;
  opacity: number;
  blend: BlendMode;
  /** Chroma key, pulled on the source plate before crop, transform or grade. */
  key?: ChromaKey | null;
  /** When set, this layer is mixed with the one below using the transition. */
  transition: { kind: TransitionKind; progress: number } | null;
};

export type DrawOptions = {
  /**
   * Leave the result in the internal buffer instead of putting it on the
   * canvas. An exporter that is about to call `present` with real settings
   * should pass false, so the frame is not scaled twice.
   */
  present?: boolean;
  /**
   * The timeline frame number. Grain is seeded from it, so a paused preview
   * that repaints does not re-roll its noise and an export is reproducible.
   * Left out, the seed simply advances on every draw.
   */
  frame?: number;
};

/** What both the WebGL2 renderer and the 2D fallback promise the editor. */
export interface VideoRenderer {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  readonly gpu: boolean;
  readonly precision: Precision;
  /** True once the GL context has gone away; the caller should recreate. */
  readonly lost: boolean;
  resize(w: number, h: number): void;
  draw(layers: RenderLayer[], background: string, options?: DrawOptions): void;
  present(width: number, height: number, kernel: ScaleKernel, enhance: Enhance): void;
  dispose(): void;
}

const BLEND_INDEX: Record<BlendMode, number> = {
  normal: 0,
  multiply: 1,
  screen: 2,
  overlay: 3,
  add: 4,
  difference: 5,
};

const COLOR_KEYS: (keyof ColorAdjust)[] = [
  "exposure", "contrast", "highlights", "shadows", "whites", "blacks",
  "saturation", "vibrance", "warmth", "tint", "hue", "sharpen", "denoise",
  "blur", "vignette", "grain", "fade", "grayscale", "sepia",
];

function colorIsNeutral(c: ColorAdjust): boolean {
  for (const k of COLOR_KEYS) if (c[k] !== 0) return false;
  return true;
}

function transformIsNeutral(t: Transform): boolean {
  return (
    t.rotate90 === 0 && !t.flipH && !t.flipV && t.straighten === 0 &&
    t.scale === 1 && t.offsetX === 0 && t.offsetY === 0
  );
}

function cropIsFull(c: Crop | null): boolean {
  return c === null || (c.x === 0 && c.y === 0 && c.w === 1 && c.h === 1);
}

function enhanceIsNeutral(e: Enhance): boolean {
  return e.sharpen === 0 && e.denoise === 0 && e.deblock === 0 &&
    e.clarity === 0 && e.saturation === 0 && e.grain === 0;
}

export class Renderer implements VideoRenderer {
  private readonly p: Passes;
  private readonly textures: TextureCache;
  private readonly luts = new Map<Float32Array, WebGLTexture>();

  private width = 1;
  private height = 1;
  /** The composited frame, kept between `draw` and `present`. */
  private composite: Target | null = null;
  /** True when `composite` holds untouched source bytes (the neutral path). */
  private compositeRaw = false;
  private background: [number, number, number] = [0, 0, 0];
  private seed = 0;
  private dead = false;
  private readonly onLost: () => void;

  readonly canvas: HTMLCanvasElement | OffscreenCanvas;

  private constructor(canvas: HTMLCanvasElement | OffscreenCanvas, passes: Passes) {
    this.canvas = canvas;
    this.p = passes;
    this.textures = new TextureCache(passes.ctx.gl);
    this.onLost = () => {
      this.dead = true;
    };
    // Not `preventDefault`ed: we do not try to restore in place. A lost
    // context means half the texture memory is gone anyway, and the editor
    // recreating the renderer is both simpler and more honest.
    canvas.addEventListener("webglcontextlost", this.onLost as EventListener);
  }

  /**
   * Never throws. A browser with no WebGL2, a blocked context, a driver that
   * will not link the grading shader — all of them come back as null and the
   * caller falls through to `createRenderer2D`.
   */
  static create(
    canvas: HTMLCanvasElement | OffscreenCanvas,
    options: { precision?: Precision } = {},
  ): Renderer | null {
    const ctx = createContext(canvas, options.precision ?? "half");
    if (!ctx) return null;
    const r = new Renderer(canvas, new Passes(ctx));
    if (!r.p.ready) {
      r.dispose();
      return null;
    }
    return r;
  }

  get gpu(): boolean {
    return true;
  }
  get precision(): Precision {
    return this.p.ctx.precision;
  }
  get lost(): boolean {
    return this.dead || this.p.ctx.gl.isContextLost();
  }

  resize(w: number, h: number): void {
    const width = Math.max(1, Math.round(w));
    const height = Math.max(1, Math.round(h));
    if (width === this.width && height === this.height) return;
    this.width = width;
    this.height = height;
    this.releaseComposite();
    // Keep only buffers at the new working size; a window drag would
    // otherwise accumulate a pool entry per intermediate size.
    this.p.trim(new Set([`${width}x${height}`]));
  }

  /* -----------------------------------------------------------------------
     Composition
  ----------------------------------------------------------------------- */

  /**
   * Background, then every layer bottom-up.
   *
   * Each layer is rendered into its own buffer (geometry + grading, then any
   * neighbourhood passes it asked for) and then combined with what is already
   * there — by a blend mode, or by a transition when the layer has one.
   * Compositing through a shader rather than `gl.blendFunc` is what makes
   * `overlay` and `difference` possible at all: those need to read the
   * backdrop, and fixed-function blending cannot.
   */
  draw(layers: RenderLayer[], background: string, options: DrawOptions = {}): void {
    if (this.lost) return;
    const { gl } = this.p.ctx;
    this.seed = options.frame === undefined ? (this.seed + 1) % 1024 : options.frame % 1024;
    this.background = parseColor(background);

    this.releaseComposite();

    if (this.fastPath(layers)) {
      if (options.present !== false) this.present(this.width, this.height, "none", NEUTRAL_OUT);
      return;
    }

    let base = this.p.acquire(this.width, this.height);
    if (!base) return;
    this.p.bindTarget(base);
    const bg = this.p.ctx.linear ? this.background : linearToSrgbTriple(this.background);
    gl.clearColor(bg[0], bg[1], bg[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i];
      const rendered = this.renderLayer(layer, i);
      if (!rendered) continue;

      const next = this.p.acquire(this.width, this.height);
      if (!next) {
        this.p.release(rendered);
        break;
      }

      if (layer.transition && layer.transition.kind !== "none") {
        this.runTransition(next, base, rendered, layer.transition);
        if (layer.opacity < 0.999) {
          // The transition already folded the backdrop in, so easing it back
          // towards the backdrop is exactly what partial opacity means here.
          const faded = this.p.acquire(this.width, this.height);
          if (faded) {
            this.runComposite(faded, base, next, layer.opacity, 0);
            this.p.release(next);
            this.p.release(base);
            this.p.release(rendered);
            base = faded;
            continue;
          }
        }
      } else {
        this.runComposite(next, base, rendered, layer.opacity, BLEND_INDEX[layer.blend] ?? 0);
      }

      this.p.release(rendered);
      this.p.release(base);
      base = next;
    }

    this.composite = base;
    this.compositeRaw = false;
    if (options.present !== false) this.present(this.width, this.height, "none", NEUTRAL_OUT);
  }

  /**
   * The lossless route: one full-frame layer with nothing turned on.
   *
   * It keeps the source bytes in the composite buffer untouched — no sRGB
   * decode, no background mix, no grading program — so a later `present` at
   * the same size is a straight copy. Half-float stores an 8-bit value with a
   * relative error under 2^-11, which is a fiftieth of a code value at the
   * top of the range, so the round trip back to 8 bits rounds to the byte it
   * started from.
   */
  private fastPath(layers: RenderLayer[]): boolean {
    if (layers.length !== 1) return false;
    const l = layers[0];
    if (l.opacity < 1 || l.blend !== "normal") return false;
    if (l.transition && l.transition.kind !== "none") return false;
    if (l.lut && l.lut.strength > 0) return false;
    if (l.key?.enabled) return false;
    if (!cropIsFull(l.crop) || !transformIsNeutral(l.transform)) return false;
    if (!colorIsNeutral(l.color)) return false;

    const size = sourceSize(l.texture);
    if (size.w !== this.width || size.h !== this.height) return false;

    const tex = this.textures.upload(0, l.texture);
    const pass = this.p.pass("blitFlip");
    const target = this.p.acquire(this.width, this.height);
    if (!tex || !pass || !target) {
      if (target) this.p.release(target);
      return false;
    }
    this.p.bindTarget(target);
    this.p.use(pass);
    this.p.bindTexture(pass, "u_src", 0, tex.tex);
    this.p.drawQuad();
    this.composite = target;
    this.compositeRaw = true;
    return true;
  }

  /** Geometry + grading + the per-layer neighbourhood passes. */
  private renderLayer(layer: RenderLayer, slot: number): Target | null {
    const { gl } = this.p.ctx;
    const tex = this.textures.upload(slot, layer.texture);
    const pass = this.p.pass("layer");
    if (!tex || !pass) return null;

    // The key is pulled on the SOURCE plate — before crop, transform and
    // grading. Keying after the grade would make the matte a function of the
    // grade (every saturation nudge would re-cut the edges), the eyedropper
    // samples source pixels so the shader must compare against them, and
    // choke/softness are measured in source pixels — at output size "half a
    // pixel" would mean a different distance in the preview than in the
    // export, which is exactly how a monitor starts lying about the file.
    const keyed = applyChromaKey(this.p, tex, layer.key);
    const source = keyed ?? tex;

    let target = this.p.acquire(this.width, this.height);
    if (!target) {
      this.p.release(keyed);
      return null;
    }

    const crop = layer.crop ?? { x: 0, y: 0, w: 1, h: 1 };
    const t = layer.transform;

    // The cropped source, in pixels, after any quarter turn.
    let cw = tex.w * crop.w;
    let ch = tex.h * crop.h;
    if (t.rotate90 % 2 === 1) [cw, ch] = [ch, cw];
    // Contain-fit into the output frame, then the clip's own scale on top.
    const fit = Math.min(this.width / Math.max(cw, 1e-6), this.height / Math.max(ch, 1e-6));
    const halfX = (cw * fit) / this.width / 2;
    const halfY = (ch * fit) / this.height / 2;

    this.p.bindTarget(target);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.p.use(pass);

    pass.v4("u_crop", crop.x, crop.y, crop.w, crop.h);
    pass.i("u_rot90", t.rotate90);
    pass.v2("u_flip", t.flipH ? -1 : 1, t.flipV ? -1 : 1);
    pass.f("u_angle", (t.straighten * Math.PI) / 180);
    pass.f("u_scale", t.scale);
    pass.v2("u_offset", t.offsetX, t.offsetY);
    pass.v2("u_half", halfX, halfY);
    pass.f("u_aspect", this.width / this.height);
    pass.f("u_linear", this.p.ctx.linear ? 1 : 0);
    pass.f("u_seed", this.seed);

    const c = layer.color;
    pass.f("u_exposure", c.exposure / 100);
    pass.f("u_contrast", c.contrast / 100);
    pass.f("u_highlights", c.highlights / 100);
    pass.f("u_shadows", c.shadows / 100);
    pass.f("u_whites", c.whites / 100);
    pass.f("u_blacks", c.blacks / 100);
    pass.f("u_saturation", c.saturation / 100);
    pass.f("u_vibrance", c.vibrance / 100);
    pass.f("u_warmth", c.warmth / 100);
    pass.f("u_tint", c.tint / 100);
    pass.f("u_hue", (c.hue * Math.PI) / 180);
    pass.f("u_vignette", c.vignette / 100);
    pass.f("u_grain", c.grain / 100);
    pass.f("u_fade", c.fade / 100);
    pass.f("u_grayscale", c.grayscale / 100);
    pass.f("u_sepia", c.sepia / 100);

    this.p.bindTexture(pass, "u_src", 0, source.tex);
    const lutTex = layer.lut && layer.lut.strength > 0 ? this.lutTexture(layer.lut) : null;
    this.p.bindLut(pass, lutTex);
    pass.f("u_lutStrength", layer.lut ? Math.min(1, Math.max(0, layer.lut.strength)) : 0);

    this.p.drawQuad();
    if (keyed) this.p.release(keyed);

    // Neighbourhood work, in the order a colourist would: clean first, then
    // soften, then sharpen what is left. Each step hands back a new buffer,
    // so the one it replaced goes straight back to the pool.
    const replace = (next: Target | null) => {
      if (!next || next === target) return;
      this.p.release(target);
      target = next;
    };
    // Radii are a fraction of the frame, never a fixed pixel count: the
    // preview composites at a smaller size than the export, and a fixed
    // pixel radius would sharpen a different level of detail in each, so the
    // monitor would disagree with the file. `blur` below already did this;
    // sharpen and denoise now follow it. 1080 is the reference height the
    // slider feel was tuned against.
    const detail = this.height / 1080;
    if (c.denoise > 0) replace(this.p.denoise(target, c.denoise / 100, detail));
    if (c.blur > 0) replace(this.p.gaussian(target, (c.blur / 100) * 0.03 * this.height));
    if (c.sharpen > 0) {
      // 1.6 rather than 0.8: at the old radius the Gaussian the mask
      // subtracts is under one pixel wide at 1080 and a quarter of one in the
      // monitor, so `base - blurred` was ~0 and the slider moved nothing at
      // any resolution. Measured: a full-strength sharpen changed the mean
      // pixel by 0.002/255 before and ~2/255 after.
      replace(this.p.unsharp(target, (c.sharpen / 100) * 1.4, 1.6 * detail, 0.006));
    }
    return target;
  }

  private runComposite(dst: Target, below: Target, above: Target, opacity: number, blend: number): void {
    const pass = this.p.pass("composite");
    if (!pass) return;
    this.p.bindTarget(dst);
    this.p.use(pass);
    this.p.bindTexture(pass, "u_dst", 0, below.tex);
    this.p.bindTexture(pass, "u_src", 1, above.tex);
    pass.f("u_opacity", Math.min(1, Math.max(0, opacity)));
    pass.i("u_blend", blend);
    pass.f("u_linear", this.p.ctx.linear ? 1 : 0);
    this.p.drawQuad();
  }

  private runTransition(
    dst: Target, from: Target, to: Target,
    tr: { kind: TransitionKind; progress: number },
  ): void {
    const pass = this.p.pass("transition");
    if (!pass) return;
    this.p.bindTarget(dst);
    this.p.use(pass);
    this.p.bindTexture(pass, "u_from", 0, from.tex);
    this.p.bindTexture(pass, "u_to", 1, to.tex);
    pass.i("u_kind", TRANSITION_INDEX[tr.kind] ?? 1);
    pass.f("u_progress", tr.progress);
    pass.f("u_softness", 0.035);
    pass.f("u_aspect", this.width / this.height);
    pass.f("u_linear", this.p.ctx.linear ? 1 : 0);
    this.p.drawQuad();
  }

  /* -----------------------------------------------------------------------
     Output
  ----------------------------------------------------------------------- */

  /**
   * Scale and polish the composited frame into the canvas at `width` x `height`.
   *
   * Pass order, and why:
   *
   *   deblock -> denoise -> box halvings -> kernel -> clarity -> sharpen
   *   -> saturation + grain + encode + dither
   *
   * Deblock and denoise run *before* any resample: deblock needs the encoder's
   * block grid still sitting on integer pixels, and denoising before a
   * downscale means the downscale averages clean pixels instead of smearing
   * noise into them. Sharpening runs *after*, because the thing being
   * sharpened is the output, not the source. Every pass whose strength is zero
   * is skipped outright — a no-op pass is still a full-screen fill, and three
   * of those at 4K is the whole frame budget.
   */
  present(width: number, height: number, kernel: ScaleKernel, enhance: Enhance): void {
    if (this.lost) return;
    const src = this.composite;
    if (!src) return;

    const outW = Math.max(1, Math.round(width));
    const outH = Math.max(1, Math.round(height));
    if (this.canvas.width !== outW || this.canvas.height !== outH) {
      this.canvas.width = outW;
      this.canvas.height = outH;
    }

    const plan = planResample(src.w, src.h, outW, outH, kernel);
    const sizeMatches = src.w === outW && src.h === outH;
    const nothingToDo = sizeMatches && plan.kernel === "none" && plan.halvings === 0 &&
      enhanceIsNeutral(enhance);

    // The lossless case: untouched source bytes, nothing asked of them.
    // Dither is skipped here on purpose — a sub-LSB offset is exactly what
    // would stop this being bit-for-bit identical to the source.
    if (nothingToDo && this.compositeRaw) {
      const blit = this.p.pass("blit");
      if (blit) {
        this.p.bindDefault(outW, outH);
        this.p.use(blit);
        this.p.bindTexture(blit, "u_src", 0, src.tex);
        this.p.drawQuad();
        return;
      }
    }

    // Everything downstream assumes linear light. The raw buffer is not, so
    // decode it once before entering the chain.
    let cur = src;
    let owned = false;
    if (this.compositeRaw && this.p.ctx.linear) {
      const decoded = this.p.acquire(src.w, src.h);
      if (decoded) {
        // FRAG_OUTPUT is the encoder; here we need its inverse, which the
        // layer shader already does on every sample. Reuse it with a neutral
        // grade rather than carrying a thirteenth program for one case.
        this.decodeInto(decoded, src);
        cur = decoded;
        owned = true;
      }
    }

    const step = (next: Target | null): void => {
      if (!next) return;
      if (owned) this.p.release(cur);
      cur = next;
      owned = true;
    };

    if (enhance.deblock > 0) step(this.p.deblock(cur, enhance.deblock / 100));
    if (enhance.denoise > 0) {
      const out = this.p.denoise(cur, enhance.denoise / 100);
      if (out !== cur) step(out);
    }

    for (let i = 0; i < plan.halvings; i++) {
      step(this.p.simple("boxHalf", cur, Math.max(1, cur.w >> 1), Math.max(1, cur.h >> 1)));
    }

    if (plan.kernel !== "none" && (cur.w !== outW || cur.h !== outH)) {
      const name: PassName = plan.kernel === "lanczos" ? "lanczos" : "bicubic";
      step(this.p.resampleAxis(name, cur, outW, cur.h, 1, 0));
      step(this.p.resampleAxis(name, cur, outW, outH, 0, 1));
    }

    if (enhance.clarity > 0) {
      // Clarity is an unsharp mask with a wide radius: it moves local
      // contrast rather than edges, which is why the threshold is zero.
      const sigma = Math.max(3, outH * 0.012);
      step(this.p.unsharp(cur, (enhance.clarity / 100) * 0.9, sigma, 0));
    }
    if (enhance.sharpen > 0) {
      const tuned = sharpenForScale(enhance.sharpen / 100, src.w, src.h, outW, outH);
      step(this.p.unsharp(cur, tuned.amount, tuned.sigma, tuned.threshold));
    }

    const out = this.p.pass("output");
    if (out) {
      this.p.bindDefault(outW, outH);
      this.p.use(out);
      this.p.bindTexture(out, "u_src", 0, cur.tex);
      pass3(out, "u_background", this.background);
      out.f("u_linear", this.p.ctx.linear && !(this.compositeRaw && cur === src) ? 1 : 0);
      out.f("u_saturation", enhance.saturation / 100);
      out.f("u_grain", enhance.grain / 100);
      out.f("u_dither", enhance.dither ? 1 : 0);
      out.f("u_seed", this.seed);
      this.p.drawQuad();
    }

    if (owned) this.p.release(cur);
  }

  /* -----------------------------------------------------------------------
     Individual passes
  ----------------------------------------------------------------------- */

  /** sRGB -> linear, via the layer program with every slider at neutral. */
  private decodeInto(dst: Target, src: Target): void {
    const pass = this.p.pass("layer");
    if (!pass) return;
    this.p.bindTarget(dst);
    this.p.use(pass);
    // Identity geometry: full crop, no turns, exact fit, so each output texel
    // samples the matching source texel. The layer shader's own sRGB decode
    // is the whole point of routing through it.
    pass.i("u_rot90", 0);
    pass.v2("u_flip", 1, 1);
    pass.f("u_angle", 0);
    pass.f("u_scale", 1);
    pass.v2("u_offset", 0, 0);
    pass.v2("u_half", 0.5, 0.5);
    pass.f("u_aspect", dst.w / dst.h);
    pass.f("u_linear", this.p.ctx.linear ? 1 : 0);
    for (const n of ["u_exposure", "u_contrast", "u_highlights", "u_shadows", "u_whites",
      "u_blacks", "u_saturation", "u_vibrance", "u_warmth", "u_tint", "u_hue",
      "u_vignette", "u_grain", "u_fade", "u_grayscale", "u_sepia",
      "u_hasLut", "u_lutStrength"]) pass.f(n, 0);
    // The composite buffer is a render target (v = 0 at the bottom) but the
    // geometry shader expects a source (v = 0 at the top), so flip the crop.
    pass.v4("u_crop", 0, 1, 1, -1);
    this.p.bindLut(pass, null);
    this.p.bindTexture(pass, "u_src", 0, src.tex);
    this.p.drawQuad();
  }

  private lutTexture(lut: { data: Float32Array; size: number }): WebGLTexture | null {
    const hit = this.luts.get(lut.data);
    if (hit) return hit;
    const tex = uploadLut(this.p.ctx.gl, null, lut.size, lut.data);
    if (!tex) return null;
    // A handful of cubes is all anyone has on screen at once; evicting the
    // oldest keeps a session of browsing looks from leaking GPU memory.
    if (this.luts.size >= 6) {
      const first = this.luts.keys().next();
      if (!first.done) {
        const old = this.luts.get(first.value);
        if (old) this.p.ctx.gl.deleteTexture(old);
        this.luts.delete(first.value);
      }
    }
    this.luts.set(lut.data, tex);
    return tex;
  }

  private releaseComposite(): void {
    if (this.composite) this.p.release(this.composite);
    this.composite = null;
    this.compositeRaw = false;
  }

  dispose(): void {
    const { gl } = this.p.ctx;
    this.canvas.removeEventListener("webglcontextlost", this.onLost as EventListener);
    this.releaseComposite();
    for (const t of this.luts.values()) gl.deleteTexture(t);
    this.luts.clear();
    this.textures.dispose();
    this.p.dispose();
    this.dead = true;
  }
}

/** What `draw` uses for its implicit present: resize nothing, polish nothing. */
const NEUTRAL_OUT: Enhance = {
  sharpen: 0, denoise: 0, deblock: 0, clarity: 0, saturation: 0, grain: 0, dither: true,
};

function pass3(p: Pass, name: string, v: [number, number, number]): void {
  p.v3(name, v[0], v[1], v[2]);
}

function linearToSrgbTriple(c: [number, number, number]): [number, number, number] {
  const f = (x: number) => (x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055);
  return [f(c[0]), f(c[1]), f(c[2])];
}

export { createRenderer2D } from "./renderer2d";
