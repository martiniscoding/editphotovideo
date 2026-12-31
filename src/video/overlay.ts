/**
 * The 2D compositing layer: text, shapes, images, masks and burned-in
 * captions, drawn on top of whatever the GL renderer produced.
 *
 * The non-obvious decision: this is the *only* copy of the overlay drawing
 * code, and the preview calls it with exactly the same arguments as the
 * exporter — just a smaller `w`/`h`. Every geometry value on an Overlay is a
 * fraction of the output frame, so each draw multiplies by `w` or `h` and
 * nothing here ever mentions 1920 or 1080. That is what makes "what you
 * positioned is what lands in the file" true rather than aspirational.
 *
 * Two contracts the caller must honour:
 *   - `ctx` is in the identity transform and its backing store is exactly
 *     `w` × `h` device pixels. Mask overlays read pixels back out of the
 *     canvas, so a hidden DPR scale would smear them.
 *   - Whatever belongs *under* the overlays (the GL output) is already drawn.
 */

import type {
  Caption,
  ImageOverlay,
  MaskOverlay,
  Overlay,
  Project,
  ShapeOverlay,
  TextOverlay,
} from "./types";
import {
  applyTextStyle,
  drawLine,
  layoutText,
  measureLineWidth,
  measuringContext,
  type Ctx2D,
  type TextLayout,
} from "./measure";

/* ---------------------------------------------------------------------------
   Baked motion paths

   `track.ts`'s `applyTrackToOverlay` attaches a `path` to an overlay so a mask
   can follow a face through a shot. Resolving it has to happen *here* rather
   than in either caller: the monitor and the exporter both go through
   `drawOverlays`, so doing it once is the only way the patch sits on the
   subject in the file as well as on screen.

   Read structurally because `types.ts` does not carry the field yet — the
   same arrangement `backdrop` and `key` had before they were folded in.
--------------------------------------------------------------------------- */

type PathPoint = { t: number; x: number; y: number; scale: number };

function pathOf(o: Overlay): PathPoint[] | null {
  const raw = (o as Overlay & { path?: unknown }).path;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out: PathPoint[] = [];
  for (const p of raw) {
    if (!p || typeof p !== "object") continue;
    const q = p as Partial<PathPoint>;
    if (typeof q.t !== "number" || typeof q.x !== "number" || typeof q.y !== "number") continue;
    out.push({ t: q.t, x: q.x, y: q.y, scale: typeof q.scale === "number" ? q.scale : 1 });
  }
  return out.length ? out : null;
}

/**
 * Where a baked path puts the overlay at timeline second `t`: linear between
 * samples, held flat outside the ends. Deliberately the same interpolation as
 * `track.ts`'s `pathAt`, which is what a caller that only has the path uses.
 */
export function overlayAt<O extends Overlay>(o: O, t: number): O {
  const path = pathOf(o);
  if (!path) return o;
  let a = path[0];
  let b = path[path.length - 1];
  if (t <= a.t) b = a;
  else if (t >= b.t) a = b;
  else {
    for (let i = 0; i < path.length - 1; i++) {
      if (t >= path[i].t && t <= path[i + 1].t) {
        a = path[i];
        b = path[i + 1];
        break;
      }
    }
  }
  const span = b.t - a.t;
  const u = span > 1e-9 ? (t - a.t) / span : 0;
  const x = a.x + (b.x - a.x) * u;
  const y = a.y + (b.y - a.y) * u;
  const k = a.scale + (b.scale - a.scale) * u;
  // Only text has no w/h to grow; everything else follows the track's scale
  // so a subject walking towards camera keeps its patch covered.
  if (o.kind === "text" || !(k > 0) || Math.abs(k - 1) < 1e-4) {
    return { ...o, x, y };
  }
  return { ...o, x, y, w: o.w * k, h: o.h * k };
}

/** A text overlay with no explicit box wraps at this fraction of the frame. */
const TEXT_WRAP = 0.9;
/** How far a slide animation travels, as a fraction of frame height. */
const SLIDE = 0.05;

/* ---------------------------------------------------------------------------
   Image cache

   `ImageBitmap`s are expensive to create and must be closed, so they are
   decoded once up front and held until the editor tears down. Keyed by asset
   id because that is what an ImageOverlay stores.
--------------------------------------------------------------------------- */

