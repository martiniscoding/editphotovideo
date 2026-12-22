/**
 * The passes that need to look at more than one texel: blur, unsharp mask,
 * denoise, deblock, and the two resampling kernels.
 *
 * They live in their own file only because `shaders.ts` would otherwise run
 * past the size anyone wants to scroll; `shaders.ts` re-exports all of them
 * and is still the single import point.
 *
 * Every one of them is separable where the maths allows (blur, Lanczos,
 * Catmull-Rom) and every one takes a strength uniform that the renderer
 * checks *before* binding the program. A pass with strength 0 is not a cheap
 * pass, it is a full-screen fill of the output resolution; at 4K60 three of
 * those is the whole frame budget. Skipping is the optimisation, not the
 * early-out inside the shader — though the early-outs are there too, for the
 * case where one slider is live and the rest are not.
 */

import { GLSL_COLOR_SPACE } from "./shaders";

/* ---------------------------------------------------------------------------
   Separable Gaussian
--------------------------------------------------------------------------- */

/**
 * One direction of a Gaussian. The tap count follows sigma rather than being
 * fixed, so a 1-pixel blur costs 1/20th of a 20-pixel one; the weights are
 * evaluated in the shader and normalised by their own sum, which keeps the
 * pass exactly energy-preserving even when the loop is truncated.
 */
export const FRAG_BLUR = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_src;
uniform vec2 u_step;      // one texel along the axis being blurred
uniform float u_sigma;    // in texels

const int MAX_TAPS = 48;

void main() {
  if (u_sigma <= 0.01) { o = texture(u_src, v_uv); return; }
  int taps = int(min(ceil(u_sigma * 3.0), float(MAX_TAPS)));
  float inv = -0.5 / (u_sigma * u_sigma);
  vec4 sum = texture(u_src, v_uv);
  float wsum = 1.0;
  for (int i = 1; i <= MAX_TAPS; i++) {
    if (i > taps) break;
    float w = exp(float(i * i) * inv);
    vec2 off = u_step * float(i);
    sum += (texture(u_src, v_uv + off) + texture(u_src, v_uv - off)) * w;
    wsum += 2.0 * w;
  }
  o = sum / wsum;
}`;

/* ---------------------------------------------------------------------------
   Unsharp mask
--------------------------------------------------------------------------- */

/**
 * `base + amount * (base - blurred)`, with two guards that separate a
 * sharpen worth using from the one every demo ships:
 *
 *  - a **threshold**: detail smaller than it is left alone, so film grain and
 *    sensor noise are not amplified into sparkle;
 *  - a **halo clamp**: the correction is limited to a multiple of the local
 *    detail, which stops a hard edge growing the bright rind that makes
 *    oversharpened video look cheap.
 *
 * It runs on luminance only. Sharpening the chroma as well buys no apparent
 * detail and produces coloured fringes on every edge.
 */
export const FRAG_UNSHARP = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_src;
uniform sampler2D u_blur;
uniform float u_amount;     // 0..~3
uniform float u_threshold;  // 0..0.1, in display-ish units
uniform float u_linear;
${GLSL_COLOR_SPACE}

void main() {
  vec4 s = texture(u_src, v_uv);
  if (u_amount <= 0.0) { o = s; return; }
  vec3 b = texture(u_blur, v_uv).rgb;

  float ls = dot(bufToDisplay(s.rgb, u_linear), LUMA);
  float lb = dot(bufToDisplay(b, u_linear), LUMA);
  float detail = ls - lb;

  // Soft knee at the threshold: a hard cut makes the noise floor visible as
  // a mottled edge where pixels cross in and out of being sharpened.
  float gate = smoothstep(u_threshold, u_threshold * 2.0 + 0.004, abs(detail));
  float add = detail * u_amount * gate;
  add = clamp(add, -0.35, 0.35);

  // Apply the luminance correction as a gain so colour does not drift.
  float k = (ls + add) / max(ls, 0.0025);
  o = vec4(max(s.rgb * k, 0.0), s.a);
}`;

/* ---------------------------------------------------------------------------
   Denoise
--------------------------------------------------------------------------- */

/**
 * A bilateral filter with a non-local-means flavour: the colour distance is
 * measured on a 3-tap mini-patch rather than the single centre texel, which
 * is what stops it smearing a texture it should have kept. 7x7, one pass.
 *
 * One pass rather than the usual separable approximation because a bilateral
 * is not separable — doing it in two directions leaves a cross-shaped smear
 * around every high-contrast point, which looks far worse than the noise.
 */
export const FRAG_DENOISE = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_src;
uniform vec2 u_texel;
uniform float u_strength;   // 0..1
uniform float u_sigmaColor; // colour distance that still counts as "the same thing"

