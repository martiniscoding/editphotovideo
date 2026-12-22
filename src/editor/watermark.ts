/**
 * Watermark compositing.
 *
 * Kept apart from the page component because the arithmetic is the only hard
 * part: everything is expressed as a percentage of the image's width so that
 * one setting looks the same on a 600 px thumbnail and a 6000 px raw export,
 * and because the tiled mode has to cover a rotated plane, which is easy to get
 * subtly wrong and worth being able to read in one screen.
 *
 * Nothing here touches the DOM beyond a canvas, so it runs the same for the
 * live preview and for a batch export.
 */

export type Anchor =
  | "tl" | "tc" | "tr"
  | "ml" | "mc" | "mr"
  | "bl" | "bc" | "br";

export const ANCHORS: ReadonlyArray<{ id: Anchor; label: string }> = [
  { id: "tl", label: "Top left" },
  { id: "tc", label: "Top" },
  { id: "tr", label: "Top right" },
  { id: "ml", label: "Left" },
  { id: "mc", label: "Centre" },
  { id: "mr", label: "Right" },
  { id: "bl", label: "Bottom left" },
  { id: "bc", label: "Bottom" },
  { id: "br", label: "Bottom right" },
];

export type FontKey = "sans" | "serif" | "mono" | "condensed";

export const FONTS: ReadonlyArray<{ id: FontKey; label: string; stack: string }> = [
  { id: "sans", label: "Sans", stack: "system-ui, -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif" },
  { id: "serif", label: "Serif", stack: "Georgia, 'Times New Roman', Times, serif" },
  { id: "mono", label: "Mono", stack: "ui-monospace, Menlo, Consolas, 'Courier New', monospace" },
  { id: "condensed", label: "Condensed", stack: "'Arial Narrow', 'Helvetica Neue', Impact, sans-serif" },
];

export type WatermarkSpec = {
  kind: "text" | "logo";
  /** Text mode. A blank string draws nothing rather than an empty box. */
  text: string;
  font: FontKey;
  bold: boolean;
  /** Cap height as a percentage of the image's width, so it scales with the photo. */
  sizePct: number;
  color: string;
  /** Draw a contrasting outline so the mark survives a busy photo. */
  outline: boolean;
  outlineColor: string;
  /** Logo mode: width as a percentage of the image's width. */
  logoWidthPct: number;
  /** 0–1. */
  opacity: number;
  /** Degrees, clockwise. */
  rotation: number;
  layout: "single" | "tile";
  anchor: Anchor;
  /** Gap from the edge, as a percentage of the image's shorter side. */
  marginPct: number;
  /** Space between tiles, as a percentage of the image's width. */
  tileGapPct: number;
};

export const DEFAULT_SPEC: WatermarkSpec = {
  kind: "text",
  text: "© your name",
  font: "sans",
  bold: true,
  sizePct: 6,
  color: "#ffffff",
  outline: true,
  outlineColor: "#000000",
  logoWidthPct: 20,
  opacity: 0.55,
  rotation: 0,
  layout: "single",
  anchor: "br",
  marginPct: 4,
  tileGapPct: 14,
};

export function fontStack(key: FontKey): string {
  return (FONTS.find((f) => f.id === key) ?? FONTS[0]).stack;
}

function clamp(n: number, lo: number, hi: number): number {
  return n < lo ? lo : n > hi ? hi : n;
}

/** Anything we can both draw and measure. */
export type LogoSource = HTMLCanvasElement | ImageBitmap | HTMLImageElement;

/** One stamp: its unrotated size, and how to paint it around its own centre. */
type Stamp = {
  w: number;
  h: number;
  paint: (ctx: CanvasRenderingContext2D) => void;
};

function cssFont(spec: WatermarkSpec, px: number): string {
  return `${spec.bold ? "700 " : "400 "}${px}px ${fontStack(spec.font)}`;
}

function buildStamp(
  ctx: CanvasRenderingContext2D,
  imgW: number,
  spec: WatermarkSpec,
  logo: LogoSource | null,
): Stamp | null {
  if (spec.kind === "logo") {
    if (!logo || !logo.width || !logo.height) return null;
    const w = Math.max(1, (imgW * clamp(spec.logoWidthPct, 0.5, 100)) / 100);
    const h = (w * logo.height) / logo.width;
    return {
      w,
      h,
      paint: (c) => c.drawImage(logo, -w / 2, -h / 2, w, h),
    };
  }

  const text = spec.text;
  if (!text.trim()) return null;

  const px = Math.max(1, (imgW * clamp(spec.sizePct, 0.2, 60)) / 100);
  ctx.save();
  ctx.font = cssFont(spec, px);
  const m = ctx.measureText(text);
  // actualBoundingBox* is the only honest height; the fallbacks are for the
  // rare engine that reports zero rather than a number.
  const ascent = m.actualBoundingBoxAscent || px * 0.78;
  const descent = m.actualBoundingBoxDescent || px * 0.22;
  ctx.restore();

  const w = Math.max(1, m.width);
  const h = Math.max(1, ascent + descent);

  return {
    w,
    h,
    paint: (c) => {
      c.font = cssFont(spec, px);
      c.textAlign = "center";
      c.textBaseline = "middle";
      if (spec.outline) {
        c.lineWidth = Math.max(1, px * 0.1);
        c.lineJoin = "round";
        c.miterLimit = 2;
        c.strokeStyle = spec.outlineColor;
        c.strokeText(text, 0, 0);
      }
      c.fillStyle = spec.color;
      c.fillText(text, 0, 0);
    },
  };
}

