/**
 * The unglamorous half of the renderer: context creation, shader compilation,
 * render-target pooling and texture uploads.
 *
 * It is a separate file because none of it is about pictures, and because the
 * two things in here that actually decide whether the editor is usable are
 * easy to lose in a thousand lines of pipeline:
 *
 *  1. **Render targets are pooled.** The chain allocates and frees targets
 *     every frame; actually calling `texImage2D` for a 4K RGBA16F buffer
 *     sixty times a second is ~500 MB/s of driver allocation and it stutters.
 *     The pool keys on exact size and hands the same objects back.
 *  2. **Source textures are reused.** A `VideoFrame` arrives with the same
 *     dimensions on every frame of a clip, so the texture object is created
 *     once and refilled with `texSubImage2D`. Reallocating per frame is the
 *     single most common reason a browser video editor drops frames.
 *
 * Everything returns null rather than throwing. A lost context or a driver
 * that will not compile a shader is a Tuesday, not an exception.
 */

/** What the ping-pong buffers are made of. */
export type Precision = "float" | "half" | "byte";

export type Target = {
  tex: WebGLTexture;
  fbo: WebGLFramebuffer;
  w: number;
  h: number;
};

export type TextureSource =
  | VideoFrame
  | ImageBitmap
  | HTMLVideoElement
  | HTMLCanvasElement
  | OffscreenCanvas;

/** Pixel dimensions of anything we can upload, without a union of casts at use sites. */
export function sourceSize(src: TextureSource): { w: number; h: number } {
  if (typeof VideoFrame !== "undefined" && src instanceof VideoFrame) {
    return { w: src.displayWidth || src.codedWidth, h: src.displayHeight || src.codedHeight };
  }
  if (typeof HTMLVideoElement !== "undefined" && src instanceof HTMLVideoElement) {
    return { w: src.videoWidth, h: src.videoHeight };
  }
  // ImageBitmap, HTMLCanvasElement and OffscreenCanvas all carry width/height.
  const sized = src as { width: number; height: number };
  return { w: sized.width, h: sized.height };
}

/* ---------------------------------------------------------------------------
   Context
--------------------------------------------------------------------------- */

export type Context = {
  gl: WebGL2RenderingContext;
  precision: Precision;
  /** Internal format of every intermediate buffer. */
  internalFormat: number;
  type: number;
  /** True when buffers hold linear light; false in the 8-bit fallback. */
  linear: boolean;
};

/**
 * Pick the best buffer format the device will actually render into.
 *
 * `EXT_color_buffer_float` is the one that matters: without it a WebGL2
 * context can *sample* half-float textures but cannot draw into them, and a
 * framebuffer-complete check is the only honest way to find out. We prefer
 * 16F over 32F deliberately — 11 bits of mantissa is about 2000 steps across
 * the usable range of a channel, far past the ~256 the output has, at half
 * the bandwidth. 32F is available on request for someone who wants it.
 */
export function createContext(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  prefer: Precision = "half",
): Context | null {
  let gl: WebGL2RenderingContext | null = null;
  try {
    gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      // The exporter grabs the canvas after the draw, sometimes after an
      // await. Without this the drawing buffer is allowed to be cleared the
      // moment the browser composites, and frames come back blank.
      preserveDrawingBuffer: true,
      powerPreference: "high-performance",
    }) as WebGL2RenderingContext | null;
  } catch {
    return null;
  }
  if (!gl) return null;

  const hasFloat = gl.getExtension("EXT_color_buffer_float") !== null;
  const hasHalf = hasFloat || gl.getExtension("EXT_color_buffer_half_float") !== null;
  // Linear filtering of 32-bit float textures is its own extension; without
  // it a float pipeline would fall back to nearest and every resample would
  // look like a nearest-neighbour zoom.
  const hasFloatLinear = gl.getExtension("OES_texture_float_linear") !== null;

  const order: Precision[] =
    prefer === "float" ? ["float", "half", "byte"] : prefer === "half" ? ["half", "byte"] : ["byte"];

  for (const want of order) {
    if (want === "float" && (!hasFloat || !hasFloatLinear)) continue;
    if (want === "half" && !hasHalf) continue;
    const internalFormat =
      want === "float" ? gl.RGBA32F : want === "half" ? gl.RGBA16F : gl.RGBA8;
    const type = want === "float" ? gl.FLOAT : want === "half" ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;
    if (want !== "byte" && !renderableCheck(gl, internalFormat, type)) continue;
    return { gl, precision: want, internalFormat, type, linear: want !== "byte" };
  }

  return { gl, precision: "byte", internalFormat: gl.RGBA8, type: gl.UNSIGNED_BYTE, linear: false };
}