void main() {
  vec4 centre = texture(u_src, v_uv);
  if (u_strength <= 0.0) { o = centre; return; }

  float radius = mix(1.0, 3.0, clamp(u_strength, 0.0, 1.0));
  float invS2 = -0.5 / (radius * radius);
  float invC2 = -1.0 / max(u_sigmaColor * u_sigmaColor, 1e-6);

  // The centre's own patch partners are the same for every tap, so they are
  // fetched once: inside the loop they would be 98 extra fetches a pixel.
  vec3 ca = texture(u_src, v_uv + vec2(u_texel.x, 0.0)).rgb;
  vec3 cb = texture(u_src, v_uv + vec2(0.0, u_texel.y)).rgb;
  float cut = radius * radius * 4.0;

  vec3 sum = centre.rgb;
  float wsum = 1.0;
  for (int y = -3; y <= 3; y++) {
    for (int x = -3; x <= 3; x++) {
      if (x == 0 && y == 0) continue;
      float d2 = float(x * x + y * y);
      if (d2 > cut) continue;
      vec2 off = u_texel * vec2(float(x), float(y));
      vec3 s = texture(u_src, v_uv + off).rgb;
      // Patch-wise difference: the neighbour and its two axis partners. A
      // single-texel comparison cannot tell noise from texture; a patch can.
      vec3 sa = texture(u_src, v_uv + off + vec2(u_texel.x, 0.0)).rgb;
      vec3 sb = texture(u_src, v_uv + off + vec2(0.0, u_texel.y)).rgb;
      vec3 diff = (s - centre.rgb) * 0.5 + (sa - ca) * 0.25 + (sb - cb) * 0.25;
      float w = exp(d2 * invS2 + dot(diff, diff) * invC2);
      sum += s * w;
      wsum += w;
    }
  }
  vec3 filtered = sum / wsum;
  // Never fully commit: keeping a little of the original back is what makes
  // heavy denoise read as "clean" instead of "plastic".
  o = vec4(mix(centre.rgb, filtered, clamp(u_strength, 0.0, 0.92)), centre.a);
}`;

/* ---------------------------------------------------------------------------
   Deblock
--------------------------------------------------------------------------- */

/**
 * Smooth the seams a low-bitrate encoder leaves on its transform grid.
 *
 * The trick is that we know *where* the artefacts are — on multiples of 8 or
 * 16 pixels — so unlike a general denoise we can spend all the filtering
 * exactly there and leave the rest of the picture untouched. The filter only
 * fires when the step across the boundary is small relative to the detail
 * either side of it: a real edge that happens to fall on a block boundary has
 * a big step and strong gradients beside it, and is left alone.
 *
 * Deliberately runs *before* any resample, because after one the block grid
 * is no longer on integer pixels and this becomes a blur.
 */
export const FRAG_DEBLOCK = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_src;
uniform vec2 u_texel;
uniform float u_strength;   // 0..1
uniform float u_block;      // 8.0 or 16.0

vec3 tap(float dx, float dy) { return texture(u_src, v_uv + vec2(dx, dy) * u_texel).rgb; }

/* How much of the step across a boundary to remove.
   p1 p0 | q0 q1 — fires only when the step is small compared with the
   threshold AND the texture either side is quiet. A real edge that happens
   to land on the grid has a large step, strong gradients beside it, or both,
   and comes through untouched. */
float gate(vec3 p1, vec3 p0, vec3 q0, vec3 q1, float thresh) {
  float stepMag = dot(abs(q0 - p0), vec3(1.0 / 3.0));
  float busy = dot(abs(p1 - p0) + abs(q1 - q0), vec3(1.0 / 6.0));
  return (1.0 - smoothstep(thresh * 0.5, thresh, stepMag)) *
         (1.0 - smoothstep(thresh * 0.6, thresh * 1.6, busy));
}

void main() {
  vec4 c = texture(u_src, v_uv);
  if (u_strength <= 0.0) { o = c; return; }

  vec2 px = v_uv * vec2(textureSize(u_src, 0));
  float thresh = mix(0.015, 0.075, clamp(u_strength, 0.0, 1.0));
  float amount = u_strength * 0.5;
  vec3 acc = c.rgb;

  // Vertical boundary on the left of this pixel: it is q0, pull it down.
  float fx = mod(px.x, u_block);
  if (fx < 1.0) {
    float g = gate(tap(-2.0, 0.0), tap(-1.0, 0.0), c.rgb, tap(1.0, 0.0), thresh);
    acc -= (c.rgb - tap(-1.0, 0.0)) * g * amount;
  } else if (fx >= u_block - 1.0) {
    // ...or on the right: it is p0, pull it up towards its partner.
    float g = gate(tap(-1.0, 0.0), c.rgb, tap(1.0, 0.0), tap(2.0, 0.0), thresh);
    acc += (tap(1.0, 0.0) - c.rgb) * g * amount;
  }

  float fy = mod(px.y, u_block);
  if (fy < 1.0) {
    float g = gate(tap(0.0, -2.0), tap(0.0, -1.0), c.rgb, tap(0.0, 1.0), thresh);
    acc -= (c.rgb - tap(0.0, -1.0)) * g * amount;
  } else if (fy >= u_block - 1.0) {
    float g = gate(tap(0.0, -1.0), c.rgb, tap(0.0, 1.0), tap(0.0, 2.0), thresh);
    acc += (tap(0.0, 1.0) - c.rgb) * g * amount;
  }

  o = vec4(max(acc, 0.0), c.a);
}`;

