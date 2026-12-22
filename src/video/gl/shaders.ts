/**
 * Every GLSL ES 3.0 source the video renderer uses.
 *
 * The one decision worth stating up front is **which way up a texture is**,
 * because getting it wrong is invisible on a test pattern and obvious on a
 * holiday video:
 *
 *  - *Source* textures (a `VideoFrame`, an `ImageBitmap`, a 2D canvas full of
 *    overlays) are uploaded with no `UNPACK_FLIP_Y`, so `v = 0` is the **top**
 *    of the picture. Flipping on upload costs a full copy on some drivers at
 *    4K, and we only need the flip in one place.
 *  - *Intermediate* textures — every framebuffer in the ping-pong chain — are
 *    ordinary GL render targets, so `v = 0` is the **bottom**. Full-screen
 *    passes therefore use the trivial quad and never think about it again.
 *
 * The single conversion lives in the geometry vertex shader, which works in
 * "frame space" (0..1, origin top-left, y down, the same space `types.ts`
 * normalises crops and overlays into) and emits
 * `gl_Position = vec4(p.x * 2 - 1, 1 - p.y * 2, 0, 1)`.
 *
 * The second decision: the chain works in **linear light**. A crossfade,
 * a resample kernel and a Gaussian are all weighted sums, and a weighted sum
 * of sRGB-encoded numbers is not the weighted sum of the light they stand for
 * — which is exactly why a canvas `globalAlpha` crossfade goes muddy through
 * the middle. Buffers hold linear values; `u_linear` tells a pass so. When the
 * device has no float render targets we fall back to 8-bit buffers and keep
 * them sRGB-encoded instead (`u_linear = 0`), because 8 bits of *linear* would
 * band horribly in the shadows; the passes that genuinely need linearity
 * decode and re-encode locally.
 */

/* ---------------------------------------------------------------------------
   Shared GLSL fragments
--------------------------------------------------------------------------- */

/** sRGB <-> linear, the real piecewise transfer function, not a 2.2 power. */
export const GLSL_COLOR_SPACE = `
vec3 srgbToLinear(vec3 c) {
  c = max(c, 0.0);
  vec3 lo = c / 12.92;
  vec3 hi = pow((c + 0.055) / 1.055, vec3(2.4));
  return mix(lo, hi, step(vec3(0.04045), c));
}
vec3 linearToSrgb(vec3 c) {
  c = max(c, 0.0);
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}
/* Four conversions, named for their direction, because a single
   "toLinear/toDisplay" pair reads fine and is impossible to use correctly:
   the same call has to mean different things depending on whether its
   argument came out of a buffer or is about to go into one. The "lin"
   argument is u_linear: 1 when buffers hold linear light, 0 in the 8-bit
   fallback where they hold sRGB. */
vec3 bufToLinear(vec3 c, float lin)  { return lin > 0.5 ? c : srgbToLinear(c); }
vec3 linearToBuf(vec3 c, float lin)  { return lin > 0.5 ? c : linearToSrgb(c); }
vec3 bufToDisplay(vec3 c, float lin) { return lin > 0.5 ? linearToSrgb(c) : c; }
vec3 displayToBuf(vec3 c, float lin) { return lin > 0.5 ? srgbToLinear(c) : c; }
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
`;

/** Cheap, stable value noise. Same seed in, same grain out, every frame. */
export const GLSL_HASH = `
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
`;

/* ---------------------------------------------------------------------------
   Vertex shaders
--------------------------------------------------------------------------- */

/**
 * The trivial full-screen quad, for every pass that is a pure function of the
 * pixel underneath it. `a_pos` is the unit quad; `v_uv` is GL-convention
 * (v = 0 at the bottom) because the thing being sampled is a render target.
 */
