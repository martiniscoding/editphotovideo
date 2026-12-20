/**
 * Turning pixels into files.
 *
 * `render.ts` hands us a finished canvas; everything downstream — Export,
 * Compress, Convert, "resize to exactly 50 KB" — needs that canvas as a Blob in
 * some specific format, sometimes at some specific byte budget. All of that
 * lives here so no tool page has to know which formats the browser can really
 * write, how to hand-roll a BMP, or how to chase a target size.
 *
 * Two things browsers get wrong and we work around:
 *  - `toBlob` does not fail on an unknown type, it quietly hands back a PNG.
 *    So every encode is verified against `blob.type`, and that same trick is
 *    how `supportedFormats()` feature-detects AVIF.
 *  - BMP and ICO have no encoder at all, anywhere. We write the bytes ourselves.
 */

export type EncodeFormat =
  | "image/png"
  | "image/jpeg"
  | "image/webp"
  | "image/avif"
  | "image/bmp"
  | "image/x-icon";

export type FormatInfo = {
  id: EncodeFormat;
  label: string;
  ext: string;
  /** Lossy formats respond to `quality`; lossless ones ignore it entirely. */
  lossy: boolean;
};

export const FORMATS: FormatInfo[] = [
  { id: "image/jpeg", label: "JPG", ext: "jpg", lossy: true },
  { id: "image/png", label: "PNG", ext: "png", lossy: false },
  { id: "image/webp", label: "WebP", ext: "webp", lossy: true },
  { id: "image/avif", label: "AVIF", ext: "avif", lossy: true },
  { id: "image/bmp", label: "BMP", ext: "bmp", lossy: false },
  { id: "image/x-icon", label: "ICO", ext: "ico", lossy: false },
];

/** Sizes a .ico entry is allowed to be. 256 is stored as a 0 byte in the header. */
export const ICO_SIZES = [16, 32, 48, 64, 128, 256] as const;
export type IcoSize = (typeof ICO_SIZES)[number];

const DEFAULT_QUALITY = 0.82;

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export function formatInfo(id: EncodeFormat): FormatInfo {
  const f = FORMATS.find((x) => x.id === id);
  if (!f) throw new Error(`Unknown format: ${String(id)}`);
  return f;
}

/* ---------------------------------------------------------------------------
   Canvas plumbing

   Everything below accepts either canvas flavour so a worker can reuse it.
--------------------------------------------------------------------------- */

function isOffscreen(c: AnyCanvas): c is OffscreenCanvas {
  return typeof OffscreenCanvas !== "undefined" && c instanceof OffscreenCanvas;
}

function sizeOf(c: AnyCanvas): { w: number; h: number } {
  return { w: Math.floor(c.width), h: Math.floor(c.height) };
}

function assertSized(c: AnyCanvas): { w: number; h: number } {
  const { w, h } = sizeOf(c);
  // A 0-wide canvas throws deep inside toBlob with an unhelpful message.
  if (!(w > 0) || !(h > 0)) throw new Error("Cannot encode a canvas with zero width or height.");
  return { w, h };
}

function ctxOf(c: AnyCanvas): Ctx2D {
  const ctx = isOffscreen(c) ? c.getContext("2d") : c.getContext("2d");
  if (!ctx) throw new Error("Could not get a 2D context for encoding.");
  return ctx;
}

function makeCanvas(w: number, h: number): AnyCanvas {
  if (typeof document !== "undefined") {
    const el = document.createElement("canvas");
    el.width = w;
    el.height = h;
    return el;
  }
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  throw new Error("No canvas implementation available in this environment.");
}

/** Redraw at another size — used for ICO entries, which must be exact. */
function scaled(src: AnyCanvas, w: number, h: number): AnyCanvas {
  const out = makeCanvas(w, h);
  const ctx = ctxOf(out);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, 0, 0, w, h);
  return out;
}

/** The raw `toBlob` call, normalised across both canvas flavours. */
function nativeEncode(c: AnyCanvas, type: string, quality?: number): Promise<Blob> {
  if (isOffscreen(c)) return c.convertToBlob({ type, quality });
  return new Promise<Blob>((resolve, reject) => {
    c.toBlob(
      (b) => (b ? resolve(b) : reject(new Error(`Encoding to ${type} returned nothing.`))),
      type,
      quality,
    );
  });
}

