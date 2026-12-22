/**
 * Chroma key: the settings, the eyedropper, and the GPU pass that applies it.
 *
 * ## Where this sits in the chain, and why
 *
 * The keyer runs on the **decoded source texture, before the layer program**
 * — before crop, before transform, before grading — and hands the layer
 * program a replacement source texture of exactly the same shape. Three
 * reasons, in order of how much they would hurt to get wrong:
 *
 *  1. **The key must not move when the colourist does.** If the matte were
 *     pulled after grading, every nudge of saturation, warmth or a LUT would
 *     shift the chroma of the screen and re-cut the edges. Lifting the
 *     shadows would reopen holes that were closed ten minutes earlier. A
 *     keyer that is a function of the grade is unusable; this one is a
 *     function of the plate alone.
 *  2. **The eyedropper samples the plate.** The colour the user clicked on is
 *     a source pixel, so the shader has to be comparing against source pixels
 *     for the number they picked to mean anything.
 *  3. **Choke and softness are in pixels of the source.** After the layer
 *     program the frame has been scaled to the output size and possibly
 *     rotated, so "half a pixel" would mean a different distance at every
 *     preview size — and the preview would stop matching the export.
 *
 * Downstream of the keyer the alpha is just alpha: `FRAG_LAYER` grades it,
 * `FRAG_COMPOSITE` blends it over the track below, and the background colour
 * shows through anything the matte opened up. Nothing else in the pipeline
 * needs to know a key happened, which is the whole point.
 *
 * ## One pass, one program, no edits to `passes.ts`
 *
 * The program is cached per GL context in a module-level `WeakMap` rather
 * than added to the `Passes` registry, so this file can be dropped in without
 * touching the pass runner. It allocates from the shared target pool and
 * hands the target back to the caller, matching the convention in
 * `passes.ts`: the caller owns what it is given and decides when it is freed.
 */

import { Pass, type Target } from "./glcore";
import type { Passes } from "./passes";
import { VERT_QUAD } from "./shaders";
import { FRAG_CHROMA_KEY } from "./shaders.keyer";

/* ---------------------------------------------------------------------------
   The model
--------------------------------------------------------------------------- */

/**
 * Lives on the clip as `clip.key`.
 *
 * Every numeric field is 0..100 — or -100..100 for `choke`, which is bipolar
 * — matching `ColorAdjust`, so a panel slider's default is always the end or
 * the centre of its track and a reset is `{ ...NEUTRAL_KEY }`. The mapping
 * from these to the shader's real units is in `applyChromaKey`, in one place,
 * so the preview and the export cannot drift apart.
 */
export type ChromaKey = {
  enabled: boolean;
  /** The screen colour, as `#rrggbb` in display sRGB. */
  color: string;
  /** 0..100. How far towards neutral still counts as screen. 100 = all the way. */
  similarity: number;
  /** 0..100. Width of the soft band above `similarity`, where hair lives. */
  smoothness: number;
  /** 0..100. How hard the key's hue is pulled out of the subject's edges. */
  spill: number;
  /** -100..100. Positive erodes the matte, negative grows it. ±100 = ±3px. */
  choke: number;
  /** 0..100. Blur on the matte alone, up to 4px. */
  softness: number;
  /** "matte" renders the alpha channel as greyscale, for setting thresholds. */
  view: "normal" | "matte";
};

/**
 * The default key is a pure-hue green at about 69% brightness. It is not any
 * one screen's colour, and that is the point: because the distance metric is
 * normalised, every neutral pixel sits at exactly 1.0 from whatever key is
 * chosen, so the only thing a default can optimise is how many real screens
 * it covers. This one is within 0.45 of Rosco Chroma Key Green (#00b140),
 * of digital #00ff00 and of the washed-out #4caf50 a cheap cloth screen
 * photographs as — all well inside the default `similarity` of 0.60, while
 * grey, skin and denim stay at 1.0 or beyond. The eyedropper then sharpens
 * it to the actual screen in one click.
 */