export const VERT_QUAD = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos;
  gl_Position = vec4(a_pos * 2.0 - 1.0, 0.0, 1.0);
}`;

/**
 * The clip's geometry, all of it, in the vertex shader.
 *
 * Two mappings happen here and they run in opposite directions:
 *
 *   quad corner -> **where on the output frame** this corner lands
 *                  (fit, scale, pan, straighten)
 *   quad corner -> **which texel of the source** it samples
 *                  (crop, quarter turns, flips)
 *
 * Doing the source side backwards is the subtle part: the clip's transform
 * says "flip the source, then turn it, then straighten it", so to go from an
 * output corner back to a source texel we undo those in reverse — un-turn
 * first, then un-flip (a flip is its own inverse). Order matches the photo
 * engine's `geomMatrix`, so a still and a frame of video land identically.
 *
 * Rotation of the output quad is done in units of output *height* (x scaled
 * by the frame aspect) — rotating in normalised 0..1 space would shear the
 * picture on any frame that is not square.
 */
export const VERT_GEOM = `#version 300 es
in vec2 a_pos;              // unit quad, 0..1

uniform vec4 u_crop;        // x, y, w, h — normalised, origin top-left of source
uniform int  u_rot90;       // quarter turns clockwise, 0..3
uniform vec2 u_flip;        // 1.0 keeps, -1.0 mirrors (x = horizontal)
uniform float u_angle;      // straighten, radians, positive = clockwise on screen
uniform float u_scale;      // 1.0 = fit
uniform vec2 u_offset;      // pan, fraction of the output frame
uniform vec2 u_half;        // half-extents of the fitted quad, fraction of the frame
uniform float u_aspect;     // output width / output height

out vec2 v_uv;
out vec2 v_local;           // -1..1 across the quad
out vec2 v_vig;             // the same, shaped so a vignette is a circle

void main() {
  /* ---- source side: output corner -> source UV ---------------------- */
  vec2 s = a_pos;

  // Un-turn. Clockwise k turns of the source means the output corner came
  // from a corner k turns anticlockwise in source space.
  if (u_rot90 == 1)      s = vec2(a_pos.y, 1.0 - a_pos.x);
  else if (u_rot90 == 2) s = 1.0 - a_pos;
  else if (u_rot90 == 3) s = vec2(1.0 - a_pos.y, a_pos.x);

  // Un-flip, in the source's own axes, so a horizontal flip reads as vertical
  // once the clip has also been turned a quarter — which is what the photo
  // engine does and therefore what the user has already learned.
  s = mix(1.0 - s, s, step(0.0, u_flip));

  // Into the crop window. Source textures are v = 0 at the top, and s is
  // already y-down (see the file header), so this is a straight affine map.
  v_uv = u_crop.xy + s * u_crop.zw;

  /* ---- output side: quad corner -> frame space ----------------------- */
  v_local = a_pos * 2.0 - 1.0;

  // Straightening a rectangle inside its own frame bares the corners, so
  // scale up by just enough to cover — the same cover factor the photo
  // engine uses, computed from the rotated bounding box.
  float ca = abs(cos(u_angle));
  float sa = abs(sin(u_angle));
  vec2 ext = u_half * vec2(u_aspect, 1.0);       // half-extents in height units
  float cover = u_angle == 0.0
    ? 1.0
    : max((ext.x * ca + ext.y * sa) / max(ext.x, 1e-6),
          (ext.x * sa + ext.y * ca) / max(ext.y, 1e-6));

  // Vignette coordinates: stretch x by the picture's own aspect and
  // normalise so the corners sit at radius 1. Without the stretch the
  // "circle" is an ellipse; without the normalise its radius depends on how
  // wide the frame is and the same setting looks different on 16:9 and 1:1.
  float ar = ext.x / max(ext.y, 1e-6);
  v_vig = v_local * vec2(ar, 1.0) / sqrt(ar * ar + 1.0);

  vec2 p = v_local * ext * u_scale * cover;      // height units, centred
  float c = cos(u_angle), si = sin(u_angle);
  p = vec2(p.x * c - p.y * si, p.x * si + p.y * c);  // y is down: this is clockwise
  p.x /= u_aspect;                                // back to frame fractions
  p += vec2(0.5) + u_offset;

  gl_Position = vec4(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0.0, 1.0);
}`;

/* ---------------------------------------------------------------------------
   The grading pass
--------------------------------------------------------------------------- */

/**
 * Everything that is a pure function of one pixel: the whole `ColorAdjust`
 * set bar the three passes that need neighbours (sharpen, denoise, blur).
 *
 * All the tonal work happens in linear light, which is why exposure is a
 * multiply by a power of two and contrast pivots on 0.18 — mid grey as a
 * light meter means it, not as the 8-bit midpoint. The looks that are
 * *display-referred* by definition — fade, sepia, a `.cube` LUT, grain —
 * run on the encoded value, because that is the space their authors tuned
 * them in. A LUT applied to linear light would be a different LUT.
 */
export const FRAG_LAYER = `#version 300 es
precision highp float;
precision highp sampler3D;

