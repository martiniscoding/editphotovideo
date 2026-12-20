/**
 * Image to PDF, written by hand.
 *
 * A PDF file is not a container format that needs a library — it is a short
 * text syntax wrapped around the image bytes. Writing it ourselves keeps the
 * bundle free of jspdf/pdf-lib (hundreds of kilobytes a visitor would have to
 * download to do something this simple) and, more importantly, lets us embed
 * JPEG data *untouched*: `/Filter /DCTDecode` tells the reader "this stream is
 * already a JPEG, decode it yourself". A 3 MB photo stays 3 MB instead of
 * being decoded to pixels and re-compressed twice.
 *
 * Anything that is not a JPEG (PNG, WebP, AVIF, GIF, BMP…) is decoded with
 * createImageBitmap, composited onto the page background — PDF has no alpha
 * for a bare image XObject, so transparency must be resolved before encoding —
 * and re-encoded to JPEG. Embedding PNG losslessly would mean FlateDecode with
 * PNG predictors and a separate /SMask object; not worth it here.
 *
 * The one genuinely fiddly part of the format is the cross-reference table:
 * the trailer stores the byte offset of the xref table, and the xref table
 * stores the byte offset of every object. Get one of them wrong and readers
 * either repair the file silently or refuse it. So the file is assembled as an
 * ordered list of byte chunks with a running offset, never as a string that
 * gets measured afterwards — `.length` on a JS string is characters, and the
 * JPEG payloads are bytes.
 *
 * PDF units are points (1/72 inch), origin bottom-left, y up.
 */

export type PageSize = "a4" | "letter" | "legal" | "a5" | "fit";
export type Orientation = "portrait" | "landscape" | "auto";
export type FitMode = "contain" | "cover" | "stretch";

export type PdfImage = { blob: Blob; width: number; height: number; name?: string };

export type PdfOptions = {
  pageSize?: PageSize; // default "a4"
  orientation?: Orientation; // default "auto" (match each image)
  marginMm?: number; // default 0
  fit?: FitMode; // default "contain"
  background?: string; // hex, default "#ffffff"
  title?: string;
};

/** Trim sizes in millimetres, portrait. "fit" has no fixed size, so it is excluded. */
export const PAGE_SIZES_MM: Record<Exclude<PageSize, "fit">, { w: number; h: number }> = {
  a4: { w: 210, h: 297 },
  letter: { w: 215.9, h: 279.4 },
  legal: { w: 215.9, h: 355.6 },
  a5: { w: 148, h: 210 },
};

const MM_TO_PT = 72 / 25.4;
const JPEG_QUALITY = 0.92;

/* ---------------------------------------------------------------------------
   Byte plumbing

   Everything structural in a PDF is 7-bit ASCII, so a byte is a char code.
   Image payloads are spliced in as raw Uint8Array chunks.
--------------------------------------------------------------------------- */

/** Latin-1 encode: PDF syntax is ASCII, and escaped strings stay single-byte. */
function bytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

function concat(chunks: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let total = 0;
  for (const c of chunks) total += c.length;
  // Allocate over an explicit ArrayBuffer so the result is a valid BlobPart.
  const out = new Uint8Array(new ArrayBuffer(total));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/**
 * Fixed-point numbers. PDF has no exponent notation, so `1e-7` from a stray
 * float would be a syntax error; rounding to 4 places also keeps the content
 * streams short.
 */
function num(v: number): string {
  if (!Number.isFinite(v)) return "0";
  const r = Math.round(v * 10000) / 10000;
  return Object.is(r, -0) ? "0" : String(r);
}

function pad10(v: number): string {
  return String(v).padStart(10, "0");
}

/* ---------------------------------------------------------------------------
   Strings and colour
--------------------------------------------------------------------------- */

/**
 * Info-dictionary text. Plain ASCII goes in as a literal string with the three
 * characters PDF treats specially escaped; anything else (emoji in a filename,
 * Devanagari in a title) becomes a UTF-16BE hex string with a BOM, which is
 * the only encoding every reader agrees on.
 */
function pdfText(value: string): string {
  let ascii = true;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c < 32 || c > 126) {
      ascii = false;
      break;
    }
  }
  if (ascii) return `(${value.replace(/([\\()])/g, "\\$1")})`;

  let hex = "FEFF";
  for (let i = 0; i < value.length; i++) {
    hex += value.charCodeAt(i).toString(16).toUpperCase().padStart(4, "0");
  }
  return `<${hex}>`;
}

