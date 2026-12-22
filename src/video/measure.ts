/**
 * Shared text measurement and line drawing for the video editor.
 *
 * The non-obvious decision: measuring and drawing live in the *same* file and
 * share one `TextStyle` handle. A selection box that is two pixels wider than
 * the glyphs it surrounds is the thing that makes a text tool feel cheap, and
 * the only reliable way to avoid it is to guarantee that whatever measured the
 * line is also what placed it. So `measureLineWidth` and `drawLine` both take
 * the handle returned by `applyTextStyle`, and both agree about the one thing
 * engines disagree on: whether `ctx.letterSpacing` adds a gap after the final
 * glyph. We probe for that once per style rather than trusting the spec.
 *
 * Everything here takes pixels. Callers hold the normalised-to-frame values
 * from `types.ts` and multiply before they get here.
 */

export type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** What `layoutText` needs to know. Sizes are in output pixels. */
export type TextOpts = {
  /** Height of one em, in pixels. */
  fontSize: number;
  family: string;
  weight: number;
  italic?: boolean;
  /** Multiple of `fontSize`. 1.2 is a sane body default. */
  lineHeight: number;
  /** In em, like CSS. 0 is normal. */
  letterSpacing?: number;
  /** Wrap width in pixels. Omit (or pass Infinity) to wrap on "\n" only. */
  maxWidth?: number;
};

export type TextLayout = {
  lines: string[];
  /** Width of the widest line, in pixels — ink extent, no trailing spacing. */
  width: number;
  /** `lines.length * lineHeight`, in pixels. */
  height: number;
  /** One line's advance, in pixels. */
  lineHeight: number;
};

/**
 * A style that has been applied to a context. Pass it back to
 * `measureLineWidth` / `drawLine` so they agree with each other.
 */
export type TextStyle = {
  font: string;
  spacingPx: number;
  /** True when the engine applied the spacing itself. */
  native: boolean;
  /** True when native spacing also adds a gap after the last glyph. */
  trails: boolean;
};

type SpacingCapable = { letterSpacing?: string };

export function fontString(o: {
  fontSize: number;
  family: string;
  weight: number;
  italic?: boolean;
}): string {
  const size = Math.max(1, o.fontSize);
  return `${o.italic ? "italic " : ""}${Math.round(o.weight) || 400} ${size}px ${o.family}`;
}

/**
 * Sets `ctx.font` (and `ctx.letterSpacing` where the engine has it) and hands
 * back the handle the measure/draw pair needs.
 */
export function applyTextStyle(ctx: Ctx2D, o: TextOpts): TextStyle {
  const font = fontString(o);
  ctx.font = font;
  const spacingPx = (o.letterSpacing ?? 0) * Math.max(1, o.fontSize);

  const cap = ctx as unknown as SpacingCapable;
  const native = typeof cap.letterSpacing === "string";
  if (!native || spacingPx === 0) {
    if (native) cap.letterSpacing = "0px";
    return { font, spacingPx, native: false, trails: false };
  }

  cap.letterSpacing = "0px";
  const bare = ctx.measureText("nnnn").width;
  cap.letterSpacing = `${spacingPx.toFixed(3)}px`;
  const spaced = ctx.measureText("nnnn").width;
  // Four glyphs: three gaps between them, plus maybe one after the last.
  const added = spaced - bare;
  const trails = added > spacingPx * 3.5;
  return { font, spacingPx, native: true, trails };
}

/** Width of one line of text as it will actually be painted, in pixels. */
export function measureLineWidth(ctx: Ctx2D, line: string, st: TextStyle): number {
  if (!line) return 0;
  if (st.native) {
    const w = ctx.measureText(line).width;
    return Math.max(0, st.trails ? w - st.spacingPx : w);
  }
  if (st.spacingPx === 0) return ctx.measureText(line).width;
  let w = 0;
  for (const ch of line) w += ctx.measureText(ch).width + st.spacingPx;
  return Math.max(0, w - st.spacingPx);
}

/**
 * Paints one line with its left edge at `x` and its baseline-ish centre at `y`
 * (the caller sets `textBaseline`). Always left-aligned internally: the caller
 * positions the line, so fill and stroke land on identical glyph origins.
 *
 * `limit` draws only the first N characters — the typewriter reveal.
 */