in vec2 v_uv;
in vec2 v_local;
in vec2 v_vig;
out vec4 o;

uniform sampler2D u_src;
uniform sampler3D u_lut;
uniform float u_hasLut;
uniform float u_lutStrength;

uniform float u_exposure;    // -1..1  (stops = 2x this)
uniform float u_contrast;    // -1..1
uniform float u_highlights;
uniform float u_shadows;
uniform float u_whites;
uniform float u_blacks;
uniform float u_saturation;
uniform float u_vibrance;
uniform float u_warmth;
uniform float u_tint;
uniform float u_hue;         // radians
uniform float u_vignette;
uniform float u_grain;
uniform float u_fade;
uniform float u_grayscale;   // 0..1
uniform float u_sepia;       // 0..1

uniform float u_seed;        // stable per frame, so grain does not crawl
uniform float u_linear;      // 1 = write linear light, 0 = write sRGB

${GLSL_COLOR_SPACE}
${GLSL_HASH}

/* SVG's luminance-preserving rotation about the grey axis, written as three
   dot products so there is no column-major mat3 to get backwards. */
vec3 hueRotate(vec3 c, float a) {
  float s = sin(a), k = cos(a);
  vec3 r0 = vec3(0.213 + k * 0.787 - s * 0.213, 0.715 - k * 0.715 - s * 0.715, 0.072 - k * 0.072 + s * 0.928);
  vec3 r1 = vec3(0.213 - k * 0.213 + s * 0.143, 0.715 + k * 0.285 + s * 0.140, 0.072 - k * 0.072 - s * 0.283);
  vec3 r2 = vec3(0.213 - k * 0.213 - s * 0.787, 0.715 - k * 0.715 + s * 0.715, 0.072 + k * 0.928 + s * 0.072);
  return vec3(dot(c, r0), dot(c, r1), dot(c, r2));
}