function pdfDate(d: Date): string {
  const p = (v: number) => String(v).padStart(2, "0");
  return (
    `(D:${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}` +
    `${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z)`
  );
}

type Rgb = { r: number; g: number; b: number };

function parseHex(hex: string): Rgb {
  const h = hex.trim().replace(/^#/, "");
  const full =
    h.length === 3 || h.length === 4
      ? h
          .slice(0, 3)
          .split("")
          .map((c) => c + c)
          .join("")
      : h.slice(0, 6);
  const v = Number.parseInt(full, 16);
  if (full.length !== 6 || Number.isNaN(v)) return { r: 255, g: 255, b: 255 };
  return { r: (v >> 16) & 255, g: (v >> 8) & 255, b: v & 255 };
}

function cssColor(c: Rgb): string {
  return `rgb(${c.r}, ${c.g}, ${c.b})`;
}

/* ---------------------------------------------------------------------------
   Getting image bytes into something embeddable
--------------------------------------------------------------------------- */

type Embedded = {
  data: Uint8Array;
  width: number;
  height: number;
  colorSpace: "DeviceRGB" | "DeviceGray";
};

type JpegInfo = { width: number; height: number; components: number };

/**
 * Walk the JPEG marker chain to the frame header. We need the component count
 * to write the right /ColorSpace, and the frame's own dimensions are more
 * trustworthy than whatever the caller measured.
 *
 * Returns null for anything that is not a baseline/progressive JPEG we can
 * hand to a reader verbatim — the caller then falls back to re-encoding.
 */
function readJpeg(data: Uint8Array): JpegInfo | null {
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return null;

  let i = 2;
  while (i + 3 < data.length) {
    if (data[i] !== 0xff) {
      i++; // fill byte or desync; resynchronise on the next marker
      continue;
    }
    const marker = data[i + 1];
    if (marker === 0xff) {
      i++;
      continue;
    }
    // Standalone markers carry no length field.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      i += 2;
      continue;
    }
    const len = (data[i + 2] << 8) | data[i + 3];
    if (len < 2 || i + 2 + len > data.length) return null;

    const isFrame =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isFrame) {
      // SOF payload: precision(1) height(2) width(2) components(1)
      if (len < 8) return null;
      const p = i + 4;
      return {
        height: (data[p + 1] << 8) | data[p + 2],
        width: (data[p + 3] << 8) | data[p + 4],
        components: data[p + 5],
      };
    }
    if (marker === 0xda) return null; // scan data before any frame header
    i += 2 + len;
  }
  return null;
}

/** Re-encode to JPEG over an opaque background, because PDF images carry no alpha. */
async function encodeJpeg(blob: Blob, bg: Rgb): Promise<Embedded> {
  const bitmap = await createImageBitmap(blob);
  const w = Math.max(1, bitmap.width);
  const h = Math.max(1, bitmap.height);

  let out: Blob;
  try {
    if (typeof OffscreenCanvas !== "undefined") {
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("no 2d context");
      ctx.fillStyle = cssColor(bg);
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(bitmap, 0, 0);
      out = await canvas.convertToBlob({ type: "image/jpeg", quality: JPEG_QUALITY });
    } else {
      // Older Safari: fall back to a detached DOM canvas.
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("no 2d context");
      ctx.fillStyle = cssColor(bg);
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(bitmap, 0, 0);
      out = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error("JPEG encoding failed"))),
          "image/jpeg",
          JPEG_QUALITY,
        );
      });
    }
  } finally {
    bitmap.close();
  }

  const data = new Uint8Array(await out.arrayBuffer());
  return { data, width: w, height: h, colorSpace: "DeviceRGB" };
}

/**
 * Prefer passthrough. Greyscale and YCbCr JPEGs embed as-is; CMYK ones are
 * re-encoded rather than guessed at, since Adobe-flavoured CMYK JPEGs are
 * stored inverted and would come out as a photographic negative.
 */
