/**
 * The marks you draw on a screenshot: arrows, lines, boxes, ellipses, a pen
 * line, and the numbered step markers that are the point of the exercise.
 *
 * Same contract as `overlay.ts`: every number is in the source image's own
 * pixel space, and every draw call assumes the context has already been scaled
 * by the caller. The preview and the exported file therefore run byte-for-byte
 * the same code, one at a preview scale and one at 1.
 *
 * Step numbers are deliberately *not* stored on the mark. They are derived
 * from the order of the step markers in the list, so deleting marker 2 renumbers
 * 3 into 2 instead of leaving a gap — which is what someone writing "do this,
 * then this" actually wants.
 */

import { clamp, roundRectPath, withAlpha, type Ctx2D, type Pt } from "./overlay";

export type MarkKind = "arrow" | "line" | "rect" | "ellipse" | "pen" | "step";

type Common = {
  id: string;
  color: string;
  /** Stroke width in source pixels. */
  width: number;
  opacity: number;
};

type Segment = { x1: number; y1: number; x2: number; y2: number };
type Boxy = { x: number; y: number; w: number; h: number; filled: boolean };

// Every member carries a single literal `kind`: a member with `"arrow" |
// "line"` reads the same but stops TypeScript narrowing the union at all.
export type Mark =
  | (Common & Segment & { kind: "arrow" })
  | (Common & Segment & { kind: "line" })
  | (Common & Boxy & { kind: "rect" })
  | (Common & Boxy & { kind: "ellipse" })
  | (Common & { kind: "pen"; points: Pt[] })
  | (Common & { kind: "step"; x: number; y: number; size: number });

export type ArrowMark = Extract<Mark, { kind: "arrow" }>;

export type Box = { x: number; y: number; w: number; h: number };

export const MARK_LABELS: Record<MarkKind, string> = {
  arrow: "Arrow",
  line: "Line",
  rect: "Rectangle",
  ellipse: "Ellipse",
  pen: "Pen",
  step: "Number",
};

/* ----------------------------------------------------------------- draw ---- */

/** White or near-black, whichever the marker's own colour can carry. */
export function inkOn(hex: string): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return "#ffffff";
  const n = parseInt(m[1], 16);
  const srgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  const L = 0.2126 * srgb[0] + 0.7152 * srgb[1] + 0.0722 * srgb[2];
  // Contrast against white vs against #16101c, picked on the larger ratio.
  return (1.05 / (L + 0.05)) >= (L + 0.05) / 0.062 ? "#ffffff" : "#16101c";
}

function drawArrowHead(ctx: Ctx2D, m: ArrowMark): void {
  const dx = m.x2 - m.x1;
  const dy = m.y2 - m.y1;
  const len = Math.hypot(dx, dy);
  if (len < 0.5) return;
  const a = Math.atan2(dy, dx);
  // Proportional to the stroke so a thick arrow does not end in a pin.
  const head = Math.max(m.width * 3.2, 8);
  const spread = 0.46;
  ctx.beginPath();
  ctx.moveTo(m.x2, m.y2);
  ctx.lineTo(m.x2 - head * Math.cos(a - spread), m.y2 - head * Math.sin(a - spread));
  ctx.lineTo(m.x2 - head * 0.72 * Math.cos(a), m.y2 - head * 0.72 * Math.sin(a));
  ctx.lineTo(m.x2 - head * Math.cos(a + spread), m.y2 - head * Math.sin(a + spread));
  ctx.closePath();
  ctx.fill();
}

/**
 * Draw one mark. `step` is the 1-based number to print, and is only read for
 * a `step` mark.
 */