void main() {
  vec4 src = texture(u_src, v_uv);
  // Sources arrive premultiplied; grade straight alpha or a soft edge picks
  // up a dark fringe the moment exposure moves.
  vec3 c = src.a > 0.0031 ? src.rgb / src.a : src.rgb;
  c = srgbToLinear(c);

  if (u_exposure != 0.0) c *= exp2(u_exposure * 2.0);

  if (u_contrast != 0.0) {
    float k = exp2(u_contrast);              // +1 -> 2x, -1 -> 0.5x
    c = max((c - 0.18) * k + 0.18, 0.0);
  }

  // Tone masks are built from the *displayed* brightness: a mask built on
  // linear luminance puts its midpoint at about 55% grey on screen and the
  // shadow slider then barely touches anything a person would call a shadow.
  float l = linearToSrgb(vec3(dot(c, LUMA))).r;

  if (u_highlights != 0.0) c *= exp2(u_highlights * 1.1 * smoothstep(0.42, 1.0, l));
  if (u_shadows != 0.0)    c *= exp2(u_shadows * 1.3 * (1.0 - smoothstep(0.0, 0.58, l)));
  if (u_whites != 0.0)     c *= exp2(u_whites * 0.8 * smoothstep(0.65, 1.0, l));
  if (u_blacks != 0.0)     c += u_blacks * 0.05 * (1.0 - smoothstep(0.0, 0.35, l));
  c = max(c, 0.0);

  /* White balance as a von-Kries-style gain: scale the channels, then divide
     the whole thing back to the luminance it had. A crude "add orange" shifts
     brightness as well as colour and clips the red channel first. */
  if (u_warmth != 0.0 || u_tint != 0.0) {
    vec3 gain = vec3(1.0 + 0.26 * u_warmth + 0.10 * u_tint,
                     1.0 + 0.02 * u_warmth - 0.16 * u_tint,
                     1.0 - 0.24 * u_warmth + 0.10 * u_tint);
    gain /= max(dot(gain, LUMA), 1e-4);
    c *= gain;
  }

  if (u_hue != 0.0) c = max(hueRotate(c, u_hue), 0.0);

  float lum = dot(c, LUMA);

  if (u_saturation != 0.0) c = mix(vec3(lum), c, 1.0 + u_saturation);

  /* Vibrance: how much lift a pixel gets falls away as it is already
     saturated, so skin and sky move and a red jacket does not go neon. */
  if (u_vibrance != 0.0) {
    float mx = max(c.r, max(c.g, c.b));
    float mn = min(c.r, min(c.g, c.b));
    float sat = mx > 1e-4 ? (mx - mn) / mx : 0.0;
    c = mix(vec3(lum), c, 1.0 + u_vibrance * (1.0 - sat) * 1.2);
  }

  if (u_grayscale != 0.0) c = mix(c, vec3(lum), u_grayscale);
  c = max(c, 0.0);

  /* ---- display-referred looks --------------------------------------- */
  vec3 d = linearToSrgb(c);

  // Fade: a matte print has a lifted black and a shoulder, not less contrast.
  if (u_fade != 0.0) d = d * (1.0 - 0.22 * u_fade) + 0.085 * u_fade;

  if (u_sepia != 0.0) {
    vec3 sep = vec3(dot(d, vec3(0.393, 0.769, 0.189)),
                    dot(d, vec3(0.349, 0.686, 0.168)),
                    dot(d, vec3(0.272, 0.534, 0.131)));
    d = mix(d, clamp(sep, 0.0, 1.0), u_sepia);
  }

  /* A 3D LUT, sampled with hardware trilinear filtering. The half-texel
     inset matters: without it the end points of the cube are averaged with
     the clamped edge and pure white comes back slightly grey. */
  if (u_hasLut > 0.5 && u_lutStrength > 0.0) {
    float n = float(textureSize(u_lut, 0).x);
    vec3 q = clamp(d, 0.0, 1.0) * ((n - 1.0) / n) + (0.5 / n);
    d = mix(d, texture(u_lut, q).rgb, u_lutStrength);
  }

  // Grain, strongest in the midtones as it is on film, and anchored to the
  // frame seed so it changes once a frame instead of once a repaint.
  if (u_grain != 0.0) {
    float n = hash12(gl_FragCoord.xy + vec2(u_seed * 71.0, u_seed * 113.0)) - 0.5;
    float w = 1.0 - abs(dot(d, LUMA) * 2.0 - 1.0);
    d += n * u_grain * 0.20 * w;
  }

  c = srgbToLinear(max(d, 0.0));

  // Vignette, in linear light because what it models is a lens losing light.
  if (u_vignette != 0.0) {
    float r = length(v_vig);
    float v = 1.0 - u_vignette * 0.9 * smoothstep(0.35, 1.0, r);
    c *= max(v, 0.0);
  }

  o = vec4(linearToBuf(c, u_linear) * src.a, src.a);
}`;

/* ---------------------------------------------------------------------------
   Composite, blit and output
--------------------------------------------------------------------------- */

/**
 * Blend one layer over what is already in the buffer.
 *
 * "normal" is a straight over-operator and is done in **linear** light, which
 * is what makes a soft edge or a fade read correctly. The others are Photoshop
 * blend modes, which every artist on earth has learned the look of in
 * *display* space, so they are evaluated on the encoded values — matching
 * their tuned behaviour matters more than matching physics here.
 */
export const FRAG_COMPOSITE = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_dst;    // what is already composited (below)
uniform sampler2D u_src;    // the layer (above), premultiplied
uniform float u_opacity;
uniform int u_blend;        // 0 normal 1 multiply 2 screen 3 overlay 4 add 5 difference
uniform float u_linear;
${GLSL_COLOR_SPACE}

vec3 blend(vec3 b, vec3 s, int mode) {
  if (mode == 1) return b * s;
  if (mode == 2) return b + s - b * s;
  if (mode == 3) return mix(2.0 * b * s, 1.0 - 2.0 * (1.0 - b) * (1.0 - s), step(0.5, b));
  if (mode == 4) return b + s;
  if (mode == 5) return abs(b - s);
  return s;
}

void main() {
  vec4 d = texture(u_dst, v_uv);
  vec4 s = texture(u_src, v_uv);
  float a = s.a * u_opacity;
  vec3 sc = s.a > 0.0031 ? s.rgb / s.a : s.rgb;   // straight alpha
  vec3 dc = d.a > 0.0031 ? d.rgb / d.a : d.rgb;

  vec3 mixed = sc;
  if (u_blend != 0) {
    vec3 bD = bufToDisplay(dc, u_linear);
    vec3 sD = bufToDisplay(sc, u_linear);
    mixed = displayToBuf(clamp(blend(bD, sD, u_blend), 0.0, 1.0), u_linear);
    // A blend mode only reaches as far as the backdrop does.
    mixed = mix(sc, mixed, d.a);
  }

  float oa = a + d.a * (1.0 - a);
  vec3 oc = mixed * a + dc * d.a * (1.0 - a);     // already premultiplied by oa's parts
  o = vec4(oc, oa);
}`;