export const NEUTRAL_KEY: ChromaKey = {
  enabled: false,
  color: "#00b000",
  similarity: 40,
  smoothness: 20,
  spill: 60,
  choke: 0,
  softness: 0,
  view: "normal",
};

export type KeyPreset = { id: string; name: string; hint: string; patch: Partial<ChromaKey> };

export const KEY_PRESETS: KeyPreset[] = [
  {
    id: "green",
    name: "Green screen",
    hint: "The usual starting point for a lit green screen",
    patch: { color: "#00b000", similarity: 40, smoothness: 20, spill: 60, choke: 0, softness: 0 },
  },
  {
    id: "blue",
    name: "Blue screen",
    hint: "For blue cyc walls, and for blonde hair, which green eats",
    patch: { color: "#001cb8", similarity: 40, smoothness: 20, spill: 55, choke: 0, softness: 0 },
  },
  {
    id: "hard",
    name: "Aggressive",
    hint: "An unevenly lit screen: keys deeper, chokes the fringe back",
    patch: { similarity: 62, smoothness: 12, spill: 80, choke: 22, softness: 10 },
  },
  {
    id: "soft",
    name: "Soft edges",
    hint: "Hair and motion blur: a wide band and a grown, softened matte",
    patch: { similarity: 32, smoothness: 42, spill: 50, choke: -14, softness: 45 },
  },
];

export function keyIsActive(key: ChromaKey | null | undefined): boolean {
  return !!key && key.enabled;
}

/* ---------------------------------------------------------------------------
   The eyedropper
--------------------------------------------------------------------------- */

/**
 * Average the pixels in a square neighbourhood and return `#rrggbb`.
 *
 * A single pixel is the wrong sample: video is lossy, chroma is usually
 * subsampled 4:2:0, and sensor noise moves a green-screen pixel by several
 * code values frame to frame — so clicking twice in the same spot gives two
 * different key colours and the matte visibly jumps. Averaging a small patch
 * costs nothing and makes the pick repeatable.
 *
 * Fully transparent pixels are skipped (they carry no colour), and the patch
 * is clipped to the image rather than wrapped, so a click near the edge is
 * still a legal sample instead of a mix of two sides of the frame.
 */
export function sampleKeyColor(
  pixels: ImageData,
  x: number,
  y: number,
  radius = 3,
): string {
  const { data, width, height } = pixels;
  const r = Math.max(0, Math.round(radius));
  const cx = Math.round(x);
  const cy = Math.round(y);
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let n = 0;
  for (let j = cy - r; j <= cy + r; j++) {
    if (j < 0 || j >= height) continue;
    for (let i = cx - r; i <= cx + r; i++) {
      if (i < 0 || i >= width) continue;
      const o = (j * width + i) * 4;
      if (data[o + 3] === 0) continue;
      sr += data[o];
      sg += data[o + 1];
      sb += data[o + 2];
      n++;
    }
  }
  if (n === 0) return "#000000";
  return hex(sr / n, sg / n, sb / n);
}