export function drawLine(
  ctx: Ctx2D,
  line: string,
  x: number,
  y: number,
  st: TextStyle,
  mode: "fill" | "stroke",
  limit = Infinity,
): void {
  if (!line) return;
  const text = limit >= line.length ? line : Array.from(line).slice(0, Math.max(0, limit)).join("");
  if (!text) return;
  const prevAlign = ctx.textAlign;
  ctx.textAlign = "left";
  if (st.native || st.spacingPx === 0) {
    if (mode === "fill") ctx.fillText(text, x, y);
    else ctx.strokeText(text, x, y);
  } else {
    let cx = x;
    for (const ch of text) {
      if (mode === "fill") ctx.fillText(ch, cx, y);
      else ctx.strokeText(ch, cx, y);
      cx += ctx.measureText(ch).width + st.spacingPx;
    }
  }
  ctx.textAlign = prevAlign;
}

/**
 * Wraps `text` to `opts.maxWidth` and reports the box it will occupy. Honours
 * explicit newlines; a word longer than the box is broken by character rather
 * than allowed to overflow.
 *
 * Leaves the context's font and letter spacing set to `opts`, because every
 * caller draws immediately afterwards.
 */
export function layoutText(ctx: Ctx2D, text: string, opts: TextOpts): TextLayout {
  const st = applyTextStyle(ctx, opts);
  const lineHeight = Math.max(1, opts.fontSize) * (opts.lineHeight > 0 ? opts.lineHeight : 1.2);
  const max = opts.maxWidth && opts.maxWidth > 0 ? opts.maxWidth : Infinity;

  const lines: string[] = [];
  for (const paragraph of (text.length ? text : "").split("\n")) {
    if (!paragraph) {
      lines.push("");
      continue;
    }
    if (max === Infinity) {
      lines.push(paragraph);
      continue;
    }
    let current = "";
    for (const token of paragraph.split(/(\s+)/)) {
      if (!token) continue;
      if (/^\s+$/.test(token)) {
        // A run of spaces joins the line it follows; a leading one is dropped.
        if (current) current += token;
        continue;
      }
      if (!current) current = token;
      else if (measureLineWidth(ctx, current + token, st) <= max) current += token;
      else {
        lines.push(current.trimEnd());
        current = token;
      }
      // Only ever reachable for a single word wider than the box.
      while (measureLineWidth(ctx, current, st) > max) {
        const chars = Array.from(current);
        if (chars.length < 2) break;
        let cut = 1;
        while (cut < chars.length - 1 && measureLineWidth(ctx, chars.slice(0, cut + 1).join(""), st) <= max) cut++;
        lines.push(chars.slice(0, cut).join(""));
        current = chars.slice(cut).join("");
      }
    }
    lines.push(current.trimEnd());
  }
  if (!lines.length) lines.push("");

  let width = 0;
  for (const l of lines) width = Math.max(width, measureLineWidth(ctx, l, st));
  return { lines, width, height: lines.length * lineHeight, lineHeight };
}

/**
 * Largest font size (in pixels) at which `text` still fits inside `boxW` ×
 * `boxH`. Binary search, because the relationship is not linear once wrapping
 * starts changing the line count.
 */
export function fitTextToBox(
  ctx: Ctx2D,
  text: string,
  boxW: number,
  boxH: number,
  opts: Omit<TextOpts, "fontSize" | "maxWidth">,
): number {
  if (boxW <= 0 || boxH <= 0 || !text.trim()) return 1;
  const fits = (size: number) => {
    const l = layoutText(ctx, text, { ...opts, fontSize: size, maxWidth: boxW });
    return l.width <= boxW + 0.5 && l.height <= boxH + 0.5;
  };
  let lo = 1;
  let hi = Math.max(2, boxH);
  if (fits(hi)) return hi;
  // 18 halvings puts us well inside a tenth of a pixel for any sane box.
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) lo = mid;
    else hi = mid;
  }
  return Math.max(1, lo);
}

/* ---------------------------------------------------------------------------
   Fonts

   There is no network, so there are no webfonts. These are the families that
   are already on a Mac, a Windows box or a Linux desktop, each written as a
   stack that lands somewhere reasonable on all three.
--------------------------------------------------------------------------- */

