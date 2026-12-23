/**
 * Drawing things *on top of* a photo: text blocks and the numerals inside a
 * step marker.
 *
 * Two pages share this. /photo/add-text places captions and quotes; the
 * numbered markers on /photo/annotate are the same machinery with one glyph
 * and no plate. Keeping the measuring, the letter spacing and the
 * outline-then-fill order in one place is what stops the two pages drifting
 * apart on the thing that is genuinely hard here — making text legible over an
 * arbitrary photograph.
 *
 * Three rules hold throughout:
 *
 * **Source pixels, always.** Every coordinate and size in a `TextItem` is in
 * the photo's own pixel space. The preview scales the context down
 * (`ctx.scale(s, s)`) and runs exactly the same draw calls the export runs at
 * `s = 1`, so a preview can never disagree with the downloaded file.
 *
 * **No webfont, ever.** The site promises it issues no third-party requests,
 * and one `<link>` to Google Fonts would be a lie. The stacks below are the
 * fonts already on the machine.
 *
 * **Letter spacing is drawn, not configured.** `ctx.letterSpacing` is Chromium
 * only; measuring and stepping character by character works everywhere and
 * keeps measurement and painting using the same arithmetic.
 */

export type Pt = { x: number; y: number };

export type Ctx2D = CanvasRenderingContext2D;