/* ---------------------------------------------------------------------------
   Resampling
--------------------------------------------------------------------------- */

/**
 * Lanczos-3, one axis at a time.
 *
 * The kernel is widened by the scale factor when downscaling (`u_ratio > 1`):
 * a fixed 3-texel support samples a 4K frame on its way to 720p at roughly
 * one texel in nine and aliases every fence and roof tile in the shot. Widen
 * the support and it becomes a proper low-pass first.
 *
 * Weights are summed and divided at the end rather than precomputed, because
 * the phase of every output pixel is different at a non-integer ratio and a
 * precomputed table would need one entry per phase.
 */
export const FRAG_LANCZOS = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_src;
uniform vec2 u_axis;     // (1,0) or (0,1)
uniform float u_ratio;   // source texels per destination pixel along the axis

const float PI = 3.14159265359;
const int MAX_TAPS = 24;

float lanczos3(float x) {
  x = abs(x);
  if (x < 1e-5) return 1.0;
  if (x >= 3.0) return 0.0;
  float p = PI * x;
  return 3.0 * sin(p) * sin(p / 3.0) / (p * p);
}

void main() {
  vec2 size = vec2(textureSize(u_src, 0));
  vec2 texel = 1.0 / size;
  float scale = max(u_ratio, 1.0);          // only widen; never narrow
  float support = 3.0 * scale;
  float centre = dot(v_uv * size, u_axis) - 0.5;
  // First source texel whose centre is inside the support window, and
  // enough taps to walk to the far edge of it.
  float first = ceil(centre - support);
  int taps = int(min(floor(support * 2.0) + 2.0, float(MAX_TAPS)));

  vec4 sum = vec4(0.0);
  float wsum = 0.0;
  for (int i = 0; i < MAX_TAPS; i++) {
    if (i >= taps) break;
    float sx = first + float(i);
    float w = lanczos3((sx - centre) / scale);
    if (w == 0.0) continue;
    vec2 uv = v_uv + u_axis * ((sx + 0.5) * dot(texel, u_axis) - dot(v_uv, u_axis));
    sum += texture(u_src, uv) * w;
    wsum += w;
  }
  o = wsum > 0.0 ? sum / wsum : texture(u_src, v_uv);
}`;

/**
 * Catmull-Rom bicubic, one axis at a time — four taps, no loop, no widening.
 * It is the cheap option: slightly softer than Lanczos on an upscale and
 * without its ringing, which some footage actually prefers.
 */
export const FRAG_BICUBIC = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_src;
uniform vec2 u_axis;

/* Catmull-Rom: the B=0, C=0.5 member of the Mitchell-Netravali family. */
vec4 weights(float t) {
  float t2 = t * t, t3 = t2 * t;
  return vec4(
    -0.5 * t3 + t2 - 0.5 * t,
     1.5 * t3 - 2.5 * t2 + 1.0,
    -1.5 * t3 + 2.0 * t2 + 0.5 * t,
     0.5 * t3 - 0.5 * t2
  );
}

void main() {
  vec2 size = vec2(textureSize(u_src, 0));
  vec2 texel = 1.0 / size;
  float centre = dot(v_uv * size, u_axis) - 0.5;
  float base = floor(centre);
  vec4 w = weights(centre - base);
  float axisTexel = dot(texel, u_axis);
  float here = dot(v_uv, u_axis);

  // Unrolled: dynamic indexing into a vector is legal in ES 3.00 but some
  // mobile drivers spill it to scratch memory, and this is four taps.
  vec2 d0 = u_axis * ((base - 0.5) * axisTexel - here);
  vec2 d1 = u_axis * ((base + 0.5) * axisTexel - here);
  vec2 d2 = u_axis * ((base + 1.5) * axisTexel - here);
  vec2 d3 = u_axis * ((base + 2.5) * axisTexel - here);
  vec4 sum =
    texture(u_src, v_uv + d0) * w.x +
    texture(u_src, v_uv + d1) * w.y +
    texture(u_src, v_uv + d2) * w.z +
    texture(u_src, v_uv + d3) * w.w;
  o = sum;
}`;

/**
 * An exact 2x box reduction. Four texels in, one out, no weighting error.
 *
 * Used as a pre-pass on a big downscale: halving twice and then running
 * Lanczos over the last 1.x factor is both faster and cleaner than asking a
 * 27-tap kernel to cover the whole ratio in one go.
 */
export const FRAG_BOX_HALF = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_src;
void main() {
  vec2 texel = 1.0 / vec2(textureSize(u_src, 0));
  vec2 c = v_uv - texel * 0.5;
  o = 0.25 * (texture(u_src, c) +
              texture(u_src, c + vec2(texel.x, 0.0)) +
              texture(u_src, c + vec2(0.0, texel.y)) +
              texture(u_src, c + texel));
}`;