async function prepare(image: PdfImage, bg: Rgb): Promise<Embedded> {
  const raw = new Uint8Array(await image.blob.arrayBuffer());
  const jpeg = readJpeg(raw);
  if (jpeg && jpeg.width > 0 && jpeg.height > 0 && (jpeg.components === 1 || jpeg.components === 3)) {
    return {
      data: raw,
      width: jpeg.width,
      height: jpeg.height,
      colorSpace: jpeg.components === 1 ? "DeviceGray" : "DeviceRGB",
    };
  }
  return encodeJpeg(image.blob, bg);
}

/* ---------------------------------------------------------------------------
   Page geometry
--------------------------------------------------------------------------- */

type Box = { x: number; y: number; w: number; h: number };

function pageSizePt(
  size: PageSize,
  orientation: Orientation,
  img: Embedded,
  marginPt: number,
): { w: number; h: number } {
  if (size === "fit") {
    // The page is the photograph, at 72 DPI, plus whatever margin was asked for.
    return { w: img.width + marginPt * 2, h: img.height + marginPt * 2 };
  }
  const mm = PAGE_SIZES_MM[size];
  const portrait = { w: mm.w * MM_TO_PT, h: mm.h * MM_TO_PT };
  const landscape = { w: portrait.h, h: portrait.w };

  if (orientation === "landscape") return landscape;
  if (orientation === "portrait") return portrait;
  // "auto": let each page follow its own image.
  return img.width > img.height ? landscape : portrait;
}

function placement(box: Box, img: Embedded, fit: FitMode): Box {
  if (fit === "stretch") return box;
  const sx = box.w / img.width;
  const sy = box.h / img.height;
  const scale = fit === "cover" ? Math.max(sx, sy) : Math.min(sx, sy);
  const w = img.width * scale;
  const h = img.height * scale;
  return { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h };
}

/* ---------------------------------------------------------------------------
   The writer
--------------------------------------------------------------------------- */

/**
 * Turn a list of images into one PDF.
 *
 * Object layout: 1 = Catalog, 2 = Pages, 3 = Info, then three objects per
 * page (Page, content stream, image XObject) so object numbers are a simple
 * function of the page index and nothing has to be patched up afterwards.
 */