const imageCache = new Map<string, ImageBitmap>();

/**
 * Decodes every image an overlay in `project` refers to. Safe to call again
 * after adding overlays: assets already decoded are left alone. An asset that
 * fails to decode is simply skipped — its overlay then draws nothing, which
 * beats failing an export.
 */
export async function primeOverlayImages(
  project: Project,
  blobs: Map<string, Blob>,
): Promise<void> {
  const wanted = new Set<string>();
  for (const o of project.overlays) if (o.kind === "image") wanted.add(o.assetId);

  for (const id of wanted) {
    if (imageCache.has(id)) continue;
    const blob = blobs.get(id);
    if (!blob) continue;
    try {
      imageCache.set(id, await createImageBitmap(blob));
    } catch {
      // Not an image this browser can decode. Degrade, never crash.
    }
  }
  // Drop bitmaps for overlays that have since been deleted.
  for (const [id, bmp] of imageCache) {
    if (!wanted.has(id)) {
      bmp.close();
      imageCache.delete(id);
    }
  }
}

export function disposeOverlayImages(): void {
  for (const bmp of imageCache.values()) bmp.close();
  imageCache.clear();
}

/* ---------------------------------------------------------------------------
   Animation
--------------------------------------------------------------------------- */

type Anim = {
  alpha: number;
  dx: number;
  dy: number;
  scale: number;
  /** 0..1 of the characters a text overlay should show. */
  reveal: number;
};

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const easeOut = (p: number) => 1 - (1 - p) ** 3;

/** Back-ease: lands slightly past 1 and settles, which reads as a "pop". */
function backOut(p: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * (p - 1) ** 3 + c1 * (p - 1) ** 2;
}

/**
 * Where an overlay is in its in/out animations at time `t`, or null when it is
 * not on screen at all. `h` scales the slide distance.
 */
function animAt(o: Overlay, t: number, h: number): Anim | null {
  if (o.hidden) return null;
  if (t < o.start || t > o.end) return null;
  const dur = Math.max(0, o.animateDuration);
  const base: Anim = { alpha: o.opacity, dx: 0, dy: 0, scale: 1, reveal: 1 };
  if (dur <= 0) return base;

  const inP = clamp01((t - o.start) / dur);
  const outP = clamp01((o.end - t) / dur);
  if (inP < 1 && o.animateIn !== "none") applyPhase(base, o.animateIn, inP, h, 1);
  if (outP < 1 && o.animateOut !== "none") applyPhase(base, o.animateOut, outP, h, -1);
  return base;
}

/**
 * `p` runs 0→1 as the overlay becomes fully present. `dir` is +1 while
 * entering and -1 while leaving, so a slide-up enters from below and leaves
 * upwards rather than retracing its own path.
 */
function applyPhase(
  a: Anim,
  kind: Overlay["animateIn"],
  p: number,
  h: number,
  dir: number,
): void {
  const e = easeOut(p);
  switch (kind) {
    case "fade":
      a.alpha *= e;
      break;
    case "slideUp":
      a.alpha *= e;
      a.dy += (1 - e) * SLIDE * h * dir;
      break;
    case "slideDown":
      a.alpha *= e;
      a.dy -= (1 - e) * SLIDE * h * dir;
      break;
    case "popIn":
      a.alpha *= e;
      a.scale *= 0.72 + 0.28 * backOut(p);
      break;
    case "typewriter":
      a.reveal = Math.min(a.reveal, p);
      break;
    default:
      break;
  }
}

/* ---------------------------------------------------------------------------
   Geometry helpers
--------------------------------------------------------------------------- */

function roundRectPath(ctx: Ctx2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
  ctx.beginPath();
  if (rr <= 0) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.arcTo(x + w, y, x + w, y + rr, rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr);
  ctx.lineTo(x + rr, y + h);
  ctx.arcTo(x, y + h, x, y + h - rr, rr);
  ctx.lineTo(x, y + rr);
  ctx.arcTo(x, y, x + rr, y, rr);
  ctx.closePath();
}

