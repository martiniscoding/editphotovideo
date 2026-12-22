/**
 * The chroma-key fragment shader.
 *
 * It runs on the *decoded source*, before the clip's geometry and grading, so
 * everything it sees is display-referred sRGB exactly as it came off the
 * decoder — which is also the space the user picked the key colour in. Its
 * output is another source-shaped texture, still sRGB-encoded and still
 * premultiplied, so `FRAG_LAYER` downstream cannot tell the difference between
 * a keyed plate and a raw one. See `keyer.ts` for why that is the right place
 * in the chain.
 *
 * ## Why YCbCr, and why the distance is normalised
 *
 * The 2004-looking keyer measures |rgb - key| and then has to be told, slider
 * by slider, to ignore the fact that a shadow falling across the screen is a
 * *darker* green rather than a different colour. Converting to YCbCr and
 * throwing Y away removes brightness from the question entirely: a lit patch
 * of screen and the shadow beside it sit on the same ray out of the chroma
 * origin, so one `similarity` setting covers both.
 *
 * The distance is then divided by the key colour's own chroma magnitude, so
 * the numbers mean something fixed: **1.0 is the distance from the key colour
 * to neutral grey**. `similarity` therefore reads as "how far towards grey
 * still counts as screen", and the same setting behaves the same way on a
 * punchy green screen and on a washed-out one. Anything genuinely neutral —
 * black hair, a white shirt — sits at 1.0 or beyond and survives untouched,
 * which is the property a luminance-aware metric keeps breaking.
 *
 * ## Two thresholds
 *
 * `similarity` is where the matte reaches fully transparent and
 * `similarity + smoothness` is where it reaches fully opaque; in between,
 * `smoothstep`. A single threshold gives a binary cutout with stair-stepped
 * edges and no hair. Everything soft in a real shot — flyaway hair, motion
 * blur, a glass edge — is a genuinely semi-transparent pixel, and it only
 * exists if the band between the two thresholds is wide enough to hold it.
 */

import { GLSL_COLOR_SPACE } from "./shaders";

export const FRAG_CHROMA_KEY = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 o;

uniform sampler2D u_src;
uniform vec2 u_texel;        // 1/width, 1/height of the source texture
uniform vec2 u_key;          // the key colour's (Cb, Cr)
uniform float u_invKeyLen;   // 1 / length(u_key), so distances are normalised
uniform int  u_axis;         // the key's dominant channel: 0 r, 1 g, 2 b
uniform float u_similarity;  // fully transparent at or below this distance
uniform float u_smoothness;  // width of the soft band above it
uniform float u_spill;       // 0..1
uniform float u_choke;       // pixels; positive erodes the matte, negative grows it
uniform float u_softness;    // pixels of edge blur
uniform float u_view;        // 0 = picture, 1 = the matte as greyscale

${GLSL_COLOR_SPACE}

/* Sources arrive premultiplied. Every judgement below is about the colour of
   the pixel, not about how much of it there is, so undo that first. */
vec3 straight(vec4 t) {
  return t.a > 0.0031 ? t.rgb / t.a : t.rgb;
}

/* The chroma half of BT.601 YCbCr. 601 rather than 709 on purpose: the
   coefficients only set which direction "green" points in a 2D plane, and
   601's are the ones every other keyer in the world is tuned against, so a
   similarity value a user has learned elsewhere lands in the same place. */
vec2 chromaOf(vec3 c) {
  return vec2(dot(c, vec3(-0.168736, -0.331264, 0.5)),
              dot(c, vec3( 0.5, -0.418688, -0.081312)));
}

float matteAt(vec2 uv) {
  vec3 c = straight(texture(u_src, uv));
  float d = distance(chromaOf(c), u_key) * u_invKeyLen;
  return smoothstep(u_similarity, u_similarity + max(u_smoothness, 1e-4), d);
}

