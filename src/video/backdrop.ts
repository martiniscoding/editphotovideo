/**
 * The blurred backdrop: what sits behind a shot that does not fill the frame.
 *
 * A 16:9 clip dropped into a 9:16 project letterboxes. Black bars are the
 * honest default and nobody wants them — every phone editor instead fills the
 * gap with the same footage, blown up to cover and heavily blurred, so the
 * sharp shot floats on a bed of its own colour. That is the whole feature.
 *
 * The reason this file is ~150 lines rather than a shader is that the backdrop
 * is *not* a new kind of thing: it is one more `RenderLayer`, holding the very
 * same texture as the shot it sits under, with a cover scale and a blur. The
 * renderer already knows how to draw that, the exporter already knows how to
 * draw that, and because both paths build their layer arrays from the same
 * document, inserting it costs one call on each side and the preview and the
 * file agree by construction. No extra decode: the texture is shared.
 *
 * Pure. No DOM, no GL, no document mutation — hand it a layer, get a layer.
 */

import { FULL_CROP, NEUTRAL_COLOR, type Clip } from "./types";
import type { RenderLayer } from "./gl/renderer";

/* ---------------------------------------------------------------------------
   The model

   `backdrop` is a *structural extension* of `Clip`: it is declared here rather
   than in `types.ts`, which this agent does not own. It must be folded into
   `Clip` in `src/video/types.ts` **and** carried through
   `src/video/project.migrate.ts`, or it is silently dropped on the next
   reload. Reading it structurally keeps this file honest in the meantime.
--------------------------------------------------------------------------- */

export type BackdropMode = "none" | "blur" | "colour";

export type Backdrop = {
  mode: BackdropMode;
  /** 0..100, straight into `ColorAdjust.blur`. */
  blur: number;
  /** Multiplier over the cover scale. 1 = exactly cover; 1.08 hides edges. */
  scale: number;
  /** 0..100. Pulls exposure and saturation down so the bed recedes. */
  dim: number;
  /** Used only by `mode: "colour"`, which paints instead of blurring. */
  colour: string;
};

export const NEUTRAL_BACKDROP: Backdrop = {
  mode: "none",
  blur: 60,
  scale: 1.08,
  dim: 18,
  colour: "#000000",
};

/** A clip that may carry a backdrop, until `types.ts` gains the field. */
export type ClipWithBackdrop = Clip & { backdrop?: Backdrop };

/** The clip's backdrop with every field filled in. Never throws. */
export function backdropOf(clip: Clip): Backdrop {
  const raw = (clip as ClipWithBackdrop).backdrop;
  if (!raw || typeof raw !== "object") return NEUTRAL_BACKDROP;
  return {
    mode: raw.mode === "blur" || raw.mode === "colour" ? raw.mode : "none",
    blur: clampNum(raw.blur, 0, 100, NEUTRAL_BACKDROP.blur),
    scale: clampNum(raw.scale, 1, 2, NEUTRAL_BACKDROP.scale),
    dim: clampNum(raw.dim, 0, 100, NEUTRAL_BACKDROP.dim),
    colour: typeof raw.colour === "string" && raw.colour ? raw.colour : NEUTRAL_BACKDROP.colour,
  };
}

function clampNum(v: unknown, lo: number, hi: number, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fallback;
}

/* ---------------------------------------------------------------------------
   Geometry
--------------------------------------------------------------------------- */

/** Pixel size of whatever the renderer accepts as a texture. */
function textureSize(tex: RenderLayer["texture"]): { w: number; h: number } | null {
  const t = tex as { displayWidth?: number; displayHeight?: number; videoWidth?: number; videoHeight?: number; width?: number; height?: number };
  const w = t.displayWidth ?? t.videoWidth ?? t.width ?? 0;
  const h = t.displayHeight ?? t.videoHeight ?? t.height ?? 0;
  return w > 0 && h > 0 ? { w, h } : null;
}

/**
 * The scale at which a layer stops letterboxing and starts cropping.
 *
 * The renderer contain-fits a layer into the frame and then applies
 * `transform.scale` on top, so a source of aspect `a` in a frame of aspect `f`
 * needs `max(a/f, f/a)` to cover. 1 means it already fits exactly.
 */