/** The axis-aligned box a w×h rectangle needs once it is turned by `rad`. */
export function rotatedBounds(w: number, h: number, rad: number): { w: number; h: number } {
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));
  return { w: w * c + h * s, h: w * s + h * c };
}

/**
 * Where the centre of a boxW×boxH mark goes for a given anchor. The box is the
 * *rotated* footprint, so a mark turned 30° still clears the margin instead of
 * poking off the edge.
 */
export function anchorCentre(
  anchor: Anchor,
  imgW: number,
  imgH: number,
  boxW: number,
  boxH: number,
  margin: number,
): { x: number; y: number } {
  const left = margin + boxW / 2;
  const right = imgW - margin - boxW / 2;
  const top = margin + boxH / 2;
  const bottom = imgH - margin - boxH / 2;

  // A mark wider than the photo would otherwise land outside it; centring is
  // the least surprising answer.
  const x =
    anchor[1] === "l" ? (left <= right ? left : imgW / 2)
    : anchor[1] === "r" ? (right >= left ? right : imgW / 2)
    : imgW / 2;
  const y =
    anchor[0] === "t" ? (top <= bottom ? top : imgH / 2)
    : anchor[0] === "b" ? (bottom >= top ? bottom : imgH / 2)
    : imgH / 2;

  return { x, y };
}

/**
 * Paint the watermark over a context that already holds the photo.
 * `imgW`/`imgH` are the photo's pixel dimensions.
 */
export function drawWatermark(
  ctx: CanvasRenderingContext2D,
  imgW: number,
  imgH: number,
  spec: WatermarkSpec,
  logo: LogoSource | null = null,
): boolean {
  const stamp = buildStamp(ctx, imgW, spec, logo);
  if (!stamp) return false;

  const rad = (spec.rotation * Math.PI) / 180;

  ctx.save();
  ctx.globalAlpha = clamp(spec.opacity, 0, 1);

  if (spec.layout === "tile") {
    const gap = Math.max(2, (imgW * clamp(spec.tileGapPct, 0, 100)) / 100);
    const stepX = stamp.w + gap;
    const stepY = stamp.h + gap * 0.75;

    // Tiling happens in the rotated frame, so the grid has to be big enough to
    // still cover the photo's corners once it is turned: the diagonal does it
    // for any angle.
    const reach = Math.hypot(imgW, imgH) / 2;
    const cols = Math.ceil(reach / stepX) + 1;
    const rows = Math.ceil(reach / stepY) + 1;

    ctx.translate(imgW / 2, imgH / 2);
    ctx.rotate(rad);

    for (let r = -rows; r <= rows; r++) {
      // Brick-stagger every other row: a square grid reads as a pattern you can
      // crop between, a staggered one does not.
      const offset = r % 2 === 0 ? 0 : stepX / 2;
      for (let c = -cols; c <= cols + 1; c++) {
        ctx.save();
        ctx.translate(c * stepX + offset, r * stepY);
        stamp.paint(ctx);
        ctx.restore();
      }
    }
    ctx.restore();
    return true;
  }

  const box = rotatedBounds(stamp.w, stamp.h, rad);
  const margin = (Math.min(imgW, imgH) * clamp(spec.marginPct, 0, 45)) / 100;
  const { x, y } = anchorCentre(spec.anchor, imgW, imgH, box.w, box.h, margin);

  ctx.translate(x, y);
  ctx.rotate(rad);
  stamp.paint(ctx);
  ctx.restore();
  return true;
}

/**
 * Photo in, watermarked canvas out. The source is left untouched so a preview
 * can be redrawn from it as sliders move.
 */
export function watermarked(
  src: HTMLCanvasElement | ImageBitmap,
  spec: WatermarkSpec,
  logo: LogoSource | null = null,
): HTMLCanvasElement {
  const out = document.createElement("canvas");
  out.width = src.width;
  out.height = src.height;
  const ctx = out.getContext("2d");
  if (!ctx) throw new Error("This browser would not give us a canvas to draw on.");
  ctx.drawImage(src, 0, 0);
  drawWatermark(ctx, out.width, out.height, spec, logo);
  return out;
}