/* ---------------------------------------------------------------------------
   Feature detection
--------------------------------------------------------------------------- */

let supportCache: Promise<Set<EncodeFormat>> | null = null;

async function probe(format: EncodeFormat): Promise<boolean> {
  try {
    const c = makeCanvas(1, 1);
    const ctx = ctxOf(c);
    ctx.fillStyle = "#808080";
    ctx.fillRect(0, 0, 1, 1);
    const blob = await nativeEncode(c, format, 0.5);
    // The tell: an unsupported type comes back as image/png instead of failing.
    return blob.type.toLowerCase() === format;
  } catch {
    return false;
  }
}

/**
 * Which formats this browser can actually produce. Cached for the page's life —
 * the answer cannot change, and the probe costs six encodes.
 */
export async function supportedFormats(): Promise<Set<EncodeFormat>> {
  if (!supportCache) {
    supportCache = (async () => {
      const out = new Set<EncodeFormat>();
      // PNG is mandatory per spec, and the two hand-written ones need no engine.
      out.add("image/png");
      out.add("image/bmp");
      out.add("image/x-icon");
      for (const f of ["image/jpeg", "image/webp", "image/avif"] as const) {
        if (await probe(f)) out.add(f);
      }
      return out;
    })();
  }
  return supportCache;
}

/** Drop the cache. Only useful in tests. */
export function resetFormatSupport(): void {
  supportCache = null;
}

/* ---------------------------------------------------------------------------
   BMP

   Written by hand: no browser ships a BMP encoder. Rows run bottom-up and each
   one is padded to a 4-byte boundary. If the image has any transparency we emit
   32-bit BI_BITFIELDS inside a BITMAPV4HEADER (the only widely-read way to keep
   an alpha channel); otherwise plain 24-bit BI_RGB, which is half the size and
   opens everywhere.
--------------------------------------------------------------------------- */

function hasAlpha(data: Uint8ClampedArray): boolean {
  for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return true;
  return false;
}

function encodeBmp(canvas: AnyCanvas): Blob {
  const { w, h } = assertSized(canvas);
  const { data } = ctxOf(canvas).getImageData(0, 0, w, h);
  const alpha = hasAlpha(data);

  const bpp = alpha ? 32 : 24;
  const rowSize = (((bpp * w + 31) / 32) | 0) * 4;
  const pixelBytes = rowSize * h;
  const headerSize = alpha ? 108 : 40; // BITMAPV4HEADER vs BITMAPINFOHEADER
  const offset = 14 + headerSize;

  const buf = new ArrayBuffer(offset + pixelBytes);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);

  /* BITMAPFILEHEADER */
  view.setUint8(0, 0x42); // 'B'
  view.setUint8(1, 0x4d); // 'M'
  view.setUint32(2, buf.byteLength, true);
  view.setUint32(6, 0, true); // two reserved u16s
  view.setUint32(10, offset, true);

  /* BITMAPINFOHEADER / BITMAPV4HEADER share the first 40 bytes */
  view.setUint32(14, headerSize, true);
  view.setInt32(18, w, true);
  view.setInt32(22, h, true); // positive height == bottom-up rows
  view.setUint16(26, 1, true); // planes
  view.setUint16(28, bpp, true);
  view.setUint32(30, alpha ? 3 : 0, true); // BI_BITFIELDS : BI_RGB
  view.setUint32(34, pixelBytes, true);
  view.setInt32(38, 2835, true); // ~72 DPI, in pixels per metre
  view.setInt32(42, 2835, true);
  view.setUint32(46, 0, true); // palette entries used
  view.setUint32(50, 0, true); // palette entries required

  if (alpha) {
    view.setUint32(54, 0x00ff0000, true); // red mask
    view.setUint32(58, 0x0000ff00, true); // green mask
    view.setUint32(62, 0x000000ff, true); // blue mask
    view.setUint32(66, 0xff000000, true); // alpha mask
    view.setUint32(70, 0x73524742, true); // 'sRGB' colour space; endpoints below stay zero
  }

  /* Pixels, bottom row first, BGR(A) order */
  for (let y = 0; y < h; y++) {
    const src = (h - 1 - y) * w * 4;
    let dst = offset + y * rowSize;
    for (let x = 0; x < w; x++) {
      const i = src + x * 4;
      bytes[dst++] = data[i + 2];
      bytes[dst++] = data[i + 1];
      bytes[dst++] = data[i];
      if (alpha) bytes[dst++] = data[i + 3];
    }
    // remaining bytes of the row are already zero — that is the padding
  }

  return new Blob([buf], { type: "image/bmp" });
}

