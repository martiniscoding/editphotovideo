/**
 * Colour picking and palette extraction.
 *
 * Two jobs, one module. The first is converting a single colour between the
 * notations people actually paste somewhere: hex, rgb(), hsl(), CMYK, plus a
 * human-readable name and the black-or-white ink that stays legible on top of
 * it. The second is pulling the dominant colours out of a photo.
 *
 * The quantiser is median cut, hand-written, no dependencies. Naive bucketing
 * (chop RGB into a fixed grid, count hits) is quicker to write but gives
 * muddy, unrepresentative palettes: it reports whatever cell happens to be
 * crowded rather than the colours a person would point at. Median cut splits
 * the colours that are actually in the image along their widest axis, so a
 * photo of a sunset returns the sunset.
 *
 * Everything here is pure except `paletteToImage`, which needs a canvas.
 */

export type Rgb = { r: number; g: number; b: number };

/** One entry of an extracted palette. `share` is the 0..1 fraction of sampled pixels. */
export type Swatch = { rgb: Rgb; hex: string; share: number };

function clamp255(v: number): number {
  /* Rounding before clamping would let 255.6 escape as 256. */
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/* ---------------------------------------------------------------------------
   Notation
--------------------------------------------------------------------------- */

export function toHex(c: Rgb): string {
  const n = (clamp255(c.r) << 16) | (clamp255(c.g) << 8) | clamp255(c.b);
  return "#" + n.toString(16).padStart(6, "0");
}

export function toRgbString(c: Rgb): string {
  return `rgb(${clamp255(c.r)} ${clamp255(c.g)} ${clamp255(c.b)})`;
}

export function toHsl(c: Rgb): { h: number; s: number; l: number } {
  const r = clamp255(c.r) / 255;
  const g = clamp255(c.g) / 255;
  const b = clamp255(c.b) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;

  if (d === 0) return { h: 0, s: 0, l: Math.round(l * 100) };

  const s = d / (1 - Math.abs(2 * l - 1));
  let h: number;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  if (h < 0) h += 360;

  /* Rounded for display. The round trip through `hslToRgb` is within 1/255,
     which is the most 8-bit channels can promise anyway. */
  return { h: Math.round(h), s: Math.round(s * 100), l: Math.round(l * 100) };
}

export function toHslString(c: Rgb): string {
  const { h, s, l } = toHsl(c);
  return `hsl(${h} ${s}% ${l}%)`;
}

/** The inverse of `toHsl`, for anyone feeding an HSL slider back into a swatch. */
export function hslToRgb(h: number, s: number, l: number): Rgb {
  const hh = ((h % 360) + 360) % 360;
  const ss = Math.min(100, Math.max(0, s)) / 100;
  const ll = Math.min(100, Math.max(0, l)) / 100;

  const cc = (1 - Math.abs(2 * ll - 1)) * ss;
  const x = cc * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = ll - cc / 2;

  let r = 0;
  let g = 0;
  let b = 0;
  if (hh < 60) [r, g, b] = [cc, x, 0];
  else if (hh < 120) [r, g, b] = [x, cc, 0];
  else if (hh < 180) [r, g, b] = [0, cc, x];
  else if (hh < 240) [r, g, b] = [0, x, cc];
  else if (hh < 300) [r, g, b] = [x, 0, cc];
  else [r, g, b] = [cc, 0, x];

  return { r: clamp255((r + m) * 255), g: clamp255((g + m) * 255), b: clamp255((b + m) * 255) };
}

/**
 * Naive CMYK, the same conversion every "colour code" page on the web uses.
 * It is not a real ink profile — see the caveat at the foot of this file.
 */
export function toCmyk(c: Rgb): { c: number; m: number; y: number; k: number } {
  const r = clamp255(c.r) / 255;
  const g = clamp255(c.g) / 255;
  const b = clamp255(c.b) / 255;
  const k = 1 - Math.max(r, g, b);
  if (k >= 1) return { c: 0, m: 0, y: 0, k: 100 };
  return {
    c: Math.round(((1 - r - k) / (1 - k)) * 100),
    m: Math.round(((1 - g - k) / (1 - k)) * 100),
    y: Math.round(((1 - b - k) / (1 - k)) * 100),
    k: Math.round(k * 100),
  };
}

/** Accepts `#abc`, `#aabbcc`, `#aabbccff` and the same without the hash. */
export function parseHex(hex: string): Rgb | null {
  let s = hex.trim().toLowerCase();
  if (s.startsWith("#")) s = s.slice(1);
  if (!/^[0-9a-f]+$/.test(s)) return null;

  if (s.length === 3 || s.length === 4) {
    /* Shorthand doubles each digit: #abc is #aabbcc, not #0a0b0c. */
    s = s
      .slice(0, 3)
      .split("")
      .map((ch) => ch + ch)
      .join("");
  } else if (s.length === 8) {
    s = s.slice(0, 6); // alpha is dropped; a Swatch has no alpha
  } else if (s.length !== 6) {
    return null;
  }

  const n = parseInt(s, 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/* ---------------------------------------------------------------------------
   Lightness and contrast

   Two different questions, so two different functions. `luminance` answers
   "does this look light or dark?" with the cheap weighted sum, which is good
   enough to drive a UI. `contrastRatio` has to match what an accessibility
   checker will say, so it uses the real WCAG formula over linearised sRGB.
--------------------------------------------------------------------------- */

/** Perceived lightness, 0..1. Fast, approximate, fine for picking ink. */
export function luminance(c: Rgb): number {
  return (0.299 * clamp255(c.r) + 0.587 * clamp255(c.g) + 0.114 * clamp255(c.b)) / 255;
}

function channelToLinear(v: number): number {
  const s = clamp255(v) / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

/** WCAG relative luminance, 0..1. Not the same number as `luminance`. */
export function relativeLuminance(c: Rgb): number {
  return (
    0.2126 * channelToLinear(c.r) + 0.7152 * channelToLinear(c.g) + 0.0722 * channelToLinear(c.b)
  );
}

/** WCAG 2.x contrast ratio, 1..21. Order of the arguments does not matter. */
export function contrastRatio(a: Rgb, b: Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

const BLACK: Rgb = { r: 0, g: 0, b: 0 };
const WHITE: Rgb = { r: 255, g: 255, b: 255 };

/** Whichever of black or white is more readable on `bg`, by real contrast. */
export function readableInk(bg: Rgb): "#000000" | "#ffffff" {
  return contrastRatio(bg, BLACK) >= contrastRatio(bg, WHITE) ? "#000000" : "#ffffff";
}

/* ---------------------------------------------------------------------------
   Lab

   Used for naming and nothing else. Distance in RGB is not distance to the
   eye: #0000ff and #000080 are far apart numerically but read as "two blues",
   while a small step across green changes the name entirely. Lab is close
   enough to uniform that nearest-neighbour naming stops being embarrassing.
--------------------------------------------------------------------------- */

type Lab = { L: number; a: number; b: number };

function rgbToLab(c: Rgb): Lab {
  const r = channelToLinear(c.r);
  const g = channelToLinear(c.g);
  const b = channelToLinear(c.b);

  /* sRGB -> XYZ (D65), then normalised by the D65 white point. */
  const x = (r * 0.4124564 + g * 0.3575761 + b * 0.1804375) / 0.95047;
  const y = r * 0.2126729 + g * 0.7151522 + b * 0.072175;
  const z = (r * 0.0193339 + g * 0.119192 + b * 0.9503041) / 1.08883;

  const f = (t: number): number =>
    t > 0.008856451679035631 ? Math.cbrt(t) : 7.787037037037035 * t + 16 / 116;

  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return { L: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
}

/** CIE76 difference. Crude next to CIEDE2000 but monotonic enough to rank names. */
export function colorDistance(a: Rgb, b: Rgb): number {
  const la = rgbToLab(a);
  const lb = rgbToLab(b);
  const dL = la.L - lb.L;
  const da = la.a - lb.a;
  const db = la.b - lb.b;
  return Math.sqrt(dL * dL + da * da + db * db);
}

/* ---------------------------------------------------------------------------
   Names

   The CSS named colours, minus the pure synonyms (aqua/cyan, grey spellings)
   so a lookup never has to arbitrarily choose between two names for one hex.
--------------------------------------------------------------------------- */

const NAMES: ReadonlyArray<readonly [string, number]> = [
  ["black", 0x000000],
  ["white", 0xffffff],
  ["red", 0xff0000],
  ["lime", 0x00ff00],
  ["blue", 0x0000ff],
  ["yellow", 0xffff00],
  ["cyan", 0x00ffff],
  ["magenta", 0xff00ff],
  ["silver", 0xc0c0c0],
  ["gray", 0x808080],
  ["maroon", 0x800000],
  ["olive", 0x808000],
  ["green", 0x008000],
  ["purple", 0x800080],
  ["teal", 0x008080],
  ["navy", 0x000080],
  ["alice blue", 0xf0f8ff],
  ["antique white", 0xfaebd7],
  ["aquamarine", 0x7fffd4],
  ["azure", 0xf0ffff],
  ["beige", 0xf5f5dc],
  ["bisque", 0xffe4c4],
  ["blanched almond", 0xffebcd],
  ["blue violet", 0x8a2be2],
  ["brown", 0xa52a2a],
  ["burlywood", 0xdeb887],
  ["cadet blue", 0x5f9ea0],
  ["chartreuse", 0x7fff00],
  ["chocolate", 0xd2691e],
  ["coral", 0xff7f50],
  ["cornflower blue", 0x6495ed],
  ["cornsilk", 0xfff8dc],
  ["crimson", 0xdc143c],
  ["dark blue", 0x00008b],
  ["dark cyan", 0x008b8b],
  ["dark goldenrod", 0xb8860b],
  ["dark gray", 0xa9a9a9],
  ["dark green", 0x006400],
  ["dark khaki", 0xbdb76b],
  ["dark magenta", 0x8b008b],
  ["dark olive green", 0x556b2f],
  ["dark orange", 0xff8c00],
  ["dark orchid", 0x9932cc],
  ["dark red", 0x8b0000],
  ["dark salmon", 0xe9967a],
  ["dark sea green", 0x8fbc8f],
  ["dark slate blue", 0x483d8b],
  ["dark slate gray", 0x2f4f4f],
  ["dark turquoise", 0x00ced1],
  ["dark violet", 0x9400d3],
  ["deep pink", 0xff1493],
  ["deep sky blue", 0x00bfff],
  ["dim gray", 0x696969],
  ["dodger blue", 0x1e90ff],
  ["firebrick", 0xb22222],
  ["floral white", 0xfffaf0],
  ["forest green", 0x228b22],
  ["gainsboro", 0xdcdcdc],
  ["ghost white", 0xf8f8ff],
  ["gold", 0xffd700],
  ["goldenrod", 0xdaa520],
  ["green yellow", 0xadff2f],
  ["honeydew", 0xf0fff0],
  ["hot pink", 0xff69b4],
  ["indian red", 0xcd5c5c],
  ["indigo", 0x4b0082],
  ["ivory", 0xfffff0],
  ["khaki", 0xf0e68c],
  ["lavender", 0xe6e6fa],
  ["lavender blush", 0xfff0f5],
  ["lawn green", 0x7cfc00],
  ["lemon chiffon", 0xfffacd],
  ["light blue", 0xadd8e6],
  ["light coral", 0xf08080],
  ["light cyan", 0xe0ffff],
  ["light goldenrod", 0xfafad2],
  ["light gray", 0xd3d3d3],
  ["light green", 0x90ee90],
  ["light pink", 0xffb6c1],
  ["light salmon", 0xffa07a],
  ["light sea green", 0x20b2aa],
  ["light sky blue", 0x87cefa],
  ["light slate gray", 0x778899],
  ["light steel blue", 0xb0c4de],
  ["light yellow", 0xffffe0],
  ["lime green", 0x32cd32],
  ["linen", 0xfaf0e6],
  ["medium aquamarine", 0x66cdaa],
  ["medium blue", 0x0000cd],
  ["medium orchid", 0xba55d3],
  ["medium purple", 0x9370db],
  ["medium sea green", 0x3cb371],
  ["medium slate blue", 0x7b68ee],
  ["medium spring green", 0x00fa9a],
  ["medium turquoise", 0x48d1cc],
  ["medium violet red", 0xc71585],
  ["midnight blue", 0x191970],
  ["mint cream", 0xf5fffa],
  ["misty rose", 0xffe4e1],
  ["moccasin", 0xffe4b5],
  ["navajo white", 0xffdead],
  ["old lace", 0xfdf5e6],
  ["olive drab", 0x6b8e23],
  ["orange", 0xffa500],
  ["orange red", 0xff4500],
  ["orchid", 0xda70d6],
  ["pale goldenrod", 0xeee8aa],
  ["pale green", 0x98fb98],
  ["pale turquoise", 0xafeeee],
  ["pale violet red", 0xdb7093],
  ["papaya whip", 0xffefd5],
  ["peach puff", 0xffdab9],
  ["peru", 0xcd853f],
  ["pink", 0xffc0cb],
  ["plum", 0xdda0dd],
  ["powder blue", 0xb0e0e6],
  ["rebecca purple", 0x663399],
  ["rosy brown", 0xbc8f8f],
  ["royal blue", 0x4169e1],
  ["saddle brown", 0x8b4513],
  ["salmon", 0xfa8072],
  ["sandy brown", 0xf4a460],
  ["sea green", 0x2e8b57],
  ["seashell", 0xfff5ee],
  ["sienna", 0xa0522d],
  ["sky blue", 0x87ceeb],
  ["slate blue", 0x6a5acd],
  ["slate gray", 0x708090],
  ["snow", 0xfffafa],
  ["spring green", 0x00ff7f],
  ["steel blue", 0x4682b4],
  ["tan", 0xd2b48c],
  ["thistle", 0xd8bfd8],
  ["tomato", 0xff6347],
  ["turquoise", 0x40e0d0],
  ["violet", 0xee82ee],
  ["wheat", 0xf5deb3],
  ["white smoke", 0xf5f5f5],
  ["yellow green", 0x9acd32],
];

/* Lab is the expensive part of naming, and the table never changes, so
   convert it once on first use rather than on every pixel the cursor crosses. */
let namedLab: ReadonlyArray<{ name: string; lab: Lab }> | null = null;

function namedLabTable(): ReadonlyArray<{ name: string; lab: Lab }> {
  if (!namedLab) {
    namedLab = NAMES.map(([name, hex]) => ({
      name,
      lab: rgbToLab({ r: (hex >> 16) & 255, g: (hex >> 8) & 255, b: hex & 255 }),
    }));
  }
  return namedLab;
}

/** The closest human-readable colour name, by Lab distance. */
export function nearestName(c: Rgb): string {
  const target = rgbToLab(c);
  const table = namedLabTable();
  let best = table[0].name;
  let bestD = Infinity;
  for (const entry of table) {
    const dL = target.L - entry.lab.L;
    const da = target.a - entry.lab.a;
    const db = target.b - entry.lab.b;
    const d = dL * dL + da * da + db * db; // squared: the ranking is identical
    if (d < bestD) {
      bestD = d;
      best = entry.name;
    }
  }
  return best;
}

/* ---------------------------------------------------------------------------
   Picking
--------------------------------------------------------------------------- */

/** Reads one pixel. Returns null when the coordinates fall outside the image. */
export function pickPixel(data: ImageData, x: number, y: number): Rgb | null {
  const px = Math.floor(x);
  const py = Math.floor(y);
  if (px < 0 || py < 0 || px >= data.width || py >= data.height) return null;
  const i = (py * data.width + px) * 4;
  const d = data.data;
  return { r: d[i], g: d[i + 1], b: d[i + 2] };
}

/* ---------------------------------------------------------------------------
   Median cut
--------------------------------------------------------------------------- */

export type PaletteOptions = {
  /** How many swatches to return. Default 6. */
  count?: number;
  /** Take every nth pixel. Default: whatever keeps the sample near 100k. */
  sample?: number;
  /** Pixels with alpha below this are ignored. Default 8. */
  ignoreAlphaBelow?: number;
};

const TARGET_SAMPLES = 100_000;

type Box = { lo: number; hi: number }; // half-open range into the index array

export function extractPalette(data: ImageData, opts: PaletteOptions = {}): Swatch[] {
  const count = Math.max(1, Math.floor(opts.count ?? 6));
  const minAlpha = opts.ignoreAlphaBelow ?? 8;
  const total = data.width * data.height;

  /* A 50 MP photo has no more to say about its palette than 100k of its
     pixels do, and reading all of it would lock the main thread. */
  const step = Math.max(1, Math.floor(opts.sample ?? Math.ceil(total / TARGET_SAMPLES)));

  const d = data.data;
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  for (let p = 0; p < total; p += step) {
    const i = p * 4;
    if (d[i + 3] < minAlpha) continue; // transparent pixels are not a colour
    rs.push(d[i]);
    gs.push(d[i + 1]);
    bs.push(d[i + 2]);
  }

  const n = rs.length;
  if (n === 0) return [];

  const idx = new Int32Array(n);
  for (let i = 0; i < n; i++) idx[i] = i;

  let boxes: Box[] = [{ lo: 0, hi: n }];

  /* Split the widest box each round. Width is measured in the channel with
     the greatest spread, which is what makes this median cut and not just a
     grid: the cuts follow the colours the image actually contains. */
  while (boxes.length < count) {
    let pick = -1;
    let pickScore = 0;
    let pickChannel: 0 | 1 | 2 = 0;

    for (let bi = 0; bi < boxes.length; bi++) {
      const box = boxes[bi];
      if (box.hi - box.lo < 2) continue;
      const { range, channel } = widest(box, idx, rs, gs, bs);
      if (range <= 0) continue;
      /* Weighting by population stops a handful of stray pixels with a huge
         spread from eating a slot that a large flat region deserves. */
      const score = range * Math.log2(box.hi - box.lo + 1);
      if (score > pickScore) {
        pickScore = score;
        pick = bi;
        pickChannel = channel;
      }
    }

    if (pick < 0) break; // everything left is a single colour

    const box = boxes[pick];
    const src = pickChannel === 0 ? rs : pickChannel === 1 ? gs : bs;
    const counts = sortRange(idx, box.lo, box.hi, src);
    const mid = cutIndex(box, counts);
    boxes = [
      ...boxes.slice(0, pick),
      { lo: box.lo, hi: mid },
      { lo: mid, hi: box.hi },
      ...boxes.slice(pick + 1),
    ];
  }

  const swatches: Swatch[] = boxes
    .filter((box) => box.hi > box.lo)
    .map((box) => {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      for (let i = box.lo; i < box.hi; i++) {
        const k = idx[i];
        sr += rs[k];
        sg += gs[k];
        sb += bs[k];
      }
      const size = box.hi - box.lo;
      const rgb: Rgb = {
        r: clamp255(sr / size),
        g: clamp255(sg / size),
        b: clamp255(sb / size),
      };
      return { rgb, hex: toHex(rgb), share: size / n };
    });

  swatches.sort((a, b) => b.share - a.share);
  return swatches;
}

function widest(
  box: Box,
  idx: Int32Array,
  rs: number[],
  gs: number[],
  bs: number[],
): { range: number; channel: 0 | 1 | 2 } {
  let rlo = 255;
  let rhi = 0;
  let glo = 255;
  let ghi = 0;
  let blo = 255;
  let bhi = 0;
  for (let i = box.lo; i < box.hi; i++) {
    const k = idx[i];
    const r = rs[k];
    const g = gs[k];
    const b = bs[k];
    if (r < rlo) rlo = r;
    if (r > rhi) rhi = r;
    if (g < glo) glo = g;
    if (g > ghi) ghi = g;
    if (b < blo) blo = b;
    if (b > bhi) bhi = b;
  }
  /* The same channel weighting the eye applies, so a green spread counts for
     more than an equal blue one when choosing where to cut. */
  const dr = (rhi - rlo) * 1.0;
  const dg = (ghi - glo) * 1.2;
  const db = (bhi - blo) * 0.8;
  if (dg >= dr && dg >= db) return { range: dg, channel: 1 };
  if (dr >= db) return { range: dr, channel: 0 };
  return { range: db, channel: 2 };
}

/**
 * Where to cut a sorted box.
 *
 * Textbook median cut splits at the population median, which is only right
 * when the colours either side are equally common. On a photo that is half
 * sky and a third skin, cutting at the median drags the boundary through a
 * cluster and both swatches come out as a blend of the two. So instead pick
 * the threshold with the greatest between-class variance (Otsu): it lands in
 * the gap between clusters when there is one, and degrades to roughly the
 * median on a smooth gradient, where there is no gap to find.
 */
function cutIndex(box: Box, counts: Int32Array): number {
  const n = box.hi - box.lo;
  let total = 0;
  for (let v = 0; v < 256; v++) total += v * counts[v];

  let wB = 0;
  let sumB = 0;
  let best = -1;
  let bestVar = -1;
  for (let v = 0; v < 256; v++) {
    wB += counts[v];
    if (wB === 0) continue;
    const wF = n - wB;
    if (wF === 0) break;
    sumB += v * counts[v];
    const mB = sumB / wB;
    const mF = (total - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > bestVar) {
      bestVar = between;
      best = wB; // how many samples fall at or below this value
    }
  }

  const mid = box.lo + best;
  /* Guard: a box of one repeated value has no valid threshold. */
  if (best < 0 || mid <= box.lo || mid >= box.hi) return box.lo + (n >> 1);
  return mid;
}

/** Counting sort over the range: channels are bytes, so 256 bins beats O(n log n). */
function sortRange(idx: Int32Array, lo: number, hi: number, key: number[]): Int32Array {
  const counts = new Int32Array(256);
  for (let i = lo; i < hi; i++) counts[key[idx[i]]]++;
  const offsets = new Int32Array(256);
  let run = lo;
  for (let v = 0; v < 256; v++) {
    offsets[v] = run;
    run += counts[v];
  }
  const out = new Int32Array(hi - lo);
  for (let i = lo; i < hi; i++) {
    const k = idx[i];
    out[offsets[key[k]]++ - lo] = k;
  }
  idx.set(out, lo);
  return counts;
}

/* ---------------------------------------------------------------------------
   Export
--------------------------------------------------------------------------- */

/** CSS custom properties, ready to paste into a `:root` block. */
export function paletteToCss(sw: Swatch[], prefix = "color"): string {
  const lines = sw.map((s, i) => `  --${prefix}-${i + 1}: ${s.hex}; /* ${nearestName(s.rgb)} */`);
  return `:root {\n${lines.join("\n")}\n}\n`;
}

export function paletteToJson(sw: Swatch[]): string {
  return JSON.stringify(
    sw.map((s) => ({
      hex: s.hex,
      rgb: toRgbString(s.rgb),
      hsl: toHslString(s.rgb),
      cmyk: toCmyk(s.rgb),
      name: nearestName(s.rgb),
      share: Number(s.share.toFixed(4)),
    })),
    null,
    2,
  );
}

type Surface = {
  ctx: CanvasRenderingContext2D;
  blob: () => Promise<Blob>;
};

function makeSurface(width: number, height: number): Surface {
  /* OffscreenCanvas first so this still works from a worker, where there is
     no `document` to create an element on. */
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("palette: no 2d context");
    return {
      ctx: ctx as unknown as CanvasRenderingContext2D,
      blob: () => canvas.convertToBlob({ type: "image/png" }),
    };
  }

  if (typeof document === "undefined") throw new Error("palette: no canvas available");
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("palette: no 2d context");
  return {
    ctx,
    blob: () =>
      new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("palette: encode failed"))), "image/png");
      }),
  };
}