/** Puts the context in the overlay's local space: centred, rotated, scaled. */
function enterLocal(ctx: Ctx2D, o: Overlay, a: Anim, w: number, h: number): void {
  ctx.save();
  ctx.globalAlpha = clamp01(a.alpha);
  ctx.translate(o.x * w + a.dx, o.y * h + a.dy);
  if (o.rotation) ctx.rotate((o.rotation * Math.PI) / 180);
  if (a.scale !== 1) ctx.scale(a.scale, a.scale);
}

/* ---------------------------------------------------------------------------
   Text
--------------------------------------------------------------------------- */

type TextBox = TextLayout & { pad: number; plateW: number; plateH: number };

/** Lays out a text overlay and sizes its background plate. */
function textBoxFor(ctx: Ctx2D, o: TextOverlay, w: number, h: number): TextBox {
  const fontSize = Math.max(1, o.size * h);
  const pad = Math.max(0, o.padding) * h;
  const l = layoutText(ctx, o.text, {
    fontSize,
    family: o.family,
    weight: o.weight,
    italic: o.italic,
    lineHeight: o.lineHeight,
    letterSpacing: o.letterSpacing,
    maxWidth: Math.max(1, TEXT_WRAP * w - pad * 2),
  });
  return { ...l, pad, plateW: l.width + pad * 2, plateH: l.height + pad * 2 };
}

function drawTextOverlay(
  ctx: Ctx2D,
  o: TextOverlay,
  a: Anim,
  w: number,
  h: number,
): void {
  if (!o.text) return;
  const box = textBoxFor(ctx, o, w, h);
  const st = applyTextStyle(ctx, {
    fontSize: Math.max(1, o.size * h),
    family: o.family,
    weight: o.weight,
    italic: o.italic,
    lineHeight: o.lineHeight,
    letterSpacing: o.letterSpacing,
  });

  enterLocal(ctx, o, a, w, h);
  ctx.textBaseline = "middle";

  const fontSize = Math.max(1, o.size * h);
  let shadowed = false;
  const setShadow = () => {
    if (!o.shadow || shadowed) return;
    ctx.shadowColor = "rgba(0,0,0,0.45)";
    ctx.shadowBlur = fontSize * 0.2;
    ctx.shadowOffsetY = fontSize * 0.07;
    shadowed = true;
  };
  const clearShadow = () => {
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
  };

  if (o.background) {
    setShadow();
    ctx.fillStyle = o.background;
    roundRectPath(ctx, -box.plateW / 2, -box.plateH / 2, box.plateW, box.plateH, o.radius * h);
    ctx.fill();
    clearShadow();
  }

  // How many characters the typewriter has got to, spent line by line.
  const budget = a.reveal >= 1 ? Infinity : Math.floor(a.reveal * countChars(box.lines));
  const top = -box.height / 2 + box.lineHeight / 2;

  const place = (line: string, i: number): { x: number; y: number } => {
    const lw = measureLineWidth(ctx, line, st);
    const inner = box.width;
    const x =
      o.align === "left" ? -inner / 2 : o.align === "right" ? inner / 2 - lw : -lw / 2;
    return { x, y: top + i * box.lineHeight };
  };

  if (o.outline && o.outlineWidth > 0) {
    setShadow();
    ctx.strokeStyle = o.outline;
    // A stroke straddles the glyph edge, so double it to get the asked-for
    // thickness outside the letter. Round joins stop spikes on sharp corners.
    ctx.lineWidth = Math.max(0.5, o.outlineWidth * h * 2);
    ctx.lineJoin = "round";
    ctx.miterLimit = 2;
    let left = budget;
    box.lines.forEach((line, i) => {
      const { x, y } = place(line, i);
      drawLine(ctx, line, x, y, st, "stroke", left);
      left -= Array.from(line).length;
    });
    clearShadow();
    shadowed = true;
  }

  setShadow();
  ctx.fillStyle = o.color;
  let left = budget;
  box.lines.forEach((line, i) => {
    const { x, y } = place(line, i);
    drawLine(ctx, line, x, y, st, "fill", left);
    left -= Array.from(line).length;
  });
  clearShadow();
  ctx.restore();
}

function countChars(lines: string[]): number {
  let n = 0;
  for (const l of lines) n += Array.from(l).length;
  return n;
}


/* ---------------------------------------------------------------------------
   Shapes
--------------------------------------------------------------------------- */

