/**
 * Retouch strokes: the "make this go away" tools.
 *
 * Every stroke is drawn onto a transparent layer that sits over the photo,
 * in order. Paint lays down a flat colour, pixelate and blur pull the pixels
 * from underneath and put a scrambled copy back, and the eraser cuts holes in
 * the layer so the original photo shows through again. Because the layer is
 * separate, erasing never damages the photo itself.
 *
 * Strokes are stored in source-image coordinates, so they stay attached to
 * whatever they were covering when the photo is rotated, straightened or
 * cropped later.
 */
import type { Stroke } from "./types";

function makeCanvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

/** Lays out a stroke's geometry on a context already set to source coords. */
function strokePath(ctx: CanvasRenderingContext2D, s: Stroke) {
  ctx.beginPath();
  if (s.shape === "rect") {
    const [a, b] = s.points;
    if (!a || !b) return false;
    ctx.rect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
    return true;
  }
  if (s.points.length === 0) return false;
  if (s.points.length === 1) {
    ctx.arc(s.points[0].x, s.points[0].y, Math.max(0.5, s.size / 2), 0, Math.PI * 2);
    return true;
  }
  ctx.moveTo(s.points[0].x, s.points[0].y);
  for (let i = 1; i < s.points.length; i++) ctx.lineTo(s.points[i].x, s.points[i].y);
  return true;
}

/** Output-space bounding box of a stroke, padded for width and softness. */
function strokeBox(
  s: Stroke,
  m: DOMMatrix,
  eff: number,
  W: number,
  H: number,
  extra: number,
) {
  if (!s.points.length) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of s.points) {
    const q = m.transformPoint(new DOMPoint(p.x, p.y));
    if (q.x < minX) minX = q.x;
    if (q.y < minY) minY = q.y;
    if (q.x > maxX) maxX = q.x;
    if (q.y > maxY) maxY = q.y;
  }
  const pad =
    (s.shape === "rect" ? 2 : (s.size * eff) / 2 + s.softness * s.size * eff * 0.6) + extra + 2;
  const x = Math.max(0, Math.floor(minX - pad));
  const y = Math.max(0, Math.floor(minY - pad));
  const r = Math.min(W, Math.ceil(maxX + pad));
  const b = Math.min(H, Math.ceil(maxY + pad));
  if (r <= x || b <= y) return null;
  return { x, y, w: r - x, h: b - y };
}

function applyPaintStyle(ctx: CanvasRenderingContext2D, s: Stroke, eff: number) {
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = s.size;
  const blurPx = s.softness * s.size * eff * 0.3;
  ctx.filter = blurPx > 0.4 ? `blur(${blurPx.toFixed(2)}px)` : "none";
}

/** Draws one stroke's coverage, solid, into a context in output coords. */
function drawCoverage(
  ctx: CanvasRenderingContext2D,
  s: Stroke,
  m: DOMMatrix,
  eff: number,
  color: string,
) {
  ctx.save();
  ctx.setTransform(m);
  applyPaintStyle(ctx, s, eff);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  if (!strokePath(ctx, s)) {
    ctx.restore();
    return;
  }
  if (s.shape === "rect" || s.points.length === 1) ctx.fill();
  else ctx.stroke();
  ctx.restore();
}

/**
 * Composites every stroke onto `base` (which already holds the photo with its
 * geometry and tone applied). `m` maps source pixels to `base` pixels.
 */
export function composeRetouch(
  base: HTMLCanvasElement,
  strokes: Stroke[],
  m: DOMMatrix,
  eff: number,
) {
  const live = strokes.filter((s) => s.points.length > 0);
  if (!live.length) return;
  const W = base.width;
  const H = base.height;

  const layer = makeCanvas(W, H);
  const lctx = layer.getContext("2d");
  const bctx = base.getContext("2d");
  if (!lctx || !bctx) return;

  for (const s of live) {
    if (s.mode === "paint") {
      lctx.globalAlpha = s.opacity;
      lctx.globalCompositeOperation = "source-over";
      drawCoverage(lctx, s, m, eff, s.color);
      continue;
    }

    if (s.mode === "erase") {
      lctx.globalAlpha = s.opacity;
      lctx.globalCompositeOperation = "destination-out";
      drawCoverage(lctx, s, m, eff, "#000");
      lctx.globalCompositeOperation = "source-over";
      continue;
    }

    // Pixelate and blur both read the pixels already under the stroke, so the
    // work is confined to the stroke's bounding box — a 40-pixel dab over a
    // 24-megapixel photo should not cost 24 megapixels of processing.
    const radius = s.mode === "blur" ? Math.max(1, (s.size * eff) / 4) : 0;
    const cell = s.mode === "pixelate" ? Math.max(2, Math.round(s.size * eff * 0.34)) : 0;
    const box = strokeBox(s, m, eff, W, H, s.mode === "blur" ? radius * 2.5 : cell);
    if (!box) continue;

    const region = makeCanvas(box.w, box.h);
    const rctx = region.getContext("2d");
    if (!rctx) continue;
    rctx.drawImage(base, -box.x, -box.y);
    rctx.drawImage(layer, -box.x, -box.y);

    const effect = makeCanvas(box.w, box.h);
    const ectx = effect.getContext("2d");
    if (!ectx) continue;

    if (s.mode === "pixelate") {
      const tw = Math.max(1, Math.round(box.w / cell));
      const th = Math.max(1, Math.round(box.h / cell));
      const tiny = makeCanvas(tw, th);
      const tctx = tiny.getContext("2d");
      if (!tctx) continue;
      tctx.imageSmoothingEnabled = true;
      tctx.imageSmoothingQuality = "high";
      tctx.drawImage(region, 0, 0, tw, th);
      ectx.imageSmoothingEnabled = false;
      ectx.drawImage(tiny, 0, 0, box.w, box.h);
      tiny.width = 0;
      tiny.height = 0;
    } else {
      ectx.filter = `blur(${radius.toFixed(2)}px)`;
      ectx.drawImage(region, 0, 0);
      ectx.filter = "none";
    }

    // Keep only the part of the effect that the stroke actually covers.
    const mask = region;
    rctx.setTransform(1, 0, 0, 1, 0, 0);
    rctx.globalCompositeOperation = "copy";
    rctx.clearRect(0, 0, box.w, box.h);
    rctx.globalCompositeOperation = "source-over";
    const shifted = new DOMMatrix([m.a, m.b, m.c, m.d, m.e - box.x, m.f - box.y]);
    drawCoverage(rctx, s, shifted, eff, "#fff");
    rctx.globalCompositeOperation = "source-in";
    rctx.setTransform(1, 0, 0, 1, 0, 0);
    rctx.filter = "none";
    rctx.drawImage(effect, 0, 0);
    rctx.globalCompositeOperation = "source-over";

    lctx.globalAlpha = s.opacity;
    lctx.globalCompositeOperation = "source-over";
    lctx.setTransform(1, 0, 0, 1, 0, 0);
    lctx.drawImage(mask, box.x, box.y);

    effect.width = 0;
    effect.height = 0;
    mask.width = 0;
    mask.height = 0;
  }

  lctx.globalAlpha = 1;
  bctx.save();
  bctx.setTransform(1, 0, 0, 1, 0, 0);
  bctx.globalAlpha = 1;
  bctx.globalCompositeOperation = "source-over";
  bctx.filter = "none";
  bctx.drawImage(layer, 0, 0);
  bctx.restore();
  layer.width = 0;
  layer.height = 0;
}