function renderableCheck(gl: WebGL2RenderingContext, internalFormat: number, type: number): boolean {
  const tex = gl.createTexture();
  const fbo = gl.createFramebuffer();
  if (!tex || !fbo) return false;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, 4, 4, 0, gl.RGBA, type, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(fbo);
  gl.deleteTexture(tex);
  return ok;
}

/* ---------------------------------------------------------------------------
   Programs
--------------------------------------------------------------------------- */

/** A linked program with its uniform locations looked up on demand and kept. */
export class Pass {
  private readonly locs = new Map<string, WebGLUniformLocation | null>();

  private constructor(
    readonly gl: WebGL2RenderingContext,
    readonly program: WebGLProgram,
  ) {}

  static compile(gl: WebGL2RenderingContext, vert: string, frag: string): Pass | null {
    const vs = shader(gl, gl.VERTEX_SHADER, vert);
    const fs = shader(gl, gl.FRAGMENT_SHADER, frag);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      return null;
    }
    const p = gl.createProgram();
    if (!p) return null;
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.bindAttribLocation(p, 0, "a_pos");
    gl.linkProgram(p);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      gl.deleteProgram(p);
      return null;
    }
    return new Pass(gl, p);
  }

  /** Cached, because `getUniformLocation` is a string lookup into the driver. */
  at(name: string): WebGLUniformLocation | null {
    const hit = this.locs.get(name);
    if (hit !== undefined) return hit;
    const loc = this.gl.getUniformLocation(this.program, name);
    this.locs.set(name, loc);
    return loc;
  }

  f(name: string, v: number): void {
    const l = this.at(name);
    if (l) this.gl.uniform1f(l, v);
  }
  i(name: string, v: number): void {
    const l = this.at(name);
    if (l) this.gl.uniform1i(l, v);
  }
  v2(name: string, x: number, y: number): void {
    const l = this.at(name);
    if (l) this.gl.uniform2f(l, x, y);
  }
  v3(name: string, x: number, y: number, z: number): void {
    const l = this.at(name);
    if (l) this.gl.uniform3f(l, x, y, z);
  }
  v4(name: string, x: number, y: number, z: number, w: number): void {
    const l = this.at(name);
    if (l) this.gl.uniform4f(l, x, y, z, w);
  }

  dispose(): void {
    this.gl.deleteProgram(this.program);
  }
}

function shader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    // Kept to the console rather than thrown: a failed program means the
    // renderer reports itself unavailable and the caller uses the 2D path.
    if (typeof console !== "undefined") {
      console.warn("video/gl: shader failed to compile", gl.getShaderInfoLog(sh));
    }
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

/* ---------------------------------------------------------------------------
   Render-target pool
--------------------------------------------------------------------------- */

export class TargetPool {
  private readonly free = new Map<string, Target[]>();
  private readonly all: Target[] = [];

  constructor(private readonly ctx: Context) {}

  acquire(w: number, h: number): Target | null {
    const width = Math.max(1, Math.round(w));
    const height = Math.max(1, Math.round(h));
    const key = `${width}x${height}`;
    const pool = this.free.get(key);
    const reused = pool?.pop();
    if (reused) return reused;

    const { gl, internalFormat, type } = this.ctx;
    const tex = gl.createTexture();
    const fbo = gl.createFramebuffer();
    if (!tex || !fbo) {
      if (tex) gl.deleteTexture(tex);
      if (fbo) gl.deleteFramebuffer(fbo);
      return null;
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, width, height, 0, gl.RGBA, type, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    const t: Target = { tex, fbo, w: width, h: height };
    this.all.push(t);
    return t;
  }

  release(t: Target | null): void {
    if (!t) return;
    const key = `${t.w}x${t.h}`;
    const pool = this.free.get(key);
    if (pool) pool.push(t);
    else this.free.set(key, [t]);
  }

  /** Drop every target whose size is not in `keep`. Called after a resize. */
  trim(keep: Set<string>): void {
    const { gl } = this.ctx;
    for (const [key, pool] of this.free) {
      if (keep.has(key)) continue;
      for (const t of pool) {
        gl.deleteTexture(t.tex);
        gl.deleteFramebuffer(t.fbo);
        const i = this.all.indexOf(t);
        if (i >= 0) this.all.splice(i, 1);
      }
      this.free.delete(key);
    }
  }

  dispose(): void {
    const { gl } = this.ctx;
    for (const t of this.all) {
      gl.deleteTexture(t.tex);
      gl.deleteFramebuffer(t.fbo);
    }
    this.all.length = 0;
    this.free.clear();
  }
}

/* ---------------------------------------------------------------------------
   Source textures
--------------------------------------------------------------------------- */

/**
 * One texture per (slot, size). A slot is a layer index: layer 0's frames all
 * share a texture, layer 1's share another, and a clip that changes
 * resolution mid-timeline just allocates a second one.
 */
export class TextureCache {
  private readonly byKey = new Map<string, { tex: WebGLTexture; w: number; h: number }>();

