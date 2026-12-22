/**
 * The pass runner: one program cache, one quad, one pool of render targets,
 * and the handful of multi-pass effects that are pure functions of a texture.
 *
 * Split out of `renderer.ts` so that file can be about the *pipeline* — what
 * order things happen in and why — rather than about `activeTexture` calls.
 * Everything here hands back a freshly acquired target and never frees its
 * input: the caller owns the chain and decides what goes back to the pool,
 * because only the caller knows which buffer is the retained composite and
 * must not be recycled.
 */

import {
  createQuad,
  Pass,
  TargetPool,
  type Context,
  type Target,
} from "./glcore";
import {
  FRAG_BLIT,
  FRAG_COMPOSITE,
  FRAG_LAYER,
  FRAG_OUTPUT,
  VERT_GEOM,
  VERT_QUAD,
} from "./shaders";
import {
  FRAG_BICUBIC,
  FRAG_BLUR,
  FRAG_BOX_HALF,
  FRAG_DEBLOCK,
  FRAG_DENOISE,
  FRAG_LANCZOS,
  FRAG_UNSHARP,
} from "./shaders.passes";
import { FRAG_TRANSITION } from "./shaders.transitions";

/** Program keys. Compiled on first use so startup costs one vertex shader. */
export type PassName =
  | "layer" | "composite" | "transition" | "blit" | "blitFlip" | "output"
  | "blur" | "unsharp" | "denoise" | "deblock" | "lanczos" | "bicubic" | "boxHalf";

const SOURCES: Record<PassName, [vert: string, frag: string]> = {
  layer: [VERT_GEOM, FRAG_LAYER],
  composite: [VERT_QUAD, FRAG_COMPOSITE],
  transition: [VERT_QUAD, FRAG_TRANSITION],
  blit: [VERT_QUAD, FRAG_BLIT],
  // The one place a source texture (v = 0 at the top) is read by a
  // full-screen pass instead of by the geometry shader.
  blitFlip: [VERT_QUAD, FRAG_BLIT.replace("texture(u_src, v_uv)", "texture(u_src, vec2(v_uv.x, 1.0 - v_uv.y))")],
  output: [VERT_QUAD, FRAG_OUTPUT],
  blur: [VERT_QUAD, FRAG_BLUR],
  unsharp: [VERT_QUAD, FRAG_UNSHARP],
  denoise: [VERT_QUAD, FRAG_DENOISE],
  deblock: [VERT_QUAD, FRAG_DEBLOCK],
  lanczos: [VERT_QUAD, FRAG_LANCZOS],
  bicubic: [VERT_QUAD, FRAG_BICUBIC],
  boxHalf: [VERT_QUAD, FRAG_BOX_HALF],
};


export class Passes {
  private readonly programs = new Map<PassName, Pass | null>();
  private readonly pool: TargetPool;
  private emptyLut: WebGLTexture | null = null;
  private quad: { vao: WebGLVertexArrayObject; buf: WebGLBuffer } | null = null;

  constructor(readonly ctx: Context) {
    this.pool = new TargetPool(ctx);
    this.quad = createQuad(ctx.gl);
    // All compositing is done in shaders so the blend modes can read the
    // backdrop; fixed-function blending has to stay out of the way.
    ctx.gl.disable(ctx.gl.BLEND);
    ctx.gl.disable(ctx.gl.DEPTH_TEST);
    ctx.gl.disable(ctx.gl.SCISSOR_TEST);
  }

  /** False when the device could not give us a quad or the core programs. */
  get ready(): boolean {
    return this.quad !== null && this.pass("blit") !== null && this.pass("layer") !== null;
  }

  acquire(w: number, h: number): Target | null {
    return this.pool.acquire(w, h);
  }
  release(t: Target | null): void {
    this.pool.release(t);
  }
  trim(keep: Set<string>): void {
    this.pool.trim(keep);
  }

  simple(name: PassName, src: Target, w: number, h: number): Target | null {
    const pass = this.pass(name);
    const dst = this.pool.acquire(w, h);
    if (!pass || !dst) {
      if (dst) this.pool.release(dst);
      return null;
    }
    this.bindTarget(dst);
    this.use(pass);
    this.bindTexture(pass, "u_src", 0, src.tex);
    this.drawQuad();
    return dst;
  }

  resampleAxis(
    name: PassName, src: Target, w: number, h: number, ax: number, ay: number,
  ): Target | null {
    const pass = this.pass(name);
    const dst = this.pool.acquire(w, h);
    if (!pass || !dst) {
      if (dst) this.pool.release(dst);
      return null;
    }
    this.bindTarget(dst);
    this.use(pass);
    this.bindTexture(pass, "u_src", 0, src.tex);
    pass.v2("u_axis", ax, ay);
    const ratio = ax > 0 ? src.w / Math.max(1, w) : src.h / Math.max(1, h);
    pass.f("u_ratio", ratio);
    this.drawQuad();
    return dst;
  }

