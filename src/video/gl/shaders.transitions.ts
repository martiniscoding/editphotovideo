/**
 * Every `TransitionKind` in `types.ts`, as one program with a `kind` uniform.
 *
 * One program rather than thirteen because the GPU cost is identical (the
 * branch is uniform, so every invocation in the draw takes the same path and
 * the hardware never diverges) while thirteen programs is thirteen shader
 * compiles the first time a user drags a transition onto a cut — which on a
 * cold driver is a visible stall.
 *
 * `progress` runs 0 -> 1 from the outgoing clip to the incoming one.
 * `u_from` is what is already in the buffer underneath; `u_to` is the layer
 * arriving. Soft edges are measured in fractions of the frame, so a wipe
 * looks the same at 480p preview and 4K export.
 */

import { GLSL_COLOR_SPACE } from "./shaders";

/** Index of each kind in the `u_kind` uniform. Mirrors `TransitionKind`. */
export const TRANSITION_INDEX: Record<string, number> = {
  none: 0,
  crossfade: 1,
  dipToBlack: 2,
  dipToWhite: 3,
  wipeLeft: 4,
  wipeRight: 5,
  wipeUp: 6,
  wipeDown: 7,
  slideLeft: 8,
  slideRight: 9,
  circle: 10,
  blur: 11,
  whipPan: 12,
};

export const FRAG_TRANSITION = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;

uniform sampler2D u_from;
uniform sampler2D u_to;
uniform int u_kind;
uniform float u_progress;   // 0..1
uniform float u_softness;   // wipe edge width, fraction of the frame
uniform float u_aspect;
uniform float u_linear;
${GLSL_COLOR_SPACE}

vec4 fromAt(vec2 uv) { return texture(u_from, clamp(uv, 0.0, 1.0)); }
vec4 toAt(vec2 uv)   { return texture(u_to,   clamp(uv, 0.0, 1.0)); }

/* A straight lerp, but in light rather than in code values. This is the whole
   reason the pipeline is linear: mixing 50% of sRGB 0 with 50% of sRGB 255
   gives 128, which is about 22% of the light — a crossfade done that way
   dips dark through the middle and everyone can see it. */
vec4 mixLight(vec4 a, vec4 b, float t) {
  vec3 al = bufToLinear(a.rgb, u_linear);
  vec3 bl = bufToLinear(b.rgb, u_linear);
  return vec4(linearToBuf(mix(al, bl, t), u_linear), mix(a.a, b.a, t));
}

vec4 flat4(vec3 colour, float t, vec4 a, vec4 b) {
  // Dip: out to the colour over the first half, in from it over the second.
  vec3 c = displayToBuf(colour, u_linear);
  return t < 0.5
    ? mixLight(a, vec4(c, 1.0), t * 2.0)
    : mixLight(vec4(c, 1.0), b, (t - 0.5) * 2.0);
}

/* A wipe edge: 1 where the line has already passed, 0 ahead of it, with a
   band u_softness wide between. "pos" is the coordinate the line sweeps
   along, 0 at the side the wipe starts from. The line's travel is padded by
   the softness at both ends, so t = 0 really is none of the incoming clip
   and t = 1 really is all of it rather than all-but-one-soft-edge.

   Note the reversed smoothstep arguments: revealed means pos is *behind*
   the line, so the step has to run from high to low. */
float wipe(float pos, float t) {
  float s = max(u_softness, 0.0005);
  float line = mix(-s, 1.0 + s, t);
  return smoothstep(line + s, line - s, pos);
}

/* A small box blur whose radius follows the transition, for the dissolve and
   the whip. Nine taps is enough once the two images are already crossfading;
   this is motion, not a still anyone will pixel-peep. */
vec4 softBlur(sampler2D tex, vec2 uv, vec2 dir, float radius) {
  if (radius <= 0.0001) return texture(tex, clamp(uv, 0.0, 1.0));
  vec4 sum = vec4(0.0);
  for (int i = -4; i <= 4; i++) {
    sum += texture(tex, clamp(uv + dir * (float(i) / 4.0) * radius, 0.0, 1.0));
  }
  return sum / 9.0;
}

void main() {
  float t = clamp(u_progress, 0.0, 1.0);
  vec4 a = texture(u_from, v_uv);
  vec4 b = texture(u_to, v_uv);
  vec4 r;

  switch (u_kind) {
    case 0:                                   // none — a hard cut
      r = t < 0.5 ? a : b;
      break;

    case 1:                                   // crossfade
      r = mixLight(a, b, t);
      break;

    case 2:                                   // dip to black
      r = flat4(vec3(0.0), t, a, b);
      break;

    case 3:                                   // dip to white
      r = flat4(vec3(1.0), t, a, b);
      break;

    case 4:                                   // wipe left: edge travels right->left
      r = mixLight(a, b, wipe(1.0 - v_uv.x, t));
      break;

    case 5:                                   // wipe right
      r = mixLight(a, b, wipe(v_uv.x, t));
      break;

    case 6: {                                 // wipe up (v is y-up in a target)
      r = mixLight(a, b, wipe(v_uv.y, t));
      break;
    }

    case 7:
      r = mixLight(a, b, wipe(1.0 - v_uv.y, t));
      break;

    case 8: {                                 // slide left: new pushes old out
      vec4 oa = fromAt(v_uv + vec2(t, 0.0));
      vec4 ob = toAt(v_uv + vec2(t - 1.0, 0.0));
      r = v_uv.x > 1.0 - t ? ob : oa;
      break;
    }

    case 9: {                                 // slide right
      vec4 oa = fromAt(v_uv - vec2(t, 0.0));
      vec4 ob = toAt(v_uv + vec2(1.0 - t, 0.0));
      r = v_uv.x < t ? ob : oa;
      break;
    }

    case 10: {                                // circle reveal from the centre
      vec2 d = (v_uv - 0.5) * vec2(u_aspect, 1.0);
      float maxR = 0.5 * length(vec2(u_aspect, 1.0));
      float s = max(u_softness, 0.0005) * maxR;
      float edge = mix(-s, maxR + s, t);
      r = mixLight(a, b, smoothstep(edge + s, edge - s, length(d)));
      break;
    }

    case 11: {                                // blur dissolve
      // Both sides go soft towards the middle, which hides the moment the
      // two pictures are half and half — the ugliest frame of a crossfade.
      float bell = sin(t * 3.14159265) * 0.035;
      vec4 ba = softBlur(u_from, v_uv, vec2(1.0, 0.0), bell);
      ba = mixLight(ba, softBlur(u_from, v_uv, vec2(0.0, 1.0), bell), 0.5);
      vec4 bb = softBlur(u_to, v_uv, vec2(1.0, 0.0), bell);
      bb = mixLight(bb, softBlur(u_to, v_uv, vec2(0.0, 1.0), bell), 0.5);
      r = mixLight(ba, bb, t);
      break;
    }

    default: {                                // whip pan
      // A fast horizontal shove with motion blur along the same axis; the
      // blur peaks exactly where the shove is fastest, which is what sells it.
      float ease = t * t * (3.0 - 2.0 * t);
      float speed = sin(t * 3.14159265);
      float smear = speed * 0.10;
      vec4 wa = softBlur(u_from, v_uv + vec2(ease * 0.6, 0.0), vec2(1.0, 0.0), smear);
      vec4 wb = softBlur(u_to, v_uv - vec2((1.0 - ease) * 0.6, 0.0), vec2(1.0, 0.0), smear);
      r = mixLight(wa, wb, smoothstep(0.35, 0.65, t));
      break;
    }
  }

  o = r;
}`;