export type SafeFont = { id: string; name: string; stack: string; display: boolean };

export const SAFE_FONTS: SafeFont[] = [
  { id: "ui", name: "System Sans", stack: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif", display: false },
  { id: "helvetica", name: "Helvetica / Arial", stack: "Helvetica, Arial, sans-serif", display: false },
  { id: "verdana", name: "Verdana", stack: "Verdana, Geneva, sans-serif", display: false },
  { id: "tahoma", name: "Tahoma", stack: "Tahoma, 'DejaVu Sans', sans-serif", display: false },
  { id: "trebuchet", name: "Trebuchet MS", stack: "'Trebuchet MS', 'Lucida Grande', sans-serif", display: false },
  { id: "avenir", name: "Avenir Next", stack: "'Avenir Next', Avenir, 'Segoe UI', sans-serif", display: false },
  { id: "futura", name: "Futura", stack: "Futura, 'Century Gothic', 'URW Gothic', sans-serif", display: true },
  { id: "impact", name: "Impact", stack: "Impact, 'Haettenschweiler', 'Arial Narrow Bold', sans-serif", display: true },
  { id: "georgia", name: "Georgia", stack: "Georgia, 'Times New Roman', serif", display: false },
  { id: "times", name: "Times", stack: "'Times New Roman', Times, serif", display: false },
  { id: "palatino", name: "Palatino", stack: "Palatino, 'Palatino Linotype', 'Book Antiqua', serif", display: false },
  { id: "didot", name: "Didot", stack: "Didot, 'Bodoni MT', 'Playfair Display', Georgia, serif", display: true },
  { id: "courier", name: "Courier New", stack: "'Courier New', Courier, monospace", display: false },
  { id: "mono", name: "System Mono", stack: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace", display: false },
  { id: "comic", name: "Comic Sans MS", stack: "'Comic Sans MS', 'Chalkboard SE', cursive", display: true },
];

export function fontStackFor(id: string): string {
  return SAFE_FONTS.find((f) => f.id === id)?.stack ?? id;
}

const loadedFonts = new Set<string>();

/** Families registered from a local file this session, for the font picker. */
export function localFonts(): string[] {
  return [...loadedFonts];
}

/**
 * Registers a font file the user picked off their own disk. Returns the family
 * name to put in a `family` field, or null when the file is not a usable font
 * (or the engine has no `FontFace` — a worker, say).
 */
export async function loadLocalFont(file: File): Promise<string | null> {
  const g = globalThis as unknown as {
    FontFace?: typeof FontFace;
    document?: { fonts?: { add(f: FontFace): void } };
  };
  if (!g.FontFace || !g.document?.fonts) return null;

  const base = file.name.replace(/\.[a-z0-9]+$/i, "").replace(/[^\w\s-]/g, " ").trim();
  let family = base || "Custom Font";
  let n = 2;
  while (loadedFonts.has(family)) family = `${base} ${n++}`;

  try {
    const bytes = await file.arrayBuffer();
    const face = new g.FontFace(family, bytes);
    await face.load();
    g.document.fonts.add(face);
    loadedFonts.add(family);
    return family;
  } catch {
    // A corrupt or unsupported file is a normal thing for a user to pick.
    return null;
  }
}

/* ---------------------------------------------------------------------------
   A measuring context for code that has no canvas of its own (hit testing,
   bounding boxes for drag handles). 1×1, never painted.
--------------------------------------------------------------------------- */

let shared: Ctx2D | null = null;

export function measuringContext(): Ctx2D | null {
  if (shared) return shared;
  const g = globalThis as unknown as {
    OffscreenCanvas?: new (w: number, h: number) => OffscreenCanvas;
    document?: { createElement(tag: string): HTMLCanvasElement };
  };
  if (g.OffscreenCanvas) {
    const c = new g.OffscreenCanvas(1, 1);
    shared = c.getContext("2d");
  } else if (g.document) {
    const c = g.document.createElement("canvas");
    c.width = 1;
    c.height = 1;
    shared = c.getContext("2d");
  }
  return shared;
}