export function coverScale(sourceAspect: number, frameAspect: number): number {
  if (!(sourceAspect > 0) || !(frameAspect > 0)) return 1;
  return Math.max(sourceAspect / frameAspect, frameAspect / sourceAspect);
}

/** Aspect of a layer's visible source, after its crop and any quarter turn. */
export function layerAspect(layer: RenderLayer): number | null {
  const size = textureSize(layer.texture);
  if (!size) return null;
  const crop = layer.crop ?? FULL_CROP;
  let w = size.w * Math.abs(crop.w);
  let h = size.h * Math.abs(crop.h);
  if (layer.transform.rotate90 % 2 === 1) [w, h] = [h, w];
  return w > 0 && h > 0 ? w / h : null;
}

/** Below this much letterboxing there is nothing worth hiding. */
const COVER_EPS = 0.01;

/**
 * The layer to draw *underneath* `base`, or null when there is no gap to fill.
 *
 * Null is returned when the mode is not "blur", when the shot already covers
 * the frame (either by aspect or because its own `transform.scale` has already
 * been pushed past cover), and — deliberately — while the shot is mid
 * transition: a transition mixes a layer with the one below it, and that must
 * stay the outgoing clip, not this bed.
 */
export function backdropLayer(
  base: RenderLayer,
  backdrop: Backdrop,
  frameAspect: number,
): RenderLayer | null {
  if (backdrop.mode !== "blur") return null;
  if (base.transition) return null;

  const aspect = layerAspect(base);
  if (aspect === null) return null;

  const cover = coverScale(aspect, frameAspect);
  if (cover <= 1 + COVER_EPS) return null;
  if (base.transform.scale >= cover - COVER_EPS) return null;

  const dim = backdrop.dim;
  return {
    texture: base.texture,
    // The same crop, so the bed is the same picture rather than a different
    // part of the frame — the pan offset is dropped on purpose, because a bed
    // that slides with the shot reads as a mistake.
    crop: base.crop,
    transform: {
      ...base.transform,
      scale: cover * backdrop.scale,
      offsetX: 0,
      offsetY: 0,
    },
    color: {
      ...NEUTRAL_COLOR,
      blur: Math.max(0, Math.min(100, backdrop.blur)),
      exposure: -dim * 0.45,
      saturation: -dim * 0.55,
    },
    lut: null,
    opacity: 1,
    blend: "normal",
    transition: null,
  };
}

/**
 * Insert the backdrop for `clip` directly beneath the layer just pushed.
 *
 * Both the preview and the exporter build their layer array bottom-up and both
 * push exactly one layer per clip, so this is the single call each path needs
 * and the two cannot drift.
 */
export function pushBackdropUnder(
  layers: RenderLayer[],
  clip: Clip,
  frameAspect: number,
): void {
  const top = layers[layers.length - 1];
  if (!top) return;
  const bed = backdropLayer(top, backdropOf(clip), frameAspect);
  if (bed) layers.splice(layers.length - 1, 0, bed);
}

/**
 * The frame colour to clear to. `mode: "colour"` has no texture layer at all —
 * it is just a different background behind the letterbox — so it is answered
 * here rather than by `backdropLayer`.
 */
export function backdropBackground(clip: Clip, fallback: string): string {
  const b = backdropOf(clip);
  return b.mode === "colour" ? b.colour : fallback;
}

/**
 * The colour to clear the whole frame to, given the clips that are live.
 *
 * `backdropBackground` answers for one clip, but a painter has one background
 * and may have several clips on screen, so it needs this. The topmost clip
 * wins, which is the one whose bars you are actually looking at.
 *
 * Without this `mode: "colour"` was a control that changed nothing: nothing
 * called `backdropBackground`, so picking a colour behind the shot left the
 * project background showing in both the monitor and the file.
 */
export function frameBackground(
  clips: readonly Clip[],
  fallback: string,
): string {
  for (let i = clips.length - 1; i >= 0; i--) {
    const b = backdropOf(clips[i]);
    if (b.mode === "colour") return b.colour;
  }
  return fallback;
}