export function drawMark(ctx: Ctx2D, m: Mark, step = 1): void {
  ctx.save();
  ctx.globalAlpha = clamp(m.opacity, 0, 1);
  ctx.strokeStyle = m.color;
  ctx.fillStyle = m.color;
  ctx.lineWidth = Math.max(0.5, m.width);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (m.kind === "line" || m.kind === "arrow") {
    const dx = m.x2 - m.x1;
    const dy = m.y2 - m.y1;
    const len = Math.hypot(dx, dy);
    // Stop the shaft short of the head, or the point thickens into a blob.
    const back = m.kind === "arrow" ? Math.min(len * 0.5, Math.max(m.width * 2.2, 6)) : 0;
    const ex = len > 0 ? m.x2 - (dx / len) * back : m.x2;
    const ey = len > 0 ? m.y2 - (dy / len) * back : m.y2;
    ctx.beginPath();
    ctx.moveTo(m.x1, m.y1);
    ctx.lineTo(ex, ey);
    ctx.stroke();
    if (m.kind === "arrow") drawArrowHead(ctx, m);
  } else if (m.kind === "rect") {
    const b = normalise(m.x, m.y, m.w, m.h);
    roundRectPath(ctx, b.x, b.y, b.w, b.h, Math.min(m.width * 0.8, Math.min(b.w, b.h) / 2));
    if (m.filled) {
      ctx.globalAlpha = clamp(m.opacity, 0, 1) * 0.35;
      ctx.fill();
      ctx.globalAlpha = clamp(m.opacity, 0, 1);
    }
    ctx.stroke();
  } else if (m.kind === "ellipse") {
    const b = normalise(m.x, m.y, m.w, m.h);
    ctx.beginPath();
    ctx.ellipse(b.x + b.w / 2, b.y + b.h / 2, Math.max(b.w / 2, 0.5), Math.max(b.h / 2, 0.5), 0, 0, Math.PI * 2);
    if (m.filled) {
      ctx.globalAlpha = clamp(m.opacity, 0, 1) * 0.35;
      ctx.fill();
      ctx.globalAlpha = clamp(m.opacity, 0, 1);
    }
    ctx.stroke();
  } else if (m.kind === "pen") {
    if (m.points.length === 1) {
      ctx.beginPath();
      ctx.arc(m.points[0].x, m.points[0].y, Math.max(m.width / 2, 0.5), 0, Math.PI * 2);
      ctx.fill();
    } else if (m.points.length > 1) {
      ctx.beginPath();
      ctx.moveTo(m.points[0].x, m.points[0].y);
      // Quadratic through midpoints: a hand-drawn line without the stair-steps
      // a raw lineTo chain leaves behind.
      for (let i = 1; i < m.points.length - 1; i++) {
        const a = m.points[i];
        const b = m.points[i + 1];
        ctx.quadraticCurveTo(a.x, a.y, (a.x + b.x) / 2, (a.y + b.y) / 2);
      }
      const last = m.points[m.points.length - 1];
      ctx.lineTo(last.x, last.y);
      ctx.stroke();
    }
  } else {
    const r = Math.max(m.size / 2, 4);
    ctx.beginPath();
    ctx.arc(m.x, m.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = Math.max(1, r * 0.12);
    ctx.strokeStyle = withAlpha("#ffffff", 0.9);
    ctx.stroke();
    ctx.fillStyle = inkOn(m.color);
    ctx.font = `700 ${r * 1.15}px system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    // +4% of the radius: optical centring, because digits sit above baseline.
    ctx.fillText(String(step), m.x, m.y + r * 0.04);
  }

  ctx.restore();
}

/* ------------------------------------------------------------- geometry ---- */

export function normalise(x: number, y: number, w: number, h: number): Box {
  return {
    x: w < 0 ? x + w : x,
    y: h < 0 ? y + h : y,
    w: Math.abs(w),
    h: Math.abs(h),
  };
}

export function markBox(m: Mark): Box {
  if (m.kind === "line" || m.kind === "arrow") {
    const b = normalise(m.x1, m.y1, m.x2 - m.x1, m.y2 - m.y1);
    const pad = Math.max(m.width * 2, 4);
    return { x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 };
  }
  if (m.kind === "rect" || m.kind === "ellipse") {
    const b = normalise(m.x, m.y, m.w, m.h);
    const pad = m.width;
    return { x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 };
  }
  if (m.kind === "step") {
    const r = m.size / 2;
    return { x: m.x - r, y: m.y - r, w: m.size, h: m.size };
  }
  if (m.points.length === 0) return { x: 0, y: 0, w: 0, h: 0 };
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of m.points) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  const pad = m.width;
  return { x: x0 - pad, y: y0 - pad, w: x1 - x0 + pad * 2, h: y1 - y0 + pad * 2 };
}

function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - x1, py - y1);
  const t = clamp(((px - x1) * dx + (py - y1) * dy) / len2, 0, 1);
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/**
 * Is this point on the mark? `slop` widens every test by the same amount so a
 * one-pixel pen line is still grabbable on a 4000-pixel-wide photo.
 */
export function hitMark(m: Mark, px: number, py: number, slop: number): boolean {
  const near = Math.max(m.width, 1) + slop;
  if (m.kind === "line" || m.kind === "arrow") {
    return distToSegment(px, py, m.x1, m.y1, m.x2, m.y2) <= near * 1.6;
  }
  if (m.kind === "step") {
    return Math.hypot(px - m.x, py - m.y) <= m.size / 2 + slop;
  }
  if (m.kind === "pen") {
    for (let i = 1; i < m.points.length; i++) {
      const a = m.points[i - 1];
      const b = m.points[i];
      if (distToSegment(px, py, a.x, a.y, b.x, b.y) <= near * 1.6) return true;
    }
    return m.points.length === 1 && Math.hypot(px - m.points[0].x, py - m.points[0].y) <= near * 2;
  }
  const b = normalise(m.x, m.y, m.w, m.h);
  const inside =
    px >= b.x - near && px <= b.x + b.w + near && py >= b.y - near && py <= b.y + b.h + near;
  if (!inside) return false;
  if (m.filled) return true;
  // An outline shape is only its border: a box drawn around a paragraph should
  // not swallow every click inside the paragraph.
  const core =
    px > b.x + near && px < b.x + b.w - near && py > b.y + near && py < b.y + b.h - near;
  return !core;
}

export function moveMark(m: Mark, dx: number, dy: number): Mark {
  if (m.kind === "line" || m.kind === "arrow") {
    return { ...m, x1: m.x1 + dx, y1: m.y1 + dy, x2: m.x2 + dx, y2: m.y2 + dy };
  }
  if (m.kind === "pen") {
    return { ...m, points: m.points.map((p) => ({ x: p.x + dx, y: p.y + dy })) };
  }
  return { ...m, x: m.x + dx, y: m.y + dy };
}

/** Grow or shrink about the mark's own centre. */
export function scaleMark(m: Mark, factor: number): Mark {
  const b = markBox(m);
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  const f = (v: number, c: number) => c + (v - c) * factor;
  if (m.kind === "line" || m.kind === "arrow") {
    return { ...m, x1: f(m.x1, cx), y1: f(m.y1, cy), x2: f(m.x2, cx), y2: f(m.y2, cy) };
  }
  if (m.kind === "pen") {
    return { ...m, points: m.points.map((p) => ({ x: f(p.x, cx), y: f(p.y, cy) })) };
  }
  if (m.kind === "step") {
    return { ...m, size: Math.max(8, m.size * factor) };
  }
  return { ...m, x: f(m.x, cx), y: f(m.y, cy), w: m.w * factor, h: m.h * factor };
}

/** The 1-based number a step marker shows, or 0 for anything else. */
export function stepNumbers(marks: Mark[]): Map<string, number> {
  const out = new Map<string, number>();
  let n = 0;
  for (const m of marks) if (m.kind === "step") out.set(m.id, ++n);
  return out;
}

export function describeMark(m: Mark, step: number): string {
  if (m.kind === "step") return `Number ${step}`;
  return MARK_LABELS[m.kind];
}
