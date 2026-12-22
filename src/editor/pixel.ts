/**
 * The tone pass.
 *
 * `ctx.filter` can only do a handful of things, and none of them are
 * tone-mapped: there is no way to recover highlights, lift shadows, pull the
 * black point or add local contrast with it. So those run here, as a real
 * per-pixel pass.
 *
 * WebGL2 does the work when the browser has it. The same code path runs for
 * the on-screen preview and for the full-resolution export, so what you see
 * is what gets saved. If WebGL2 is missing or the context is lost, a plain
 * typed-array pass produces the same picture, just slower.
 */
import type { Adjustments } from "./types";

export type ToneParams = {
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  clarity: number;
  sharpen: number;
  vibrance: number;
  grain: number;
};

export function toneParams(a: Adjustments): ToneParams {
  return {
    highlights: a.highlights / 100,
    shadows: a.shadows / 100,
    whites: a.whites / 100,
    blacks: a.blacks / 100,
    clarity: a.clarity / 100,
    sharpen: a.sharpen / 100,
    vibrance: a.vibrance / 100,
    grain: a.grain / 100,
  };
}

export function toneIsNeutral(p: ToneParams) {
  return (
    p.highlights === 0 &&
    p.shadows === 0 &&
    p.whites === 0 &&
    p.blacks === 0 &&
    p.clarity === 0 &&
    p.sharpen === 0 &&
    p.vibrance === 0 &&
    p.grain === 0
  );
}

/* ---------------------------------------------------------------------------
   Shaders
--------------------------------------------------------------------------- */

const VERT = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

/** Pass 1: pull luminance out so the clarity blur only moves one channel. */
const FRAG_LUMA = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_src;
out vec4 o;
void main() {
  vec3 c = texture(u_src, v_uv).rgb;
  o = vec4(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), 1.0);
}`;

/** Passes 2 and 3: a separable gaussian, run on the small luminance buffer. */
const FRAG_BLUR = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_src;
uniform vec2 u_dir;
out vec4 o;
void main() {
  float w[5];
  w[0] = 0.2270270270;
  w[1] = 0.1945945946;
  w[2] = 0.1216216216;
  w[3] = 0.0540540541;
  w[4] = 0.0162162162;
  float sum = texture(u_src, v_uv).r * w[0];
  for (int i = 1; i < 5; i++) {
    vec2 off = u_dir * float(i) * 1.3;
    sum += texture(u_src, v_uv + off).r * w[i];
    sum += texture(u_src, v_uv - off).r * w[i];
  }
  o = vec4(vec3(sum), 1.0);
}`;

/** Final pass: tone curve, vibrance, clarity, sharpen, grain. */
const FRAG_TONE = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_src;
uniform sampler2D u_blur;
uniform vec2 u_sharpStep;
uniform float u_highlights;
uniform float u_shadows;
uniform float u_whites;
uniform float u_blacks;
uniform float u_clarity;
uniform float u_sharpen;
uniform float u_vibrance;
uniform float u_grain;
uniform float u_seed;
out vec4 o;

const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}