/**
 * The palette as a PNG strip: one column per swatch, widths proportional to
 * share so the picture says which colour dominates, with the hex written in
 * whichever ink stays legible.
 */
export async function paletteToImage(
  sw: Swatch[],
  opts: { width?: number; height?: number; labels?: boolean } = {},
): Promise<Blob> {
  const width = Math.max(1, Math.round(opts.width ?? 1200));
  const height = Math.max(1, Math.round(opts.height ?? 300));
  const labels = opts.labels ?? true;

  const { ctx, blob } = makeSurface(width, height);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  if (sw.length === 0) return blob();

  const sum = sw.reduce((acc, s) => acc + s.share, 0) || 1;
  /* A 1% swatch still needs to be wide enough to read a hex code on, so give
     every column a floor and take the difference out of the proportional part. */
  const floor = Math.min(width / sw.length, labels ? 96 : 8);
  const free = Math.max(0, width - floor * sw.length);

  let x = 0;
  sw.forEach((s, i) => {
    const w = i === sw.length - 1 ? width - x : Math.round(floor + (s.share / sum) * free);
    ctx.fillStyle = s.hex;
    ctx.fillRect(Math.round(x), 0, Math.ceil(w), height);

    if (labels) {
      const ink = readableInk(s.rgb);
      const size = Math.max(10, Math.round(height * 0.07));
      ctx.fillStyle = ink;
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      ctx.font = `600 ${size}px ui-sans-serif, system-ui, -apple-system, Helvetica, Arial, sans-serif`;
      ctx.fillText(s.hex.toUpperCase(), x + w / 2, height - size * 2.1, w - 8);
      ctx.font = `400 ${Math.round(size * 0.82)}px ui-sans-serif, system-ui, -apple-system, Helvetica, Arial, sans-serif`;
      ctx.fillText(`${Math.round(s.share * 100)}%`, x + w / 2, height - size * 0.8, w - 8);
    }
    x += w;
  });

  return blob();
}

/* ---------------------------------------------------------------------------
   Caveats

   - `toCmyk` is the naive algebraic conversion, with no ICC profile and no
     black generation. It matches what other web tools report; it is not what
     a press will print.
   - `nearestName` uses CIE76, which is known to understate differences in the
     blues. Names there are plausible rather than authoritative.
   - Median cut averages each box, so a palette can contain a colour that is
     not literally present in the photo (the mean of two neighbouring greens).
     That is the usual trade for representativeness.
--------------------------------------------------------------------------- */