export async function imagesToPdf(images: PdfImage[], opts: PdfOptions = {}): Promise<Blob> {
  if (images.length === 0) throw new Error("imagesToPdf: no images");

  const pageSize = opts.pageSize ?? "a4";
  const orientation = opts.orientation ?? "auto";
  const fit = opts.fit ?? "contain";
  const marginPt = Math.max(0, opts.marginMm ?? 0) * MM_TO_PT;
  const bg = parseHex(opts.background ?? "#ffffff");

  const embedded: Embedded[] = [];
  for (const image of images) embedded.push(await prepare(image, bg));

  const chunks: Uint8Array[] = [];
  let offset = 0;
  /** Byte offset of each object, indexed by object number. Slot 0 is the free head. */
  const xref: number[] = [0];

  const push = (chunk: Uint8Array) => {
    chunks.push(chunk);
    offset += chunk.length;
  };
  const write = (text: string) => push(bytes(text));
  const beginObject = (id: number) => {
    xref[id] = offset;
    write(`${id} 0 obj\n`);
  };

  // Header. The binary comment tells transfer tools the file is not text.
  write("%PDF-1.4\n");
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  const pageCount = embedded.length;
  const pageId = (i: number) => 4 + i * 3;
  const contentId = (i: number) => 5 + i * 3;
  const imageId = (i: number) => 6 + i * 3;
  const lastId = 3 + pageCount * 3;

  // 1: Catalog
  beginObject(1);
  write("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

  // 2: Pages
  const kids = Array.from({ length: pageCount }, (_, i) => `${pageId(i)} 0 R`).join(" ");
  beginObject(2);
  write(`<< /Type /Pages /Count ${pageCount} /Kids [${kids}] >>\nendobj\n`);

  // 3: Info
  beginObject(3);
  const title = opts.title ?? images[0]?.name ?? "";
  const info = [
    title ? `/Title ${pdfText(title)}` : "",
    "/Producer (Photo Editor)",
    `/CreationDate ${pdfDate(new Date())}`,
  ]
    .filter(Boolean)
    .join(" ");
  write(`<< ${info} >>\nendobj\n`);

  for (let i = 0; i < pageCount; i++) {
    const img = embedded[i];
    const page = pageSizePt(pageSize, orientation, img, marginPt);

    // Keep the content box positive even if the margins are absurd for the size.
    const box: Box = {
      x: marginPt,
      y: marginPt,
      w: Math.max(1, page.w - marginPt * 2),
      h: Math.max(1, page.h - marginPt * 2),
    };
    const draw = placement(box, img, fit);

    const ops: string[] = [];
    // Paint the background across the whole page, margins included.
    ops.push(
      `${num(bg.r / 255)} ${num(bg.g / 255)} ${num(bg.b / 255)} rg`,
      `0 0 ${num(page.w)} ${num(page.h)} re f`,
      "q",
    );
    if (fit === "cover") {
      // "cover" overflows the box by design, so clip it back to the box.
      ops.push(`${num(box.x)} ${num(box.y)} ${num(box.w)} ${num(box.h)} re W n`);
    }
    // An image XObject draws into the unit square; the matrix sizes and places it.
    ops.push(`${num(draw.w)} 0 0 ${num(draw.h)} ${num(draw.x)} ${num(draw.y)} cm`, "/Im0 Do", "Q");
    const content = bytes(ops.join("\n") + "\n");

    beginObject(pageId(i));
    write(
      `<< /Type /Page /Parent 2 0 R ` +
        `/MediaBox [0 0 ${num(page.w)} ${num(page.h)}] ` +
        `/Resources << /ProcSet [/PDF /ImageB /ImageC] ` +
        `/XObject << /Im0 ${imageId(i)} 0 R >> >> ` +
        `/Contents ${contentId(i)} 0 R >>\nendobj\n`,
    );

    beginObject(contentId(i));
    write(`<< /Length ${content.length} >>\nstream\n`);
    push(content);
    write("endstream\nendobj\n");

    beginObject(imageId(i));
    write(
      `<< /Type /XObject /Subtype /Image ` +
        `/Width ${img.width} /Height ${img.height} ` +
        `/ColorSpace /${img.colorSpace} /BitsPerComponent 8 ` +
        `/Filter /DCTDecode /Length ${img.data.length} >>\nstream\n`,
    );
    push(img.data);
    write("\nendstream\nendobj\n");
  }

  // Cross-reference table. Entries are exactly 20 bytes each — readers index
  // into it arithmetically, so the padding is load-bearing.
  const xrefOffset = offset;
  const size = lastId + 1;
  let table = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let id = 1; id <= lastId; id++) table += `${pad10(xref[id] ?? 0)} 00000 n \n`;
  write(table);
  write(`trailer\n<< /Size ${size} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  const out = concat(chunks);
  assertValid(out);
  return new Blob([out], { type: "application/pdf" });
}

/**
 * Cheap structural self-check. A PDF with a wrong startxref often still opens
 * (readers rebuild the table silently), which is exactly how a broken writer
 * ships unnoticed — so fail loudly here instead.
 */
function assertValid(data: Uint8Array): void {
  const head = String.fromCharCode(...Array.from(data.slice(0, 5)));
  if (head !== "%PDF-") throw new Error("pdf: bad header");

  // The trailer is ASCII; read back the last kilobyte to find startxref.
  const tailStart = Math.max(0, data.length - 1024);
  let tail = "";
  for (let i = tailStart; i < data.length; i++) tail += String.fromCharCode(data[i]);

  const at = tail.lastIndexOf("startxref");
  if (at === -1 || !tail.trimEnd().endsWith("%%EOF")) throw new Error("pdf: missing trailer");

  const declared = Number.parseInt(tail.slice(at + "startxref".length).trim(), 10);
  if (!Number.isFinite(declared) || declared < 0 || declared + 4 > data.length) {
    throw new Error("pdf: startxref out of range");
  }
  const marker = String.fromCharCode(...Array.from(data.slice(declared, declared + 4)));
  if (marker !== "xref") throw new Error("pdf: startxref does not point at the xref table");
}