/** Short, collision-proof enough for a list that lives in one tab. */
export function newId(): string {
  return Math.random().toString(36).slice(2, 10);
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/* ---------------------------------------------------------------- fonts ---- */

export type FontId =
  | "sans"
  | "system"
  | "serif"
  | "mono"
  | "impact"
  | "verdana"
  | "trebuchet"
  | "palatino";

export const FONTS: ReadonlyArray<{ id: FontId; label: string; css: string }> = [
  { id: "sans", label: "Helvetica", css: '"Helvetica Neue", Helvetica, Arial, sans-serif' },
  {
    id: "system",
    label: "System",
    css: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif',
  },
  { id: "serif", label: "Georgia", css: 'Georgia, "Times New Roman", Times, serif' },
  { id: "mono", label: "Courier", css: '"Courier New", Courier, monospace' },
  {
    id: "impact",
    label: "Impact",
    css: 'Impact, Haettenschweiler, "Franklin Gothic Bold", "Arial Black", sans-serif',
  },
  { id: "verdana", label: "Verdana", css: 'Verdana, Geneva, "DejaVu Sans", sans-serif' },
  {
    id: "trebuchet",
    label: "Trebuchet",
    css: '"Trebuchet MS", "Lucida Grande", "Lucida Sans Unicode", sans-serif',
  },
  { id: "palatino", label: "Palatino", css: 'Palatino, "Palatino Linotype", "Book Antiqua", serif' },
];

export function fontStack(id: FontId): string {
  return FONTS.find((f) => f.id === id)?.css ?? FONTS[0].css;
}

/** A CSS `font` shorthand the canvas understands. Sizes are source pixels. */
export function fontCss(id: FontId, size: number, weight: number, italic: boolean): string {
  return `${italic ? "italic " : ""}${weight} ${Math.max(1, size)}px ${fontStack(id)}`;
}

/* ----------------------------------------------------------------- text ---- */

export type Align = "left" | "center" | "right";

export type TextItem = {
  id: string;
  /** Centre of the text block, in source pixels. */
  x: number;
  y: number;
  text: string;
  font: FontId;
  size: number;
  weight: number;
  italic: boolean;
  color: string;
  align: Align;
  /** Extra pixels between characters; may be negative. */
  tracking: number;
  /** Multiplier on `size`. */
  lineHeight: number;
  uppercase: boolean;
  rotation: number;
  opacity: number;
  /** Outline. Width 0 turns it off. */
  strokeWidth: number;
  strokeColor: string;
  shadow: boolean;
  shadowBlur: number;
  shadowColor: string;
  /** Background plate behind the words. */
  plate: boolean;
  plateColor: string;
  plateOpacity: number;
  platePad: number;
};

export type TextMetrics2 = {
  lines: string[];
  widths: number[];
  /** Widest line. */
  width: number;
  /** `lines.length * lineStep`. */
  height: number;
  lineStep: number;
};

/** Newlines are the only break: nobody expects a caption to re-wrap itself. */
export function splitLines(text: string): string[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  return lines.length ? lines : [""];
}

function glyphs(line: string): string[] {
  return Array.from(line);
}

function measureLine(ctx: Ctx2D, line: string, tracking: number): number {
  if (line === "") return 0;
  if (tracking === 0) return ctx.measureText(line).width;
  const chars = glyphs(line);
  let w = 0;
  for (const ch of chars) w += ctx.measureText(ch).width;
  return w + tracking * (chars.length - 1);
}

/** Apply an item's font to a context. Call before measuring or drawing. */
export function applyFont(ctx: Ctx2D, item: TextItem): void {
  ctx.font = fontCss(item.font, item.size, item.weight, item.italic);
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
}

export function displayText(item: TextItem): string {
  return item.uppercase ? item.text.toUpperCase() : item.text;
}

/**
 * Measure a block. `ctx` may be any 2D context — a 1×1 scratch canvas is
 * enough — as long as it is unscaled, because the numbers are source pixels.
 */
export function measureText(ctx: Ctx2D, item: TextItem): TextMetrics2 {
  applyFont(ctx, item);
  const lines = splitLines(displayText(item));
  const widths = lines.map((l) => measureLine(ctx, l, item.tracking));
  const width = widths.reduce((a, b) => Math.max(a, b), 0);
  const lineStep = item.size * item.lineHeight;
  return { lines, widths, width, height: lines.length * lineStep, lineStep };
}

/** Where a line starts, relative to the block's horizontal centre. */
function lineStart(align: Align, blockWidth: number, lineWidth: number): number {
  if (align === "left") return -blockWidth / 2;
  if (align === "right") return blockWidth / 2 - lineWidth;
  return -lineWidth / 2;
}

function paintLine(
  ctx: Ctx2D,
  line: string,
  x: number,
  y: number,
  tracking: number,
  mode: "fill" | "stroke",
): void {
  if (line === "") return;
  if (tracking === 0) {
    if (mode === "fill") ctx.fillText(line, x, y);
    else ctx.strokeText(line, x, y);
    return;
  }
  let cx = x;
  for (const ch of glyphs(line)) {
    if (mode === "fill") ctx.fillText(ch, cx, y);
    else ctx.strokeText(ch, cx, y);
    cx += ctx.measureText(ch).width + tracking;
  }
}

/** A rounded rectangle without relying on `ctx.roundRect`, which is recent. */
export function roundRectPath(
  ctx: Ctx2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.max(0, Math.min(r, Math.min(w, h) / 2));
  ctx.beginPath();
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

export function withAlpha(hex: string, alpha: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${clamp(alpha, 0, 1)})`;
}

/**
 * Draw one text block, including its plate, shadow and outline.
 *
 * The context is assumed to be in source-pixel space already, so the caller
 * decides resolution by scaling before the call and nothing in here knows or
 * cares whether this is the preview or the file being saved.
 */
export function drawText(ctx: Ctx2D, item: TextItem, m?: TextMetrics2): void {
  const met = m ?? measureText(ctx, item);
  ctx.save();
  ctx.globalAlpha = clamp(item.opacity, 0, 1);
  ctx.translate(item.x, item.y);
  if (item.rotation) ctx.rotate((item.rotation * Math.PI) / 180);
  applyFont(ctx, item);

  if (item.plate) {
    const pad = item.platePad;
    ctx.save();
    ctx.globalAlpha = clamp(item.opacity, 0, 1) * clamp(item.plateOpacity, 0, 1);
    ctx.fillStyle = item.plateColor;
    roundRectPath(
      ctx,
      -met.width / 2 - pad,
      -met.height / 2 - pad * 0.7,
      met.width + pad * 2,
      met.height + pad * 1.4,
      Math.min(pad, item.size * 0.35),
    );
    ctx.fill();
    ctx.restore();
  }

  const top = -met.height / 2;

  // Outline first so the fill sits cleanly inside it, and let the outline —
  // not the letterform — be what casts the shadow. Stroking text centres the
  // line on the glyph edge, so the visible thickness is half the width; the
  // doubling makes the slider mean what it says.
  if (item.strokeWidth > 0) {
    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.miterLimit = 2;
    ctx.strokeStyle = item.strokeColor;
    ctx.lineWidth = item.strokeWidth * 2;
    if (item.shadow) {
      ctx.shadowColor = item.shadowColor;
      ctx.shadowBlur = item.shadowBlur;
      ctx.shadowOffsetY = item.shadowBlur * 0.3;
    }
    met.lines.forEach((line, i) => {
      paintLine(
        ctx,
        line,
        lineStart(item.align, met.width, met.widths[i]),
        top + met.lineStep * (i + 0.5),
        item.tracking,
        "stroke",
      );
    });
    ctx.restore();
  } else if (item.shadow) {
    ctx.shadowColor = item.shadowColor;
    ctx.shadowBlur = item.shadowBlur;
    ctx.shadowOffsetY = item.shadowBlur * 0.3;
  }

  ctx.fillStyle = item.color;
  met.lines.forEach((line, i) => {
    paintLine(
      ctx,
      line,
      lineStart(item.align, met.width, met.widths[i]),
      top + met.lineStep * (i + 0.5),
      item.tracking,
      "fill",
    );
  });

  ctx.restore();
}

/* ------------------------------------------------------------ hit tests ---- */

/** Undo an item's rotation so a point can be tested against an upright box. */
export function toLocal(px: number, py: number, cx: number, cy: number, rotation: number): Pt {
  const dx = px - cx;
  const dy = py - cy;
  if (!rotation) return { x: dx, y: dy };
  const a = (-rotation * Math.PI) / 180;
  return { x: dx * Math.cos(a) - dy * Math.sin(a), y: dx * Math.sin(a) + dy * Math.cos(a) };
}

/** Guards against a zero-width block being impossible to grab. */
function met(v: number): number {
  return Math.max(v, 4);
}

export function hitText(item: TextItem, m: TextMetrics2, px: number, py: number): boolean {
  const p = toLocal(px, py, item.x, item.y, item.rotation);
  const padX = (item.plate ? item.platePad : 0) + item.strokeWidth + item.size * 0.15;
  const padY = (item.plate ? item.platePad * 0.7 : 0) + item.strokeWidth + item.size * 0.1;
  return (
    Math.abs(p.x) <= met(m.width) / 2 + padX && Math.abs(p.y) <= met(m.height) / 2 + padY
  );
}

/** The four corners of an item's box, in source pixels — for the selection ring. */
export function textCorners(item: TextItem, m: TextMetrics2): Pt[] {
  const padX = (item.plate ? item.platePad : 0) + item.strokeWidth;
  const padY = (item.plate ? item.platePad * 0.7 : 0) + item.strokeWidth;
  const hw = met(m.width) / 2 + padX;
  const hh = met(m.height) / 2 + padY;
  const a = (item.rotation * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  return [
    [-hw, -hh],
    [hw, -hh],
    [hw, hh],
    [-hw, hh],
  ].map(([dx, dy]) => ({
    x: item.x + dx * cos - dy * sin,
    y: item.y + dx * sin + dy * cos,
  }));
}

/** Dashed outline around a selected item. `line` is in source pixels. */
export function strokePolygon(ctx: Ctx2D, pts: Pt[], color: string, line: number, dash: boolean): void {
  if (pts.length === 0) return;
  ctx.save();
  ctx.lineWidth = line;
  ctx.strokeStyle = color;
  ctx.setLineDash(dash ? [line * 4, line * 3] : []);
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.closePath();
  ctx.stroke();
  ctx.restore();
}