/** An exact copy. Used for the neutral fast path, so a pass-through is lossless. */
export const FRAG_BLIT = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_src;
void main() { o = texture(u_src, v_uv); }`;

/**
 * The last pass before the 8-bit write: the enhance polish that is per-pixel,
 * the encode back to sRGB, and the dither.
 *
 * Ordered 8x8 Bayer at exactly 1/255 peak-to-peak. Rounding a smooth gradient
 * straight to 8 bits puts a visible contour every few rows in a sky or the
 * tail of a fade; a sub-LSB ordered offset turns that contour into a texture
 * the eye integrates away, and it costs nothing. Bayer rather than blue noise
 * because it survives a video encoder's quantiser better than a random field,
 * which just reads as noise to spend bits on.
 */
export const FRAG_OUTPUT = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_src;
uniform float u_linear;
uniform float u_saturation;  // enhance.saturation, -1..1
uniform float u_grain;       // enhance.grain, 0..1
uniform float u_dither;      // 0 or 1
uniform float u_seed;
uniform vec3 u_background;   // linear, painted under any remaining alpha
${GLSL_COLOR_SPACE}
${GLSL_HASH}

/* Standard 8x8 Bayer by bit interleaving: level i contributes
   (x^y) to the high bit and y to the low bit of each 2-bit digit. */
float bayer8(ivec2 p) {
  int x = p.x & 7, y = p.y & 7;
  int r = 0;
  for (int i = 2; i >= 0; i--) {
    r = r * 4 + ((((x ^ y) >> i) & 1) * 2 + ((y >> i) & 1));
  }
  return (float(r) + 0.5) / 64.0 - 0.5;
}

void main() {
  vec4 s = texture(u_src, v_uv);
  vec3 c = s.a > 0.0031 ? s.rgb / s.a : s.rgb;
  c = bufToLinear(c, u_linear);
  c = mix(u_background, c, clamp(s.a, 0.0, 1.0));

  if (u_saturation != 0.0) {
    float l = dot(c, LUMA);
    c = max(mix(vec3(l), c, 1.0 + u_saturation), 0.0);
  }

  vec3 d = linearToSrgb(c);

  if (u_grain != 0.0) {
    float n = hash12(gl_FragCoord.xy + vec2(u_seed * 71.0, u_seed * 113.0)) - 0.5;
    float w = 1.0 - abs(dot(d, LUMA) * 2.0 - 1.0);
    d += n * u_grain * 0.14 * w;
  }

  if (u_dither > 0.5) d += bayer8(ivec2(gl_FragCoord.xy)) / 255.0;

  o = vec4(clamp(d, 0.0, 1.0), 1.0);
}`;