function drawShapeOverlay(ctx: Ctx2D, o: ShapeOverlay, a: Anim, w: number, h: number): void {
  const bw = o.w * w;
  const bh = o.h * h;
  const lw = Math.max(0.5, o.strokeWidth * h);

  enterLocal(ctx, o, a, w, h);
  ctx.lineWidth = lw;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (o.fill) ctx.fillStyle = o.fill;
  if (o.stroke) ctx.strokeStyle = o.stroke;

  if (o.shape === "rect") {
    roundRectPath(ctx, -bw / 2, -bh / 2, bw, bh, o.radius * h);
    if (o.fill) ctx.fill();
    if (o.stroke) ctx.stroke();
  } else if (o.shape === "ellipse") {
    ctx.beginPath();
    ctx.ellipse(0, 0, Math.abs(bw) / 2, Math.abs(bh) / 2, 0, 0, Math.PI * 2);
    if (o.fill) ctx.fill();
    if (o.stroke) ctx.stroke();
  } else if (o.shape === "corners") {
    // Four brackets, nothing along the edges between them. Drawn as one path
    // so a single `stroke()` gives every arm the same cap and join.
    const stroke = o.stroke ?? o.fill;
    if (!stroke) {
      ctx.restore();
      return;
    }
    ctx.strokeStyle = stroke;
    const x = -bw / 2;
    const y = -bh / 2;
    // Clamped to half the box: past that the arms of neighbouring corners
    // would meet and the thing stops being corner marks and becomes a border.
    const arm = Math.max(
      0,
      Math.min((o.armLength ?? 0.05) * h, Math.abs(bw) / 2 - lw, Math.abs(bh) / 2 - lw),
    );
    if (arm <= 0) {
      ctx.restore();
      return;
    }
    ctx.beginPath();
    ctx.moveTo(x, y + arm);
    ctx.lineTo(x, y);
    ctx.lineTo(x + arm, y);
    ctx.moveTo(x + bw - arm, y);
    ctx.lineTo(x + bw, y);
    ctx.lineTo(x + bw, y + arm);
    ctx.moveTo(x + bw, y + bh - arm);
    ctx.lineTo(x + bw, y + bh);
    ctx.lineTo(x + bw - arm, y + bh);
    ctx.moveTo(x + arm, y + bh);
    ctx.lineTo(x, y + bh);
    ctx.lineTo(x, y + bh - arm);
    ctx.stroke();
  } else {
    // A line runs corner to corner of its box, so h = 0 gives a plain rule
    // and the overlay's own rotation handles any other angle.
    const x1 = -bw / 2;
    const y1 = -bh / 2;
    const x2 = bw / 2;
    const y2 = bh / 2;
    const stroke = o.stroke ?? o.fill;
    if (!stroke) {
      ctx.restore();
      return;
    }
    ctx.strokeStyle = stroke;
    const ang = Math.atan2(y2 - y1, x2 - x1);
    const head = o.shape === "arrow" ? Math.max(lw * 3, 1) : 0;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    // Stop the shaft inside the head so the round cap does not poke through.
    ctx.lineTo(x2 - Math.cos(ang) * head * 0.75, y2 - Math.sin(ang) * head * 0.75);
    ctx.stroke();
    if (head > 0) {
      const spread = Math.PI / 7;
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - head * Math.cos(ang - spread), y2 - head * Math.sin(ang - spread));
      ctx.lineTo(x2 - head * Math.cos(ang + spread), y2 - head * Math.sin(ang + spread));
      ctx.closePath();
      ctx.fillStyle = stroke;
      ctx.fill();
    }
  }
  ctx.restore();
}

/* ---------------------------------------------------------------------------
   Images
--------------------------------------------------------------------------- */

function drawImageOverlay(ctx: Ctx2D, o: ImageOverlay, a: Anim, w: number, h: number): void {
  const bmp = imageCache.get(o.assetId);
  if (!bmp) return;
  const bw = o.w * w;
  const bh = o.h * h;
  if (bw <= 0 || bh <= 0) return;
  // Contain, never distort: a squashed logo is always a bug, never a choice.
  const k = Math.min(bw / bmp.width, bh / bmp.height);
  const dw = bmp.width * k;
  const dh = bmp.height * k;

  enterLocal(ctx, o, a, w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bmp, -dw / 2, -dh / 2, dw, dh);
  ctx.restore();
}

