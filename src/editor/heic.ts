/**
 * HEIC / HEIF decoding.
 *
 * iPhones shoot HEIC by default, so "I can't open my own photo" is the single
 * most common way for someone to bounce off this site. Chrome, Firefox and
 * Edge on the desktop still cannot decode it; Safari can, because macOS and
 * iOS decode it in the operating system.
 *
 * That split is the whole design here. There are three routes to pixels and
 * they are tried cheapest first:
 *
 *   1. `createImageBitmap(file)` — Safari. Native, instant, zero download.
 *   2. WebCodecs `ImageDecoder` — any browser whose platform has a HEVC image
 *      decoder it is willing to expose. Also native, also zero download.
 *   3. libheif compiled to WebAssembly, in a worker — everyone else.
 *
 * Route 3 costs about 520 KB over the wire, so it must never be paid by
 * someone who does not need it. It is reached only through a dynamic
 * `import("./heicWasm")`, which the bundler splits into its own chunk, and
 * that module in turn does not create its worker until it is called. The
 * library itself is not bundled at all: it is fetched from `/vendor/libheif/`
 * by the worker. See `public/vendor/libheif/README.md` for why.
 */

export type HeicPath = "native" | "webcodecs" | "wasm";

export type HeicDecoded = {
  bitmap: ImageBitmap;
  width: number;
  height: number;
  /** Which of the three routes produced it, for diagnostics and reporting. */
  path: HeicPath;
  /**
   * Top-level images in the container. A Live Photo, a burst or a depth
   * capture holds several; we decode the primary one and report the count so
   * the caller can say that the others were left behind rather than pretend
   * the file held one picture.
   */
  total: number;
};

/* ---------------------------------------------------------------------------
   Detection
--------------------------------------------------------------------------- */

/**
 * ISO-BMFF brands that mean "still image in HEVC/HEIF", and not AVIF — every
 * browser that matters already decodes AVIF natively, so routing it through
 * libheif would be a 520 KB download for nothing.
 */
const HEIC_BRANDS = new Set([
  "heic",
  "heix",
  "heim",
  "heis",
  "hevc",
  "hevx",
  "hevm",
  "hevs",
  "mif1",
  "msf1",
  "miaf",
]);

/** Cheap guess from the name and the declared type, for accept filters and UI. */
export function looksLikeHeic(file: File): boolean {
  const type = file.type.toLowerCase();
  if (type === "image/heic" || type === "image/heif") return true;
  if (type === "image/heic-sequence" || type === "image/heif-sequence") return true;
  return /\.(heic|heif|hif)$/i.test(file.name);
}

/**
 * The real test: read the leading bytes. `file.type` is whatever the operating
 * system guessed and is routinely empty or wrong, and the extension is just
 * the sender's opinion.
 */
export async function isHeic(file: Blob): Promise<boolean> {
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  if (head.length < 12) return false;
  if (
    head[4] !== 0x66 || // f
    head[5] !== 0x74 || // t
    head[6] !== 0x79 || // y
    head[7] !== 0x70 //    p
  ) {
    return false;
  }
  const brand = String.fromCharCode(head[8], head[9], head[10], head[11]).toLowerCase();
  return HEIC_BRANDS.has(brand);
}

/** The MIME type to hand a platform decoder for a file we have already sniffed. */
function heicMime(file: File): string {
  const type = file.type.toLowerCase();
  if (type.startsWith("image/hei")) return type;
  return "image/heic";
}

/* ---------------------------------------------------------------------------
   Route 1: the browser already knows how
--------------------------------------------------------------------------- */

async function tryNative(file: File): Promise<ImageBitmap | null> {
  try {
    return await createImageBitmap(file);
  } catch {
    return null;
  }
}

/* ---------------------------------------------------------------------------
   Route 2: WebCodecs ImageDecoder
--------------------------------------------------------------------------- */

type ImageDecodeResult = { image: { close(): void }; complete: boolean };

type ImageDecoderLike = {
  decode(): Promise<ImageDecodeResult>;
  close(): void;
  tracks: { selectedTrack?: { frameCount: number } | null };
  completed: Promise<void>;
};

type ImageDecoderCtor = {
  new (init: { data: ArrayBuffer | Uint8Array; type: string }): ImageDecoderLike;
  isTypeSupported(type: string): Promise<boolean>;
};

function imageDecoderCtor(): ImageDecoderCtor | null {
  const ctor = (globalThis as { ImageDecoder?: ImageDecoderCtor }).ImageDecoder;
  return typeof ctor === "function" ? ctor : null;
}

async function tryWebCodecs(
  file: File,
): Promise<{ bitmap: ImageBitmap; total: number } | null> {
  const Ctor = imageDecoderCtor();
  if (!Ctor) return null;
  const type = heicMime(file);
  try {
    if (!(await Ctor.isTypeSupported(type))) return null;
  } catch {
    return null;
  }
  let decoder: ImageDecoderLike | null = null;
  try {
    decoder = new Ctor({ data: await file.arrayBuffer(), type });
    const { image } = await decoder.decode();
    // A VideoFrame is a valid CanvasImageSource, so this is a cheap wrap.
    const bitmap = await createImageBitmap(image as unknown as ImageBitmapSource);
    image.close();
    const total = decoder.tracks.selectedTrack?.frameCount ?? 1;
    return { bitmap, total: Math.max(1, total) };
  } catch {
    return null;
  } finally {
    try {
      decoder?.close();
    } catch {
      /* already closed */
    }
  }
}

/* ---------------------------------------------------------------------------
   Decode
--------------------------------------------------------------------------- */

export type DecodeHeicOptions = {
  /**
   * Set when the caller has already tried `createImageBitmap` on this file and
   * watched it fail — there is no point paying for the same failure twice.
   */
  skipNative?: boolean;
};

/**
 * Decode a HEIC file to an `ImageBitmap`, downloading the WebAssembly decoder
 * only if this browser genuinely cannot do it alone.
 */
export async function decodeHeic(
  file: File,
  opts: DecodeHeicOptions = {},
): Promise<HeicDecoded> {
  if (!opts.skipNative) {
    const native = await tryNative(file);
    if (native) {
      return {
        bitmap: native,
        width: native.width,
        height: native.height,
        path: "native",
        total: 1,
      };
    }
  }

  const viaCodecs = await tryWebCodecs(file);
  if (viaCodecs) {
    return {
      bitmap: viaCodecs.bitmap,
      width: viaCodecs.bitmap.width,
      height: viaCodecs.bitmap.height,
      path: "webcodecs",
      total: viaCodecs.total,
    };
  }

  // Only now does anything get downloaded. This import is the split point:
  // nothing in the main bundle references heicWasm, libheif or the worker.
  const { decodeHeicInWorker } = await import("./heicWasm");
  const out = await decodeHeicInWorker(file);
  return { ...out, path: "wasm" };
}