/* ---------------------------------------------------------------------------
   ICO

   An .ico is a tiny directory wrapping one or more images. Since Vista those
   images may be PNGs rather than raw DIBs, which is legal, far simpler, and
   what every favicon generator emits today — so that is what we write.
--------------------------------------------------------------------------- */

function nearestIcoSize(n: number): IcoSize {
  let best: IcoSize = ICO_SIZES[0];
  for (const s of ICO_SIZES) if (Math.abs(s - n) < Math.abs(best - n)) best = s;
  return best;
}

/**
 * Build an .ico holding one PNG per requested size — the favicon-pack case.
 * Sizes are de-duplicated and sorted; anything off-list snaps to the nearest.
 */
export async function encodeIco(canvas: AnyCanvas, sizes?: readonly number[]): Promise<Blob> {
  const { w, h } = assertSized(canvas);
  const wanted = sizes?.length ? sizes.map(nearestIcoSize) : [nearestIcoSize(Math.max(w, h))];
  const chosen = Array.from(new Set(wanted)).sort((a, b) => a - b);

  const pngs: ArrayBuffer[] = [];
  for (const s of chosen) {
    const blob = await nativeEncode(scaled(canvas, s, s), "image/png");
    pngs.push(await blob.arrayBuffer());
  }

  const headerSize = 6 + 16 * chosen.length;
  const total = headerSize + pngs.reduce((n, p) => n + p.byteLength, 0);
  const buf = new ArrayBuffer(total);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);

  /* ICONDIR */
  view.setUint16(0, 0, true); // reserved
  view.setUint16(2, 1, true); // 1 == icon (2 would be a cursor)
  view.setUint16(4, chosen.length, true);

  let payload = headerSize;
  for (let i = 0; i < chosen.length; i++) {
    const s = chosen[i];
    const png = pngs[i];
    const e = 6 + i * 16;
    /* ICONDIRENTRY */
    view.setUint8(e, s === 256 ? 0 : s); // 0 means 256
    view.setUint8(e + 1, s === 256 ? 0 : s);
    view.setUint8(e + 2, 0); // palette size, 0 for truecolour
    view.setUint8(e + 3, 0); // reserved
    view.setUint16(e + 4, 1, true); // colour planes
    view.setUint16(e + 6, 32, true); // bits per pixel
    view.setUint32(e + 8, png.byteLength, true);
    view.setUint32(e + 12, payload, true);
    bytes.set(new Uint8Array(png), payload);
    payload += png.byteLength;
  }

  return new Blob([buf], { type: "image/x-icon" });
}

/* ---------------------------------------------------------------------------
   The main entry point
--------------------------------------------------------------------------- */

function normalizeQuality(q: number | undefined): number | undefined {
  if (q === undefined || Number.isNaN(q)) return undefined;
  // Callers hand us either 0..1 or a percentage from a slider; accept both.
  const v = q > 1 ? q / 100 : q;
  return Math.min(1, Math.max(0, v));
}

/**
 * Encode a canvas. `quality` (0..1, or 0..100 — both are understood) only
 * matters for lossy formats. Throws if the browser cannot write the format,
 * rather than silently handing back a PNG with the wrong extension.
 */
export async function encode(
  canvas: AnyCanvas,
  format: EncodeFormat,
  quality?: number,
): Promise<Blob> {
  assertSized(canvas);
  if (format === "image/bmp") return encodeBmp(canvas);
  if (format === "image/x-icon") return encodeIco(canvas);

  const info = formatInfo(format);
  const q = info.lossy ? (normalizeQuality(quality) ?? DEFAULT_QUALITY) : undefined;
  const blob = await nativeEncode(canvas, format, q);
  if (blob.type.toLowerCase() !== format) {
    throw new Error(`This browser cannot encode ${info.label}. Try PNG, JPG or WebP instead.`);
  }
  return blob;
}

/* ---------------------------------------------------------------------------
   Target file size
--------------------------------------------------------------------------- */

export type TargetResult = {
  blob: Blob;
  /** The encoder quality that produced `blob`, 0..1. 1 for lossless formats. */
  quality: number;
  bytes: number;
  hitTarget: boolean;
  passes: number;
};