/* ---------------------------------------------------------------------------
   Masks

   `ctx.filter = "blur(...)"` is missing or silently ignored in several worker
   implementations, and the exporter runs in a worker, so the blur is done the
   portable way: copy the region out, resample it down, resample it back up
   with high-quality smoothing. Two up-steps approximate a Gaussian far better
   than one and cost almost nothing at these sizes.
--------------------------------------------------------------------------- */

type Scratch = { canvas: HTMLCanvasElement | OffscreenCanvas; ctx: Ctx2D };

const scratches: (Scratch | null)[] = [null, null];

function scratchAt(slot: number, w: number, h: number): Scratch | null {
  const cw = Math.max(1, Math.ceil(w));
  const ch = Math.max(1, Math.ceil(h));
  let s = scratches[slot];
  if (!s) {
    const g = globalThis as unknown as {
      OffscreenCanvas?: new (w: number, h: number) => OffscreenCanvas;
      document?: { createElement(tag: string): HTMLCanvasElement };
    };
    if (g.OffscreenCanvas) {
      const c = new g.OffscreenCanvas(cw, ch);
      const cx = c.getContext("2d");
      if (!cx) return null;
      s = { canvas: c, ctx: cx };
    } else if (g.document) {
      const c = g.document.createElement("canvas");
      c.width = cw;
      c.height = ch;
      const cx = c.getContext("2d");
      if (!cx) return null;
      s = { canvas: c, ctx: cx };
    } else return null;
    scratches[slot] = s;
  }
  if (s.canvas.width < cw || s.canvas.height < ch) {
    s.canvas.width = Math.max(cw, s.canvas.width);
    s.canvas.height = Math.max(ch, s.canvas.height);
  }
  s.ctx.setTransform(1, 0, 0, 1, 0, 0);
  s.ctx.globalAlpha = 1;
  s.ctx.clearRect(0, 0, cw, ch);
  return s;
}

function drawMaskOverlay(ctx: Ctx2D, o: MaskOverlay, a: Anim, w: number, h: number): void {
  const cx = o.x * w + a.dx;
  const cy = o.y * h + a.dy;
  const bw = Math.abs(o.w * w) * a.scale;
  const bh = Math.abs(o.h * h) * a.scale;
  if (bw < 1 || bh < 1) return;

  const path = () => {
    if (o.shape === "ellipse") {
      ctx.beginPath();
      ctx.ellipse(0, 0, bw / 2, bh / 2, 0, 0, Math.PI * 2);
    } else {
      roundRectPath(ctx, -bw / 2, -bh / 2, bw, bh, 0);
    }
  };

  if (o.mode === "black") {
    ctx.save();
    ctx.globalAlpha = clamp01(a.alpha);
    ctx.translate(cx, cy);
    if (o.rotation) ctx.rotate((o.rotation * Math.PI) / 180);
    path();
    ctx.fillStyle = "#000000";
    ctx.fill();
    ctx.restore();
    return;
  }

  // Upright box that contains the rotated patch, clipped to the frame.
  const rad = (o.rotation * Math.PI) / 180;
  const ca = Math.abs(Math.cos(rad));
  const sa = Math.abs(Math.sin(rad));
  const bbw = bw * ca + bh * sa;
  const bbh = bw * sa + bh * ca;
  const bx = Math.max(0, Math.floor(cx - bbw / 2));
  const by = Math.max(0, Math.floor(cy - bbh / 2));
  const bW = Math.min(Math.ceil(cx + bbw / 2), Math.ceil(w)) - bx;
  const bH = Math.min(Math.ceil(cy + bbh / 2), Math.ceil(h)) - by;
  if (bW < 1 || bH < 1) return;

  const src = scratchAt(0, bW, bH);
  const small = scratchAt(1, bW, bH);
  if (!src || !small) return;
  src.ctx.drawImage(ctx.canvas, bx, by, bW, bH, 0, 0, bW, bH);

  const strength = clamp01(o.strength / 100);
  if (o.mode === "pixelate") {
    // Block size scales with the patch, so a small plate still looks pixelated.
    const block = Math.max(2, Math.round((2 + strength * 28) * Math.min(bW, bH) / 200 + strength * 4));
    const dw = Math.max(1, Math.round(bW / block));
    const dh = Math.max(1, Math.round(bH / block));
    small.ctx.imageSmoothingEnabled = true;
    small.ctx.imageSmoothingQuality = "high";
    small.ctx.drawImage(src.canvas, 0, 0, bW, bH, 0, 0, dw, dh);
    src.ctx.imageSmoothingEnabled = false;
    src.ctx.clearRect(0, 0, bW, bH);
    src.ctx.drawImage(small.canvas, 0, 0, dw, dh, 0, 0, bW, bH);
    src.ctx.imageSmoothingEnabled = true;
  } else {
    const factor = 1 + strength * 23;
    const dw = Math.max(1, Math.round(bW / factor));
    const dh = Math.max(1, Math.round(bH / factor));
    small.ctx.imageSmoothingEnabled = true;
    small.ctx.imageSmoothingQuality = "high";
    small.ctx.drawImage(src.canvas, 0, 0, bW, bH, 0, 0, dw, dh);
    const mw = Math.max(1, Math.round(bW / Math.sqrt(factor)));
    const mh = Math.max(1, Math.round(bH / Math.sqrt(factor)));
    src.ctx.imageSmoothingEnabled = true;
    src.ctx.imageSmoothingQuality = "high";
    src.ctx.clearRect(0, 0, bW, bH);
    src.ctx.drawImage(small.canvas, 0, 0, dw, dh, 0, 0, mw, mh);
    small.ctx.clearRect(0, 0, bW, bH);
    small.ctx.drawImage(src.canvas, 0, 0, mw, mh, 0, 0, bW, bH);
    src.ctx.clearRect(0, 0, bW, bH);
    src.ctx.drawImage(small.canvas, 0, 0, bW, bH);
  }

  ctx.save();
  ctx.translate(cx, cy);
  if (o.rotation) ctx.rotate(rad);
  path();
  ctx.clip();
  // Back to frame coordinates: the clip survives, the transform does not.
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = clamp01(a.alpha);
  ctx.drawImage(src.canvas, 0, 0, bW, bH, bx, by, bW, bH);
  ctx.restore();
}

