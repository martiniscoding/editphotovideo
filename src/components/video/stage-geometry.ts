/**
 * The maths behind the stage layer, and the overlays its create tools make.
 *
 * Split out of `StageOverlay.tsx` so the component is the interaction and
 * this is the geometry: everything here is pure and works in **output
 * pixels**, the same space `overlayBounds` reports in and the same space the
 * renderer multiplies the document's fractions into. Keeping the two apart is
 * what stops a handle landing four pixels from the thing it moves.
 */

import {
  uid,
  type MaskOverlay,
  type Overlay,
  type Project,
  type ShapeOverlay,
} from "@/video/types";
import { liveOverlays, overlayBounds } from "@/video/overlay";
import { DEFAULT_TITLE_DURATION } from "@/video/titles";

export type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

export const HANDLES: Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/** Which half-extents a handle drives: 0 = this axis is untouched. */
export const SIGN: Record<Handle, { x: -1 | 0 | 1; y: -1 | 0 | 1 }> = {
  nw: { x: -1, y: -1 },
  n: { x: 0, y: -1 },
  ne: { x: 1, y: -1 },
  e: { x: 1, y: 0 },
  se: { x: 1, y: 1 },
  s: { x: 0, y: 1 },
  sw: { x: -1, y: 1 },
  w: { x: -1, y: 0 },
};

export const CURSORS: Record<Handle, string> = {
  nw: "nwse-resize",
  n: "ns-resize",
  ne: "nesw-resize",
  e: "ew-resize",
  se: "nwse-resize",
  s: "ns-resize",
  sw: "nesw-resize",
  w: "ew-resize",
};

/** Snap tolerance and minimum size, in CSS pixels on the monitor. */
export const SNAP_CSS = 6;
export const MIN_CSS = 10;
/** Below this on both axes, a create-drag was really a click. */
export const CLICK_CSS = 6;
/** How far above the top edge the rotation stalk reaches, in CSS pixels. */
export const STALK = 26;

/** The violet the rest of the editor uses for "this is the live thing". */
export const ACCENT = "#8b7cf6";

export type Box = { cx: number; cy: number; w: number; h: number; rot: number };

export type Guides = { x: number | null; y: number | null };

export const NO_GUIDES: Guides = { x: null, y: null };

export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/* ---------------------------------------------------------------------------
   Geometry, all in output pixels
--------------------------------------------------------------------------- */

export function boxOf(o: Overlay, W: number, H: number): Box {
  const b = overlayBounds(o, W, H);
  return { cx: b.x + b.w / 2, cy: b.y + b.h / 2, w: b.w, h: b.h, rot: b.rotation };
}

/** Rotate a vector by `deg`, the same direction the canvas turns. */
export function rotate(x: number, y: number, deg: number): { x: number; y: number } {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return { x: x * c - y * s, y: x * s + y * c };
}

/**
 * Everything a dragged edge or centre may snap to, in output pixels: the
 * frame's edges, centre and thirds, then the edges and centres of every other
 * overlay on screen at this instant — lining a lower third up with the title
 * above it is the whole point.
 */
export function snapTargets(
  p: Project,
  t: number,
  exceptId: string | null,
  W: number,
  H: number,
): { xs: number[]; ys: number[] } {
  const xs = [0, W / 3, W / 2, (2 * W) / 3, W];
  const ys = [0, H / 3, H / 2, (2 * H) / 3, H];
  for (const o of liveOverlays(p, t)) {
    if (o.id === exceptId) continue;
    const b = boxOf(o, W, H);
    xs.push(b.cx);
    ys.push(b.cy);
    // A rotated neighbour's axis-aligned box is a lie, so it offers only its
    // centre — which stays true however it is turned.
    if (Math.abs(b.rot) < 0.01) {
      xs.push(b.cx - b.w / 2, b.cx + b.w / 2);
      ys.push(b.cy - b.h / 2, b.cy + b.h / 2);
    }
  }
  return { xs, ys };
}

/** Nearest target within `tol`, as the shift to apply and the line it hit. */
export function bestSnap(
  values: number[],
  targets: number[],
  tol: number,
): { shift: number; at: number } | null {
  let best: { shift: number; at: number } | null = null;
  let bestD = tol;
  for (const v of values) {
    for (const g of targets) {
      const d = Math.abs(g - v);
      if (d < bestD) {
        bestD = d;
        best = { shift: g - v, at: g };
      }
    }
  }
  return best;
}

/* ---------------------------------------------------------------------------
   Constructors for the create tools
--------------------------------------------------------------------------- */

export function newShape(t: number, x: number, y: number, w: number, h: number): ShapeOverlay {
  return {
    id: uid("ov"),
    name: "Shape",
    kind: "shape",
    hidden: false,
    locked: false,
    start: t,
    end: t + DEFAULT_TITLE_DURATION,
    x,
    y,
    rotation: 0,
    opacity: 1,
    animateIn: "fade",
    animateOut: "fade",
    animateDuration: 0.3,
    shape: "rect",
    w,
    h,
    fill: ACCENT,
    stroke: null,
    strokeWidth: 0.004,
    radius: 0.01,
  };
}

export function newMask(t: number, x: number, y: number, w: number, h: number): MaskOverlay {
  return {
    id: uid("ov"),
    name: "Mask",
    kind: "mask",
    hidden: false,
    locked: false,
    start: t,
    end: t + DEFAULT_TITLE_DURATION,
    x,
    y,
    rotation: 0,
    opacity: 1,
    // A blur patch that fades in draws attention to the thing it is hiding.
    animateIn: "none",
    animateOut: "none",
    animateDuration: 0,
    mode: "blur",
    shape: "rect",
    w,
    h,
    strength: 70,
  };
}