export type TargetOptions = {
  /** Quality bounds as percentages, 0..100. Defaults 10 and 95. */
  minQuality?: number;
  maxQuality?: number;
  maxPasses?: number;
  /** How far under target still counts as "close enough". 0.02 == 2%. */
  tolerance?: number;
  signal?: AbortSignal;
};

function abortIf(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException("Encoding was cancelled.", "AbortError");
}

/**
 * Binary-search quality to land at or just under `targetBytes`.
 *
 * We keep the best blob that came in *under* target rather than the closest
 * one, because overshooting is what makes an upload form reject the file. If
 * nothing ever fits we return the smallest we managed and say so, so the UI can
 * offer the obvious next move (shrink the pixel dimensions).
 */
export async function encodeToTargetSize(
  canvas: AnyCanvas,
  format: EncodeFormat,
  targetBytes: number,
  opts: TargetOptions = {},
): Promise<TargetResult> {
  assertSized(canvas);
  abortIf(opts.signal);

  const target = Math.max(1, Math.floor(targetBytes));
  const info = formatInfo(format);

  // Lossless: quality is a no-op, so there is nothing to search. One encode,
  // and an honest answer about whether it fits.
  if (!info.lossy) {
    const blob = await encode(canvas, format);
    return {
      blob,
      quality: 1,
      bytes: blob.size,
      hitTarget: blob.size <= target,
      passes: 1,
    };
  }

  const lo0 = Math.min(1, Math.max(0, (opts.minQuality ?? 10) / 100));
  const hi0 = Math.min(1, Math.max(lo0, (opts.maxQuality ?? 95) / 100));
  const maxPasses = Math.max(1, Math.floor(opts.maxPasses ?? 8));
  const tolerance = Math.min(1, Math.max(0, opts.tolerance ?? 0.02));
  const floor = target * (1 - tolerance);

  let lo = lo0;
  let hi = hi0;
  let passes = 0;

  let best: { blob: Blob; quality: number } | null = null; // best that fits
  let smallest: { blob: Blob; quality: number } | null = null; // fallback

  // Start at the top: if the best quality already fits, no search is needed.
  let q = hi0;

  while (passes < maxPasses) {
    abortIf(opts.signal);
    const blob = await encode(canvas, format, q);
    passes++;

    if (!smallest || blob.size < smallest.blob.size) smallest = { blob, quality: q };

    if (blob.size <= target) {
      if (!best || blob.size > best.blob.size) best = { blob, quality: q }; // largest that still fits == best looking
      if (blob.size >= floor) break; // inside the tolerance band, stop early
      if (passes === 1) break; // top quality already fits; nothing better exists
      lo = q;
    } else {
      hi = q;
    }

    const next = (lo + hi) / 2;
    if (Math.abs(next - q) < 0.005) break; // the search has converged
    q = next;
  }

  const pick = best ?? smallest;
  if (!pick) throw new Error("Encoding produced no result.");
  return {
    blob: pick.blob,
    quality: pick.quality,
    bytes: pick.blob.size,
    hitTarget: pick.blob.size <= target,
    passes,
  };
}

/* ---------------------------------------------------------------------------
   Display helpers
--------------------------------------------------------------------------- */

const UNITS = ["B", "KB", "MB", "GB", "TB"];

/** Human-readable byte count, e.g. "24.3 KB". Binary units, decimal-ish labels. */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n)) return "—";
  const neg = n < 0;
  let v = Math.abs(n);
  let u = 0;
  while (v >= 1024 && u < UNITS.length - 1) {
    v /= 1024;
    u++;
  }
  // Bytes are never fractional; everything else reads better with one decimal.
  const s = u === 0 ? String(Math.round(v)) : v.toFixed(v < 10 ? 1 : v < 100 ? 1 : 0);
  return `${neg ? "-" : ""}${s} ${UNITS[u]}`;
}

/** "68% smaller" — or the honest opposite when a conversion grew the file. */
export function savings(before: number, after: number): string {
  if (!Number.isFinite(before) || !Number.isFinite(after) || before <= 0) return "—";
  const delta = before - after;
  const pct = Math.round((Math.abs(delta) / before) * 100);
  if (pct === 0) return "about the same";
  return delta > 0 ? `${pct}% smaller` : `${pct}% larger`;
}