function hex(r: number, g: number, b: number): string {
  const c = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** `#rgb` / `#rrggbb` to display-referred sRGB, 0..1. Not linear: the shader
 *  works on encoded values, because that is what the user clicked on. */
export function displayRgb(css: string): [number, number, number] {
  const s = css.trim().replace(/^#/, "");
  if (s.length === 3) {
    return [
      parseInt(s[0] + s[0], 16) / 255,
      parseInt(s[1] + s[1], 16) / 255,
      parseInt(s[2] + s[2], 16) / 255,
    ];
  }
  if (s.length >= 6) {
    return [
      parseInt(s.slice(0, 2), 16) / 255,
      parseInt(s.slice(2, 4), 16) / 255,
      parseInt(s.slice(4, 6), 16) / 255,
    ];
  }
  return [0, 0, 0];
}

/** BT.601 chroma of a display-referred colour. Mirrors `chromaOf` in the shader. */
export function chromaOf(rgb: [number, number, number]): [number, number] {
  const [r, g, b] = rgb;
  return [
    -0.168736 * r - 0.331264 * g + 0.5 * b,
    0.5 * r - 0.418688 * g - 0.081312 * b,
  ];
}

/**
 * How usable a colour is as a key, 0..1 — its chroma magnitude against the
 * most saturated primary. A panel can warn before the user wonders why
 * keying a grey wall takes the whole frame with it.
 */
export function keyStrength(color: string): number {
  const [cb, cr] = chromaOf(displayRgb(color));
  return Math.min(1, Math.hypot(cb, cr) / 0.5);
}

/* ---------------------------------------------------------------------------
   The pass
--------------------------------------------------------------------------- */

/** Programs are per-context; a `WeakMap` lets a disposed renderer's go too. */
const PROGRAMS = new WeakMap<WebGL2RenderingContext, Pass | null>();

function keyProgram(gl: WebGL2RenderingContext): Pass | null {
  const hit = PROGRAMS.get(gl);
  if (hit !== undefined) return hit;
  // A driver that will not link this leaves the clip un-keyed rather than
  // taking the whole renderer down with it; `applyChromaKey` returns null
  // and the caller draws the plate.
  const built = Pass.compile(gl, VERT_QUAD, FRAG_CHROMA_KEY);
  PROGRAMS.set(gl, built);
  return built;
}

/**
 * Key `src` into a freshly acquired target, or return null to mean "use the
 * source unchanged" — disabled, unsupported, or out of memory.
 *
 * The result is a drop-in replacement for the source texture: same size, same
 * orientation (v = 0 at the top, because the shader samples `v_uv` straight
 * through and the render target's own flip cancels it), same sRGB encoding,
 * same premultiplied alpha. The caller releases it when the layer is drawn.
 */
export function applyChromaKey(
  passes: Passes,
  src: { tex: WebGLTexture; w: number; h: number },
  key: ChromaKey | null | undefined,
): Target | null {
  if (!keyIsActive(key) || !key) return null;
  if (src.w <= 0 || src.h <= 0) return null;

  const pass = keyProgram(passes.ctx.gl);
  if (!pass) return null;
  const dst = passes.acquire(src.w, src.h);
  if (!dst) return null;

  const rgb = displayRgb(key.color);
  const [cb, cr] = chromaOf(rgb);
  const len = Math.hypot(cb, cr);
  if (len < 0.02) {
    // A near-neutral key colour has no direction in the chroma plane; every
    // distance would normalise to nonsense and the frame would vanish.
    passes.release(dst);
    return null;
  }
  // Which channel the spill suppressor is allowed to pull down.
  const axis = rgb[0] >= rgb[1] && rgb[0] >= rgb[2] ? 0 : rgb[1] >= rgb[2] ? 1 : 2;

  passes.bindTarget(dst);
  passes.use(pass);
  passes.bindTexture(pass, "u_src", 0, src.tex);
  pass.v2("u_texel", 1 / src.w, 1 / src.h);
  pass.v2("u_key", cb, cr);
  pass.f("u_invKeyLen", 1 / len);
  pass.i("u_axis", axis);
  // 1.0 is "all the way from the key colour to neutral grey"; 1.5 of headroom
  // lets a badly chosen key colour still be pushed until the screen goes.
  pass.f("u_similarity", clamp01(key.similarity / 100) * 1.5);
  // A floor of 0.01 keeps the edge from being a hard step even at zero.
  pass.f("u_smoothness", 0.01 + clamp01(key.smoothness / 100) * 0.6);
  pass.f("u_spill", clamp01(key.spill / 100));
  pass.f("u_choke", (Math.max(-100, Math.min(100, key.choke)) / 100) * 3);
  pass.f("u_softness", clamp01(key.softness / 100) * 4);
  pass.f("u_view", key.view === "matte" ? 1 : 0);
  passes.drawQuad();
  return dst;
}

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
}