void main() {
  vec4 src = texture(u_src, v_uv);
  vec3 c = straight(src);

  float raw = matteAt(v_uv);
  float a = raw;

  /* ---- choke and edge softness ---------------------------------------
     One ring of eight taps serves both, because both are neighbourhood
     operations on the same matte and sampling the ring twice would double
     the cost of the pass for no visible gain. Erosion is the minimum over
     the ring, dilation the maximum, and a blur is its weighted mean; each
     is then mixed in by how much of the shared radius it asked for, so a
     choke of 1px with no softness is a full erode at radius 1 and a choke
     of 1px alongside 4px of softness is a partial erode at radius 4.
     Softening carries the choke's offset with it (a - raw) so the two
     controls stay independent instead of softness undoing the choke. */
  float r = max(abs(u_choke), u_softness);
  if (r > 0.01) {
    vec2 e = u_texel * r;
    float d = 0.70710678 * r;
    vec2 g = u_texel * d;
    float t0 = matteAt(v_uv + vec2(e.x, 0.0));
    float t1 = matteAt(v_uv - vec2(e.x, 0.0));
    float t2 = matteAt(v_uv + vec2(0.0, e.y));
    float t3 = matteAt(v_uv - vec2(0.0, e.y));
    float t4 = matteAt(v_uv + vec2( g.x,  g.y));
    float t5 = matteAt(v_uv + vec2(-g.x,  g.y));
    float t6 = matteAt(v_uv + vec2( g.x, -g.y));
    float t7 = matteAt(v_uv + vec2(-g.x, -g.y));

    float lo = min(min(min(t0, t1), min(t2, t3)), min(min(t4, t5), min(t6, t7)));
    float hi = max(max(max(t0, t1), max(t2, t3)), max(max(t4, t5), max(t6, t7)));
    lo = min(lo, raw);
    hi = max(hi, raw);
    // Centre weighted 4, edges 2, corners 1 — a 3x3 tent, which is the
    // cheapest blur that does not look like a box.
    float avg = (raw * 4.0 + (t0 + t1 + t2 + t3) * 2.0 + (t4 + t5 + t6 + t7)) / 20.0;

    if (u_choke > 0.0)      a = mix(raw, lo, clamp(u_choke / r, 0.0, 1.0));
    else if (u_choke < 0.0) a = mix(raw, hi, clamp(-u_choke / r, 0.0, 1.0));
    if (u_softness > 0.0) {
      a = mix(a, clamp(avg + (a - raw), 0.0, 1.0), clamp(u_softness / r, 0.0, 1.0));
    }
  }
  a = clamp(a, 0.0, 1.0);

  /* ---- spill suppression ---------------------------------------------
     Green bouncing off the screen onto a shoulder is what gives away a bad
     key even when the matte itself is perfect, because the subject keeps a
     green rim that belongs to no light in the new background. The fix is
     narrow on purpose: where the key's own channel sits above the mean of
     the other two, pull it back down towards that mean. A pixel that is not
     spilled already has its key channel at or below the mean, so the test
     fails and nothing is touched — no mask, no edge detection, no halo.

     Removing a channel also removes the light it carried, so the result is
     scaled back to the luminance it started with. The gain is capped at 1.5
     because a saturated green highlight has almost no luminance left in the
     other two channels and an uncapped restore would turn it into a white
     blob — brighter than anything around it and far more obvious than the
     spill was. */
  if (u_spill > 0.0) {
    float dom = u_axis == 0 ? c.r : (u_axis == 1 ? c.g : c.b);
    float e1  = u_axis == 0 ? c.g : c.r;
    float e2  = u_axis == 2 ? c.g : c.b;
    float limit = (e1 + e2) * 0.5;
    if (dom > limit) {
      float before = dot(c, LUMA);
      float pulled = mix(dom, limit, u_spill);
      if (u_axis == 0)      c.r = pulled;
      else if (u_axis == 1) c.g = pulled;
      else                  c.b = pulled;
      float after = dot(c, LUMA);
      c *= clamp(after > 1e-4 ? before / after : 1.0, 1.0, 1.5);
    }
  }

  /* The matte view is what the thresholds are actually set with: a soft edge
     is invisible against a chequerboard and obvious as a grey ramp. White is
     the subject, black is the background, and anything grey is the band the
     two sliders control. */
  if (u_view > 0.5) {
    o = vec4(vec3(a), 1.0);
    return;
  }

  float oa = src.a * a;
  o = vec4(clamp(c, 0.0, 1.0) * oa, oa);
}`;