  constructor(private readonly gl: WebGL2RenderingContext) {}

  upload(slot: number, src: TextureSource): { tex: WebGLTexture; w: number; h: number } | null {
    const gl = this.gl;
    const { w, h } = sourceSize(src);
    if (w <= 0 || h <= 0) return null;
    const key = `${slot}:${w}x${h}`;

    let entry = this.byKey.get(key);
    if (!entry) {
      const tex = gl.createTexture();
      if (!tex) return null;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      entry = { tex, w, h };
      this.byKey.set(key, entry);
    }

    gl.bindTexture(gl.TEXTURE_2D, entry.tex);
    // No UNPACK_FLIP_Y: sources keep v = 0 at the top of the picture and the
    // geometry shader is the one place that knows about it. See shaders.ts.
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    try {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, src);
    } catch {
      return null;
    }
    return entry;
  }

  dispose(): void {
    for (const e of this.byKey.values()) this.gl.deleteTexture(e.tex);
    this.byKey.clear();
  }
}

/* ---------------------------------------------------------------------------
   LUT textures
--------------------------------------------------------------------------- */

/**
 * Upload a cube as a `sampler3D`.
 *
 * RGBA16F rather than RGBA32F because half-float is filterable in core
 * WebGL2 while 32-bit float needs `OES_texture_float_linear` — and without
 * hardware trilinear a 17-cube would show its facets on every gradient. The
 * source stays `Float32Array`; GLES3 accepts FLOAT data into an RGBA16F
 * texture and converts on the way in.
 */
export function uploadLut(
  gl: WebGL2RenderingContext,
  existing: WebGLTexture | null,
  size: number,
  data: Float32Array,
): WebGLTexture | null {
  const tex = existing ?? gl.createTexture();
  if (!tex) return null;
  const rgba = new Float32Array(size * size * size * 4);
  for (let i = 0, o = 0; i < size * size * size; i++) {
    rgba[o++] = data[i * 3];
    rgba[o++] = data[i * 3 + 1];
    rgba[o++] = data[i * 3 + 2];
    rgba[o++] = 1;
  }
  gl.bindTexture(gl.TEXTURE_3D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.texImage3D(
    gl.TEXTURE_3D, 0, gl.RGBA16F, size, size, size, 0, gl.RGBA, gl.FLOAT, rgba,
  );
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
  return tex;
}

/* ---------------------------------------------------------------------------
   Geometry
--------------------------------------------------------------------------- */

/** The one unit quad every pass draws. Two triangles, no index buffer. */
export function createQuad(gl: WebGL2RenderingContext): { vao: WebGLVertexArrayObject; buf: WebGLBuffer } | null {
  const vao = gl.createVertexArray();
  const buf = gl.createBuffer();
  if (!vao || !buf) {
    if (vao) gl.deleteVertexArray(vao);
    if (buf) gl.deleteBuffer(buf);
    return null;
  }
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]),
    gl.STATIC_DRAW,
  );
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);
  return { vao, buf };
}

/** `#rrggbb` (or `#rgb`, or `rgb()`) to linear-light RGB. */
export function parseColor(css: string): [number, number, number] {
  const s = css.trim();
  let r = 0, g = 0, b = 0;
  if (s.startsWith("#")) {
    const hex = s.slice(1);
    if (hex.length === 3) {
      r = parseInt(hex[0] + hex[0], 16);
      g = parseInt(hex[1] + hex[1], 16);
      b = parseInt(hex[2] + hex[2], 16);
    } else if (hex.length >= 6) {
      r = parseInt(hex.slice(0, 2), 16);
      g = parseInt(hex.slice(2, 4), 16);
      b = parseInt(hex.slice(4, 6), 16);
    }
  } else {
    const m = s.match(/-?\d+(\.\d+)?/g);
    if (m && m.length >= 3) {
      r = Number(m[0]);
      g = Number(m[1]);
      b = Number(m[2]);
    }
  }
  const lin = (v: number) => {
    const x = Math.min(1, Math.max(0, v / 255));
    return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  };
  return [lin(r), lin(g), lin(b)];
}