void main() {
  vec4 src = texture(u_src, v_uv);
  // The canvas arrives premultiplied; work in straight alpha so a transparent
  // PNG does not pick up dark fringes.
  vec3 c = src.a > 0.0031 ? src.rgb / src.a : src.rgb;
  vec3 c0 = c;
  float lum = dot(c, LUMA);

  // Four masks over the tone range. Shadows and highlights are broad;
  // blacks and whites bite only at the very ends.
  float lo = clamp(1.0 - lum, 0.0, 1.0);
  float hi = clamp(lum, 0.0, 1.0);
  float mShadow = lo * lo;
  float mBlack  = lo * lo * lo * lo;
  float mHigh   = hi * hi;
  float mWhite  = hi * hi * hi * hi;

  c += u_shadows    * 0.55 * mShadow;
  c += u_highlights * 0.55 * mHigh;
  c += u_blacks     * 0.40 * mBlack;
  c += u_whites     * 0.40 * mWhite;

  // Local contrast. The blurred luminance is a wide, cheap low pass, so the
  // difference is the detail that clarity exaggerates.
  if (u_clarity != 0.0) {
    float base = texture(u_blur, v_uv).r;
    float detail = dot(c, LUMA) - base;
    // Protect the extremes, where pushing detail only produces halos.
    float guard = 1.0 - mWhite - mBlack;
    c += detail * u_clarity * 2.2 * clamp(guard, 0.0, 1.0);
  }

  // Unsharp mask from a four-tap neighbourhood of the original pixels.
  if (u_sharpen != 0.0) {
    vec3 n =
      texture(u_src, v_uv + vec2(u_sharpStep.x, 0.0)).rgb +
      texture(u_src, v_uv - vec2(u_sharpStep.x, 0.0)).rgb +
      texture(u_src, v_uv + vec2(0.0, u_sharpStep.y)).rgb +
      texture(u_src, v_uv - vec2(0.0, u_sharpStep.y)).rgb;
    c += (c0 * 4.0 - n) * u_sharpen * 0.30;
  }

  // Vibrance: lift the dull pixels, leave the already-vivid ones alone.
  if (u_vibrance != 0.0) {
    float mx = max(c.r, max(c.g, c.b));
    float mn = min(c.r, min(c.g, c.b));
    float sat = clamp(mx - mn, 0.0, 1.0);
    float amt = u_vibrance * (1.0 - sat) * 1.25;
    float g = dot(c, LUMA);
    c = mix(vec3(g), c, 1.0 + amt);
  }

  if (u_grain != 0.0) {
    float n = hash(v_uv * vec2(1920.0, 1080.0) + u_seed) - 0.5;
    // Grain is most visible in the midtones, as it is on film.
    float weight = 1.0 - abs(dot(c, LUMA) * 2.0 - 1.0);
    c += n * u_grain * 0.22 * weight;
  }

  c = clamp(c, 0.0, 1.0);
  o = vec4(c * src.a, src.a);
}`;

/* ---------------------------------------------------------------------------
   A small, reused WebGL2 context
--------------------------------------------------------------------------- */

type Programs = {
  gl: WebGL2RenderingContext;
  canvas: HTMLCanvasElement;
  luma: WebGLProgram;
  blur: WebGLProgram;
  tone: WebGLProgram;
  vao: WebGLVertexArrayObject;
};

let cached: Programs | null = null;
let glBroken = false;

function compile(gl: WebGL2RenderingContext, type: number, src: string) {
  const sh = gl.createShader(type);
  if (!sh) throw new Error("shader");
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error(log ?? "shader compile failed");
  }
  return sh;
}

function link(gl: WebGL2RenderingContext, fragSrc: string) {
  const p = gl.createProgram();
  if (!p) throw new Error("program");
  const vs = compile(gl, gl.VERTEX_SHADER, VERT);
  const fs = compile(gl, gl.FRAGMENT_SHADER, fragSrc);
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  gl.bindAttribLocation(p, 0, "a_pos");
  gl.linkProgram(p);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(p);
    gl.deleteProgram(p);
    throw new Error(log ?? "program link failed");
  }
  return p;
}

function getPrograms(): Programs | null {
  if (glBroken) return null;
  if (cached && !cached.gl.isContextLost()) return cached;
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2", {
      premultipliedAlpha: true,
      preserveDrawingBuffer: true,
      antialias: false,
      depth: false,
      stencil: false,
    });
    if (!gl) {
      glBroken = true;
      return null;
    }
    const vao = gl.createVertexArray();
    const buf = gl.createBuffer();
    if (!vao || !buf) throw new Error("buffers");
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 3, -1, -1, 3]),
      gl.STATIC_DRAW,
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    cached = {
      gl,
      canvas,
      vao,
      luma: link(gl, FRAG_LUMA),
      blur: link(gl, FRAG_BLUR),
      tone: link(gl, FRAG_TONE),
    };
    canvas.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      cached = null;
    });
    return cached;
  } catch {
    glBroken = true;
    cached = null;
    return null;
  }
}

function makeTexture(gl: WebGL2RenderingContext, w: number, h: number) {
  const t = gl.createTexture();
  if (!t) throw new Error("texture");
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}

/**
 * Runs the tone pass over `canvas` in place. Returns false when WebGL2 could
 * not do it, so the caller can fall back.
 */
function runGL(canvas: HTMLCanvasElement, p: ToneParams, seed: number): boolean {
  const progs = getPrograms();
  if (!progs) return false;
  const { gl, canvas: glCanvas, vao } = progs;
  const W = canvas.width;
  const H = canvas.height;
  if (W < 1 || H < 1) return false;
  const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
  if (W > maxTex || H > maxTex) return false;

  const created: Array<WebGLTexture | WebGLFramebuffer | null> = [];
  try {
    glCanvas.width = W;
    glCanvas.height = H;

    // Upload the composite.
    const srcTex = gl.createTexture();
    created.push(srcTex);
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.bindVertexArray(vao);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);

    let blurTex = srcTex;

    if (p.clarity !== 0) {
      // Clarity's low pass runs at an eighth of the size: a wide radius for
      // almost nothing, and the result is only ever read with linear filtering.
      const bw = Math.max(2, Math.round(W / 8));
      const bh = Math.max(2, Math.round(H / 8));
      const texA = makeTexture(gl, bw, bh);
      const texB = makeTexture(gl, bw, bh);
      const fbo = gl.createFramebuffer();
      created.push(texA, texB, fbo);

      const drawTo = (tex: WebGLTexture) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        gl.viewport(0, 0, bw, bh);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      };

      gl.useProgram(progs.luma);
      gl.uniform1i(gl.getUniformLocation(progs.luma, "u_src"), 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, srcTex);
      drawTo(texA);

      gl.useProgram(progs.blur);
      gl.uniform1i(gl.getUniformLocation(progs.blur, "u_src"), 0);
      const dirLoc = gl.getUniformLocation(progs.blur, "u_dir");

      gl.uniform2f(dirLoc, 1 / bw, 0);
      gl.bindTexture(gl.TEXTURE_2D, texA);
      drawTo(texB);

      gl.uniform2f(dirLoc, 0, 1 / bh);
      gl.bindTexture(gl.TEXTURE_2D, texB);
      drawTo(texA);

      blurTex = texA;
    }

    // Final pass, straight to the GL canvas.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    gl.useProgram(progs.tone);
    const u = (n: string) => gl.getUniformLocation(progs.tone, n);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, srcTex);
    gl.uniform1i(u("u_src"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, blurTex);
    gl.uniform1i(u("u_blur"), 1);

    // Keep the sharpening radius a constant fraction of the picture, so the
    // preview and the full-size export look the same amount sharpened.
    const r = Math.max(1, Math.round(Math.max(W, H) / 1100));
    gl.uniform2f(u("u_sharpStep"), r / W, r / H);
    gl.uniform1f(u("u_highlights"), p.highlights);
    gl.uniform1f(u("u_shadows"), p.shadows);
    gl.uniform1f(u("u_whites"), p.whites);
    gl.uniform1f(u("u_blacks"), p.blacks);
    gl.uniform1f(u("u_clarity"), p.clarity);
    gl.uniform1f(u("u_sharpen"), p.sharpen);
    gl.uniform1f(u("u_vibrance"), p.vibrance);
    gl.uniform1f(u("u_grain"), p.grain);
    gl.uniform1f(u("u_seed"), seed);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(null);

    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "copy";
    ctx.drawImage(glCanvas, 0, 0);
    ctx.restore();
    return true;
  } catch {
    return false;
  } finally {
    for (const o of created) {
      if (!o) continue;
      // Not gl.isTexture / gl.isFramebuffer. Those reject a wrong-typed
      // argument outright -- gl.isTexture(framebuffer) throws a TypeError
      // rather than returning false -- and this runs in a `finally`, so the
      // throw escaped past the `catch` that exists to fall back to the CPU.
      // Any photo with clarity set builds a framebuffer, so the whole render
      // threw on every WebGL2 machine.
      //
      // They also answer false for an object that was never bound, which left
      // untouched textures undeleted. `instanceof` is right on both counts.
      if (o instanceof WebGLTexture) gl.deleteTexture(o);
      else if (o instanceof WebGLFramebuffer) gl.deleteFramebuffer(o);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
}

/* ---------------------------------------------------------------------------
   CPU fallback — same picture, no GPU
--------------------------------------------------------------------------- */

/** A quick box blur of a single channel, used for clarity without a GPU. */
function boxBlur(src: Float32Array, w: number, h: number, radius: number) {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const span = radius * 2 + 1;
  for (let y = 0; y < h; y++) {
    let acc = 0;
    const row = y * w;
    for (let i = -radius; i <= radius; i++) acc += src[row + Math.min(w - 1, Math.max(0, i))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = acc / span;
      acc -= src[row + Math.min(w - 1, Math.max(0, x - radius))];
      acc += src[row + Math.min(w - 1, Math.max(0, x + radius + 1))];
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let i = -radius; i <= radius; i++) acc += tmp[Math.min(h - 1, Math.max(0, i)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / span;
      acc -= tmp[Math.min(h - 1, Math.max(0, y - radius)) * w + x];
      acc += tmp[Math.min(h - 1, Math.max(0, y + radius + 1)) * w + x];
    }
  }
  return out;
}

function runCPU(canvas: HTMLCanvasElement, p: ToneParams, seed: number) {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return;
  const W = canvas.width;
  const H = canvas.height;
  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data;
  const n = W * H;

  const luma = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    luma[i] = (d[j] * 0.2126 + d[j + 1] * 0.7152 + d[j + 2] * 0.0722) / 255;
  }
  const base = p.clarity !== 0 ? boxBlur(luma, W, H, Math.max(2, Math.round(Math.max(W, H) / 110))) : null;
  const orig = p.sharpen !== 0 ? Uint8ClampedArray.from(d) : null;
  const sr = Math.max(1, Math.round(Math.max(W, H) / 1100));

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const j = i * 4;
      const a = d[j + 3] / 255;
      if (a === 0) continue;
      let r = d[j] / 255 / a;
      let g = d[j + 1] / 255 / a;
      let b = d[j + 2] / 255 / a;
      const r0 = r;
      const g0 = g;
      const b0 = b;
      const l = luma[i] / (a || 1);

      const lo = Math.min(1, Math.max(0, 1 - l));
      const hi = Math.min(1, Math.max(0, l));
      const mShadow = lo * lo;
      const mBlack = mShadow * mShadow;
      const mHigh = hi * hi;
      const mWhite = mHigh * mHigh;
      const add =
        p.shadows * 0.55 * mShadow +
        p.highlights * 0.55 * mHigh +
        p.blacks * 0.4 * mBlack +
        p.whites * 0.4 * mWhite;
      r += add;
      g += add;
      b += add;

      if (base) {
        const detail = (r * 0.2126 + g * 0.7152 + b * 0.0722) - base[i];
        const guard = Math.max(0, 1 - mWhite - mBlack);
        const k = detail * p.clarity * 2.2 * guard;
        r += k;
        g += k;
        b += k;
      }

      if (orig) {
        const xm = Math.max(0, x - sr);
        const xp = Math.min(W - 1, x + sr);
        const ym = Math.max(0, y - sr);
        const yp = Math.min(H - 1, y + sr);
        const t = (yy: number, xx: number, c: number) => orig[(yy * W + xx) * 4 + c] / 255;
        r += (r0 * 4 - (t(y, xm, 0) + t(y, xp, 0) + t(ym, x, 0) + t(yp, x, 0))) * p.sharpen * 0.3;
        g += (g0 * 4 - (t(y, xm, 1) + t(y, xp, 1) + t(ym, x, 1) + t(yp, x, 1))) * p.sharpen * 0.3;
        b += (b0 * 4 - (t(y, xm, 2) + t(y, xp, 2) + t(ym, x, 2) + t(yp, x, 2))) * p.sharpen * 0.3;
      }

      if (p.vibrance !== 0) {
        const mx = Math.max(r, g, b);
        const mn = Math.min(r, g, b);
        const sat = Math.min(1, Math.max(0, mx - mn));
        const amt = p.vibrance * (1 - sat) * 1.25;
        const gray = r * 0.2126 + g * 0.7152 + b * 0.0722;
        r = gray + (r - gray) * (1 + amt);
        g = gray + (g - gray) * (1 + amt);
        b = gray + (b - gray) * (1 + amt);
      }

      if (p.grain !== 0) {
        const s = Math.sin((x * 12.9898 + y * 78.233) + seed) * 43758.5453;
        const noise = (s - Math.floor(s)) - 0.5;
        const gray = r * 0.2126 + g * 0.7152 + b * 0.0722;
        const weight = 1 - Math.abs(gray * 2 - 1);
        const k = noise * p.grain * 0.22 * weight;
        r += k;
        g += k;
        b += k;
      }

      d[j] = Math.min(255, Math.max(0, r * a * 255));
      d[j + 1] = Math.min(255, Math.max(0, g * a * 255));
      d[j + 2] = Math.min(255, Math.max(0, b * a * 255));
    }
  }
  ctx.putImageData(img, 0, 0);
}

/** True when the GPU path is available. Shown in the editor's status panel. */
export function toneBackend(): "gpu" | "cpu" {
  return getPrograms() ? "gpu" : "cpu";
}

/** Applies the tone pass to `canvas` in place. */
export function applyTone(canvas: HTMLCanvasElement, a: Adjustments) {
  const p = toneParams(a);
  if (toneIsNeutral(p)) return;
  // A fixed seed keeps the grain pattern stable between renders, so dragging
  // another slider does not make the whole picture crawl.
  const seed = 11.37;
  if (runGL(canvas, p, seed)) return;
  runCPU(canvas, p, seed);
}