/* ---------------------------------------------------------------------------
   Entry points
--------------------------------------------------------------------------- */

/** Overlays live at `t`, bottom-most first — the order they are painted in. */
export function liveOverlays(project: Project, t: number): Overlay[] {
  const out: Overlay[] = [];
  for (const o of project.overlays) {
    if (!o.hidden && t >= o.start && t <= o.end) out.push(o);
  }
  return out;
}

export function drawOverlays(ctx: Ctx2D, project: Project, t: number, w: number, h: number): void {
  const overlays = project.overlays;
  if (!overlays.length) return;

  let drew = false;
  for (const raw of overlays) {
    const a = animAt(raw, t, h);
    if (!a || a.alpha <= 0.002) continue;
    // A tracked overlay carries a baked path; resolve it before anything
    // reads x/y, so the patch travels in the preview and in the file alike.
    const o = overlayAt(raw, t);
    if (!drew) {
      // Only pay for the save/restore once we know there is something to draw.
      ctx.save();
      drew = true;
    }
    switch (o.kind) {
      case "text":
        drawTextOverlay(ctx, o, a, w, h);
        break;
      case "shape":
        drawShapeOverlay(ctx, o, a, w, h);
        break;
      case "image":
        drawImageOverlay(ctx, o, a, w, h);
        break;
      case "mask":
        drawMaskOverlay(ctx, o, a, w, h);
        break;
    }
  }
  if (drew) ctx.restore();
}

