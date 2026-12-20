/**
 * Placed objects: text and shapes.
 *
 * They live in normalised coordinates of the transformed, pre-crop image, so a
 * caption stays where it was put when the crop is nudged. Sizes are given in
 * pixels at scale 1 and multiplied by the render scale, which is what keeps
 * the preview and the export identical.
 */
import type { EditorObject, ShapeItem, TextItem } from "./types";

let measureCtx: CanvasRenderingContext2D | null = null;

function measurer() {
  if (!measureCtx) {
    const c = document.createElement("canvas");
    c.width = 8;
    c.height = 8;
    measureCtx = c.getContext("2d");
  }
  return measureCtx;
}

export function fontFor(t: TextItem, scale: number) {
  return `${t.weight} ${Math.max(1, t.size * scale)}px ${t.family}`;
}

function lineWidths(ctx: CanvasRenderingContext2D, t: TextItem, scale: number) {
  const lines = t.text.length ? t.text.split("\n") : [""];
  const ls = t.letterSpacing * scale;
  return lines.map((line) => {
    const base = ctx.measureText(line).width;
    return base + (line.length > 1 ? ls * (line.length - 1) : 0);
  });
}

/** The text block's box, centred on the object's anchor, in output pixels. */
export function textBox(t: TextItem, scale: number) {
  const ctx = measurer();
  const lines = t.text.length ? t.text.split("\n") : [""];
  const lh = t.size * scale * t.lineHeight;
  let w = t.size * scale * 2;
  if (ctx) {
    ctx.font = fontFor(t, scale);
    w = Math.max(1, ...lineWidths(ctx, t, scale));
  }
  const pad = t.background ? t.padding * scale : 0;
  return {
    w: w + pad * 2,
    h: lines.length * lh + pad * 2,
    lineHeight: lh,
    lines,
    pad,
  };
}

/** Axis-aligned bounds of any object, in normalised geometry units. */
export function objectBounds(o: EditorObject) {
  if (o.kind === "shape") {
    return {
      x: Math.min(o.x1, o.x2),
      y: Math.min(o.y1, o.y2),
      w: Math.abs(o.x2 - o.x1),
      h: Math.abs(o.y2 - o.y1),
    };
  }
  return null;
}

/** Bounds of a text object in normalised units, given the geometry size. */
export function textBoundsNorm(t: TextItem, gw: number, gh: number) {
  const b = textBox(t, 1);
  // A rotated block still needs an upright box to hit-test against.
  const a = (t.rotation * Math.PI) / 180;
  const c = Math.abs(Math.cos(a));
  const s = Math.abs(Math.sin(a));
  const w = b.w * c + b.h * s;
  const h = b.w * s + b.h * c;
  return { x: t.x - w / 2 / gw, y: t.y - h / 2 / gh, w: w / gw, h: h / gh };
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const rr = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
  ctx.beginPath();
  if (rr === 0) ctx.rect(x, y, w, h);
  else ctx.roundRect(x, y, w, h, rr);
}

function drawText(ctx: CanvasRenderingContext2D, t: TextItem, W: number, H: number, scale: number) {
  if (!t.text) return;
  const box = textBox(t, scale);
  ctx.save();
  ctx.translate(t.x * W, t.y * H);
  ctx.rotate((t.rotation * Math.PI) / 180);
  ctx.globalAlpha = t.opacity;
  ctx.font = fontFor(t, scale);
  ctx.textBaseline = "middle";
  ctx.textAlign = t.align;
  // Letter spacing is still missing in a few engines; skip it rather than throw.
  const spaced = ctx as CanvasRenderingContext2D & { letterSpacing?: string };
  if (typeof spaced.letterSpacing === "string") {
    spaced.letterSpacing = `${(t.letterSpacing * scale).toFixed(2)}px`;
  }

  if (t.background) {
    ctx.fillStyle = t.background;
    roundRect(ctx, -box.w / 2, -box.h / 2, box.w, box.h, box.pad * 0.55);
    ctx.fill();
  }

  if (t.shadow) {
    ctx.shadowColor = "rgba(0,0,0,0.55)";
    ctx.shadowBlur = t.size * scale * 0.22;
    ctx.shadowOffsetY = t.size * scale * 0.06;
  }

  const inner = box.w - box.pad * 2;
  const x = t.align === "left" ? -inner / 2 : t.align === "right" ? inner / 2 : 0;
  const top = -((box.lines.length - 1) * box.lineHeight) / 2;

  if (t.outline && t.outlineWidth > 0) {
    ctx.strokeStyle = t.outline;
    ctx.lineWidth = t.outlineWidth * scale;
    ctx.lineJoin = "round";
    ctx.miterLimit = 2;
    box.lines.forEach((line, i) => ctx.strokeText(line, x, top + i * box.lineHeight));
  }

  ctx.fillStyle = t.color;
  box.lines.forEach((line, i) => ctx.fillText(line, x, top + i * box.lineHeight));
  ctx.restore();
}

function drawShape(ctx: CanvasRenderingContext2D, s: ShapeItem, W: number, H: number, scale: number) {
  const x1 = s.x1 * W;
  const y1 = s.y1 * H;
  const x2 = s.x2 * W;
  const y2 = s.y2 * H;
  const lw = Math.max(0.5, s.width * scale);

  ctx.save();
  ctx.globalAlpha = s.opacity;
  ctx.lineWidth = lw;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (s.dashed) ctx.setLineDash([lw * 2.4, lw * 1.8]);
  if (s.stroke) ctx.strokeStyle = s.stroke;
  if (s.fill) ctx.fillStyle = s.fill;

  if (s.shape === "rect") {
    roundRect(ctx, Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1), s.radius * scale);
    if (s.fill) ctx.fill();
    if (s.stroke) ctx.stroke();
  } else if (s.shape === "ellipse") {
    ctx.beginPath();
    ctx.ellipse(
      (x1 + x2) / 2,
      (y1 + y2) / 2,
      Math.abs(x2 - x1) / 2,
      Math.abs(y2 - y1) / 2,
      0,
      0,
      Math.PI * 2,
    );
    if (s.fill) ctx.fill();
    if (s.stroke) ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    if (s.stroke) ctx.stroke();
    if (s.shape === "arrow" && s.stroke) {
      const a = Math.atan2(y2 - y1, x2 - x1);
      const head = Math.max(lw * 3.2, 8 * scale);
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - head * Math.cos(a - Math.PI / 7), y2 - head * Math.sin(a - Math.PI / 7));
      ctx.lineTo(x2 - head * Math.cos(a + Math.PI / 7), y2 - head * Math.sin(a + Math.PI / 7));
      ctx.closePath();
      ctx.fillStyle = s.stroke;
      ctx.fill();
    }
  }
  ctx.restore();
}

export function drawObjects(
  ctx: CanvasRenderingContext2D,
  objects: EditorObject[],
  W: number,
  H: number,
  scale: number,
) {
  for (const o of objects) {
    if (o.hidden) continue;
    if (o.kind === "text") drawText(ctx, o, W, H, scale);
    else drawShape(ctx, o, W, H, scale);
  }
}

/** A readable label for the object list. */
export function objectLabel(o: EditorObject) {
  if (o.kind === "text") {
    const first = o.text.split("\n")[0].trim();
    return first ? (first.length > 22 ? `${first.slice(0, 22)}…` : first) : "Empty text";
  }
  const names: Record<ShapeItem["shape"], string> = {
    line: "Line",
    arrow: "Arrow",
    rect: "Rectangle",
    ellipse: "Ellipse",
  };
  return names[o.shape];
}