  /**
   * `radiusScale` keeps the kernel a constant fraction of the FRAME rather
   * than a constant number of pixels, so the same slider reads the same at
   * preview size and at export size. Pass 1 to denoise actual output pixels.
   */
  denoise(src: Target, strength: number, radiusScale = 1): Target {
    const pass = this.pass("denoise");
    const dst = this.pool.acquire(src.w, src.h);
    if (!pass || !dst) {
      if (dst) this.pool.release(dst);
      return src;
    }
    this.bindTarget(dst);
    this.use(pass);
    this.bindTexture(pass, "u_src", 0, src.tex);
    pass.v2("u_texel", radiusScale / src.w, radiusScale / src.h);
    pass.f("u_strength", strength);
    // A wider colour sigma smooths more aggressively; at full strength this
    // is about 7% of the range, which is above sensor noise and below the
    // step across any edge a viewer would notice losing.
    pass.f("u_sigmaColor", 0.02 + strength * 0.05);
    this.drawQuad();
    return dst;
  }

  deblock(src: Target, strength: number): Target | null {
    const pass = this.pass("deblock");
    const dst = this.pool.acquire(src.w, src.h);
    if (!pass || !dst) {
      if (dst) this.pool.release(dst);
      return null;
    }
    this.bindTarget(dst);
    this.use(pass);
    this.bindTexture(pass, "u_src", 0, src.tex);
    pass.v2("u_texel", 1 / src.w, 1 / src.h);
    pass.f("u_strength", strength);
    // 8 for AVC and most of VP9; 16 catches the coarse grid HEVC and AV1
    // leave on a really starved bitrate, and the two grids overlap anyway.
    pass.f("u_block", src.w >= 1600 ? 16 : 8);
    this.drawQuad();
    return dst;
  }

  gaussian(src: Target, sigma: number): Target {
    if (sigma <= 0.01) return src;
    const pass = this.pass("blur");
    const a = this.pool.acquire(src.w, src.h);
    const b = this.pool.acquire(src.w, src.h);
    if (!pass || !a || !b) {
      if (a) this.pool.release(a);
      if (b) this.pool.release(b);
      return src;
    }
    this.bindTarget(a);
    this.use(pass);
    this.bindTexture(pass, "u_src", 0, src.tex);
    pass.v2("u_step", 1 / src.w, 0);
    pass.f("u_sigma", sigma);
    this.drawQuad();

    this.bindTarget(b);
    this.bindTexture(pass, "u_src", 0, a.tex);
    pass.v2("u_step", 0, 1 / src.h);
    pass.f("u_sigma", sigma);
    this.drawQuad();

    this.pool.release(a);
    return b;
  }

  /** Blur a copy, then add back the difference. */
  unsharp(
    src: Target, amount: number, sigma: number, threshold: number,
  ): Target | null {
    if (amount <= 0) return null;
    const blurred = this.gaussian(src, sigma);
    if (blurred === src) return null;
    const pass = this.pass("unsharp");
    const dst = this.pool.acquire(src.w, src.h);
    if (!pass || !dst) {
      this.pool.release(blurred);
      if (dst) this.pool.release(dst);
      return null;
    }
    this.bindTarget(dst);
    this.use(pass);
    this.bindTexture(pass, "u_src", 0, src.tex);
    this.bindTexture(pass, "u_blur", 1, blurred.tex);
    pass.f("u_amount", amount);
    pass.f("u_threshold", threshold);
    pass.f("u_linear", this.ctx.linear ? 1 : 0);
    this.drawQuad();
    this.pool.release(blurred);
    return dst;
  }

  /* -----------------------------------------------------------------------
     Plumbing
  ----------------------------------------------------------------------- */

  pass(name: PassName): Pass | null {
    const hit = this.programs.get(name);
    if (hit !== undefined) return hit;
    const [vert, frag] = SOURCES[name];
    const built = Pass.compile(this.ctx.gl, vert, frag);
    this.programs.set(name, built);
    return built;
  }

  use(pass: Pass): void {
    this.ctx.gl.useProgram(pass.program);
  }

  bindTexture(pass: Pass, name: string, unit: number, tex: WebGLTexture): void {
    const { gl } = this.ctx;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    pass.i(name, unit);
  }

  /**
   * A `sampler3D` must always have a complete 3D texture behind it, even
   * when the shader never reads it: leaving unit 1 holding a 2D texture
   * makes the draw incomplete on a conformant driver and the frame goes
   * black. So there is a 1x1x1 cube that means "no LUT".
   */
  bindLut(pass: Pass, tex: WebGLTexture | null): void {
    const { gl } = this.ctx;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, tex ?? this.nullLut());
    pass.i("u_lut", 1);
    pass.f("u_hasLut", tex ? 1 : 0);
  }

  private nullLut(): WebGLTexture | null {
    if (this.emptyLut) return this.emptyLut;
    const { gl } = this.ctx;
    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_3D, tex);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, 1, 1, 1, 0, gl.RGBA, gl.FLOAT,
      new Float32Array([0, 0, 0, 1]));
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    this.emptyLut = tex;
    return tex;
  }

  bindTarget(t: Target): void {
    const { gl } = this.ctx;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.viewport(0, 0, t.w, t.h);
  }

  bindDefault(w: number, h: number): void {
    const { gl } = this.ctx;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
  }

  drawQuad(): void {
    const { gl } = this.ctx;
    if (!this.quad) return;
    gl.bindVertexArray(this.quad.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  dispose(): void {
    const { gl } = this.ctx;
    for (const p of this.programs.values()) p?.dispose();
    this.programs.clear();
    if (this.emptyLut) {
      gl.deleteTexture(this.emptyLut);
      this.emptyLut = null;
    }
    this.pool.dispose();
    if (this.quad) {
      gl.deleteVertexArray(this.quad.vao);
      gl.deleteBuffer(this.quad.buf);
      this.quad = null;
    }
  }
}