export function drawCaptions(ctx: Ctx2D, project: Project, t: number, w: number, h: number): void {
  const caps = project.captions;
  if (!caps.length) return;
  const live: Caption[] = [];
  for (const c of caps) if (t >= c.start && t <= c.end && c.text.trim()) live.push(c);
  if (!live.length) return;

  const s = project.captionStyle;
  const fontSize = Math.max(1, s.size * h);
  const pad = fontSize * 0.34;
  const maxWidth = Math.max(1, s.maxWidth * w - pad * 2);

  ctx.save();
  ctx.textBaseline = "middle";

  // Several cues can be live at once; stack them upwards from the baseline.
  let bottom = h - s.bottom * h;
  for (let i = live.length - 1; i >= 0; i--) {
    const l = layoutText(ctx, live[i].text, {
      fontSize,
      family: s.family,
      weight: s.weight,
      lineHeight: 1.22,
      maxWidth,
    });
    const st = applyTextStyle(ctx, {
      fontSize,
      family: s.family,
      weight: s.weight,
      lineHeight: 1.22,
    });
    const blockH = l.height;
    const top = bottom - blockH;

    const anchorX =
      s.align === "left"
        ? (w - s.maxWidth * w) / 2 + pad
        : s.align === "right"
          ? w - (w - s.maxWidth * w) / 2 - pad
          : w / 2;

    if (s.background) {
      ctx.fillStyle = s.background;
      const px =
        s.align === "left"
          ? anchorX - pad
          : s.align === "right"
            ? anchorX - l.width - pad
            : anchorX - l.width / 2 - pad;
      roundRectPath(ctx, px, top - pad * 0.6, l.width + pad * 2, blockH + pad * 1.2, fontSize * 0.14);
      ctx.fill();
    }

    l.lines.forEach((line, k) => {
      const lw = measureLineWidth(ctx, line, st);
      const x = s.align === "left" ? anchorX : s.align === "right" ? anchorX - lw : anchorX - lw / 2;
      const y = top + l.lineHeight * (k + 0.5);
      if (s.outline) {
        ctx.strokeStyle = s.outline;
        ctx.lineWidth = Math.max(1, fontSize * 0.085);
        ctx.lineJoin = "round";
        ctx.miterLimit = 2;
        drawLine(ctx, line, x, y, st, "stroke");
      }
      ctx.fillStyle = s.color;
      drawLine(ctx, line, x, y, st, "fill");
    });

    bottom = top - pad * 1.4;
  }
  ctx.restore();
}

/* ---------------------------------------------------------------------------
   Hit testing, for click-to-select and drag handles in the UI
--------------------------------------------------------------------------- */

export type OverlayBounds = { x: number; y: number; w: number; h: number; rotation: number };

/**
 * The overlay's unrotated box in output pixels, plus the rotation to apply
 * about its centre. `x`/`y` are the top-left corner.
 */
export function overlayBounds(o: Overlay, w: number, h: number): OverlayBounds {
  let bw: number;
  let bh: number;
  if (o.kind === "text") {
    const ctx = measuringContext();
    if (ctx) {
      const box = textBoxFor(ctx, o, w, h);
      bw = Math.max(box.plateW, o.size * h * 0.6);
      bh = Math.max(box.plateH, o.size * h);
    } else {
      bw = o.size * h * Math.max(1, o.text.length) * 0.5;
      bh = o.size * h * o.lineHeight;
    }
  } else {
    bw = Math.abs(o.w) * w;
    bh = Math.abs(o.h) * h;
    if (o.kind === "shape" && (o.shape === "line" || o.shape === "arrow")) {
      // A rule has zero height but still needs something to grab.
      bh = Math.max(bh, o.strokeWidth * h * 3);
    }
  }
  return {
    x: o.x * w - bw / 2,
    y: o.y * h - bh / 2,
    w: bw,
    h: bh,
    rotation: o.rotation,
  };
}

/**
 * Topmost overlay under the normalised point (`nx`, `ny`), or null. Hidden and
 * locked overlays are not selectable.
 */
export function hitTestOverlay(
  project: Project,
  t: number,
  nx: number,
  ny: number,
  w: number,
  h: number,
): Overlay | null {
  const px = nx * w;
  const py = ny * h;
  for (let i = project.overlays.length - 1; i >= 0; i--) {
    const o = project.overlays[i];
    if (o.hidden || o.locked) continue;
    if (t < o.start || t > o.end) continue;
    const b = overlayBounds(o, w, h);
    const cx = o.x * w;
    const cy = o.y * h;
    const rad = (-o.rotation * Math.PI) / 180;
    const dx = px - cx;
    const dy = py - cy;
    const lx = dx * Math.cos(rad) - dy * Math.sin(rad);
    const ly = dx * Math.sin(rad) + dy * Math.cos(rad);
    // A few pixels of slack so thin shapes stay grabbable.
    const slack = Math.max(2, h * 0.004);
    if (Math.abs(lx) <= b.w / 2 + slack && Math.abs(ly) <= b.h / 2 + slack) return o;
  }
  return null;
}
