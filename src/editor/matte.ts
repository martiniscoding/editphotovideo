/**
 * Portrait matting with MODNet.
 *
 * `backdrop.ts` keys out a flat colour. That is arithmetic, and it fails the
 * moment the thing behind the person is a real room: a sofa, a window, a
 * street. This module is the other half — a trained model that looks at the
 * photo and decides, per pixel, how much of it is person.
 *
 * The model is MODNet (Apache-2.0, see /licences/). It is a portrait matter:
 * it was trained on humans and it knows about humans. A product shot or a dog
 * will produce *something*, and that something is often wrong. The UI says so
 * rather than letting the result imply otherwise.
 *
 * Three things shape the design here:
 *
 *  1. **Nothing is downloaded until somebody asks.** The weights are 6.3 MB or
 *     25 MB depending on the precision, and the runtime adds a 14 MB wasm
 *     binary. A visitor who opens the page and reads it pays none of that;
 *     `prefetchModel` runs only on an explicit click, and `modelState` lets
 *     the UI quote the real number first.
 *  2. **Everything heavy happens in a Worker.** Single-threaded wasm inference
 *     on a 512x768 input is seconds of solid compute. On the main thread that
 *     is a frozen tab and a progress bar that cannot paint, so the download,
 *     the session compile and the run all live in `matte.worker.ts` and this
 *     module is a typed RPC client for it.
 *  3. **The matte is full resolution.** The model runs at ~512 px on its short
 *     edge because that is what it was trained at; the alpha it returns is
 *     resampled back up to the photo's real size, so a 12 MP photo exports as
 *     a 12 MP cut-out and not a blurry thumbnail stretched to fit.
 *
 * No React, no DOM: the only browser APIs touched here are Worker and Cache,
 * and both are reachable from anywhere in the app.
 */

/** 8-bit coverage, one byte per pixel. Structurally identical to `backdrop.Alpha` and `selection.Mask`, deliberately: the brush in `backdrop.ts` and the edge tools in `selection.ts` both operate on this without a conversion. */
export type Matte = { width: number; height: number; data: Uint8ClampedArray };

export type ModelId = "fast" | "best";

export type ModelSpec = {
  id: ModelId;
  label: string;
  /** Served from our own origin. Nothing is ever fetched from a third-party CDN. */
  url: string;
  /** On-disk size. What the network actually transfers is lower — see `transferBytes`. */
  bytes: number;
  /** Roughly what the browser downloads once gzip is applied by the host. Measured, not guessed. */
  transferBytes: number;
  note: string;
};

/**
 * Both files are the same MODNet graph from huggingface.co/Xenova/modnet,
 * which carries Apache-2.0; `fast` is its uint8-quantised export.
 */
export const MODELS: readonly ModelSpec[] = [
  {
    id: "fast",
    label: "Fast",
    url: "/models/modnet/92e49898/modnet-quantized.onnx",
    bytes: 6_632_188,
    transferBytes: 5_228_355,
    note: "8-bit weights. Quicker to download and to run; edges on fine hair are a little coarser.",
  },
  {
    id: "best",
    label: "Best quality",
    url: "/models/modnet/07c308cf/modnet.onnx",
    bytes: 25_888_640,
    transferBytes: 23_957_549,
    note: "Full 32-bit weights, exactly as published. Slower on both counts, and the one to use for hair.",
  },
] as const;

/** The wasm runtime, which is downloaded alongside whichever model is chosen. Measured gzipped. */
export const RUNTIME_TRANSFER_BYTES = 3_792_507;

export function modelSpec(id: ModelId): ModelSpec {
  const m = MODELS.find((x) => x.id === id);
  if (!m) throw new Error(`matte: unknown model "${id}"`);
  return m;
}

/* ------------------------------------------------------------- progress -- */

export type Stage =
  | "download"
  | "compile"
  | "preprocess"
  | "run"
  | "resample"
  | "done";

export type Progress = {
  stage: Stage;
  /** Bytes received, during `download` only. */
  loaded?: number;
  /** Total bytes expected, during `download` only. `undefined` if the host sent no length. */
  total?: number;
  message: string;
};

export type MatteOptions = {
  model: ModelId;
  onProgress?: (p: Progress) => void;
  signal?: AbortSignal;
};

/* ------------------------------------------------------------ the worker -- */

type OutboundMessage =
  | { type: "prefetch"; id: number; url: string }
  | {
      type: "run";
      id: number;
      url: string;
      rgba: ArrayBuffer;
      width: number;
      height: number;
    }
  | { type: "cancel"; id: number };

type InboundMessage =
  | ({ type: "progress"; id: number } & Progress)
  | { type: "prefetched"; id: number }
  | { type: "result"; id: number; alpha: ArrayBuffer; width: number; height: number }
  | { type: "error"; id: number; message: string };

type Pending = {
  resolve: (value: Matte | null) => void;
  reject: (reason: Error) => void;
  onProgress?: (p: Progress) => void;
};

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, Pending>();

function getWorker(): Worker {
  if (worker) return worker;
  // `new URL(..., import.meta.url)` is the form the bundler recognises, so the
  // worker is emitted as its own chunk and the static export still has a real
  // file to serve. A string path would be left alone and 404 in production.
  const w = new Worker(new URL("./matte.worker.ts", import.meta.url), {
    type: "module",
  });
  w.onmessage = (e: MessageEvent<InboundMessage>) => {
    const msg = e.data;
    const entry = pending.get(msg.id);
    if (!entry) return;
    if (msg.type === "progress") {
      entry.onProgress?.({
        stage: msg.stage,
        message: msg.message,
        loaded: msg.loaded,
        total: msg.total,
      });
      return;
    }
    pending.delete(msg.id);
    if (msg.type === "error") {
      entry.reject(new Error(msg.message));
    } else if (msg.type === "prefetched") {
      entry.resolve(null);
    } else {
      entry.resolve({
        width: msg.width,
        height: msg.height,
        data: new Uint8ClampedArray(msg.alpha),
      });
    }
  };
  w.onerror = (e) => {
    // A worker that fails to boot never answers any message, so fail every
    // outstanding call rather than leaving the UI spinning forever.
    const err = new Error(
      e.message || "The background-removal worker could not start in this browser.",
    );
    for (const [, entry] of pending) entry.reject(err);
    pending.clear();
  };
  worker = w;
  return w;
}

function send(msg: OutboundMessage, transfer: Transferable[], p: Pending): void {
  pending.set(msg.id, p);
  getWorker().postMessage(msg, transfer);
}

/** Shut the worker down and free the compiled session. Safe to call when there is none. */
export function releaseMatteEngine(): void {
  if (!worker) return;
  worker.terminate();
  worker = null;
  for (const [, entry] of pending) {
    entry.reject(new Error("The background-removal engine was shut down."));
  }
  pending.clear();
}

/* --------------------------------------------------------------- caching -- */

const CACHE_NAME = "epv-models-v1";

/**
 * Has this device already paid for these weights?
 *
 * The UI asks before every first download, and the honest version of that
 * question is different once the file is on disk — "Download 5.0 MB" versus
 * "Already downloaded". `caches` is absent in a few contexts (no HTTPS, some
 * privacy modes); there the answer is simply "no" and the file is re-fetched,
 * which is correct, just slower.
 */
export async function isModelCached(id: ModelId): Promise<boolean> {
  if (typeof caches === "undefined") return false;
  try {
    const cache = await caches.open(CACHE_NAME);
    const hit = await cache.match(modelSpec(id).url);
    return Boolean(hit);
  } catch {
    return false;
  }
}

/** Forget the cached weights. Offered in the UI so "it downloaded something" is reversible. */
export async function forgetModels(): Promise<void> {
  if (typeof caches === "undefined") return;
  try {
    await caches.delete(CACHE_NAME);
  } catch {
    /* A browser that will not let us delete the cache is not worth an error. */
  }
}

/* ------------------------------------------------------------------ api -- */

function track(signal: AbortSignal | undefined, id: number, reject: (e: Error) => void) {
  if (!signal) return () => {};
  const onAbort = () => {
    pending.delete(id);
    worker?.postMessage({ type: "cancel", id } satisfies OutboundMessage);
    reject(new Error("Cancelled."));
  };
  if (signal.aborted) {
    onAbort();
    return () => {};
  }
  signal.addEventListener("abort", onAbort, { once: true });
  return () => signal.removeEventListener("abort", onAbort);
}

/**
 * Fetch and cache the weights without running anything.
 *
 * Separate from `estimateMatte` so the UI can put the download behind its own
 * button with the size on it. Calling it twice is cheap: the second call is a
 * Cache hit.
 */
export async function prefetchModel(
  id: ModelId,
  onProgress?: (p: Progress) => void,
  signal?: AbortSignal,
): Promise<void> {
  const callId = nextId++;
  await new Promise<void>((resolve, reject) => {
    const off = track(signal, callId, reject);
    send({ type: "prefetch", id: callId, url: modelSpec(id).url }, [], {
      onProgress,
      resolve: () => {
        off();
        resolve();
      },
      reject: (e) => {
        off();
        reject(e);
      },
    });
  });
}

/**
 * Run the model over `image` and return a full-resolution alpha matte.
 *
 * `image` is not modified; its pixels are copied into a transferable buffer so
 * the worker can take them without a structured clone of 80 MB.
 */
export async function estimateMatte(image: ImageData, opts: MatteOptions): Promise<Matte> {
  const { width, height } = image;
  if (width < 1 || height < 1) throw new Error("matte: the photo has no pixels.");

  // Copy, because the caller's ImageData keeps its buffer and we transfer ours.
  const rgba = image.data.slice().buffer as ArrayBuffer;
  const callId = nextId++;

  return new Promise<Matte>((resolve, reject) => {
    const off = track(opts.signal, callId, reject);
    send(
      { type: "run", id: callId, url: modelSpec(opts.model).url, rgba, width, height },
      [rgba],
      {
        onProgress: opts.onProgress,
        resolve: (m) => {
          off();
          if (!m) {
            reject(new Error("matte: the worker returned no matte."));
            return;
          }
          resolve(m);
        },
        reject: (e) => {
          off();
          reject(e);
        },
      },
    );
  });
}

/* ------------------------------------------------------------ inspection -- */

export type MatteStats = {
  /** Share of the frame the matte keeps, 0..1. */
  kept: number;
  /** Share of pixels that are neither fully in nor fully out — the soft edge. */
  soft: number;
  /** True when the matte is uniform: every pixel in, or every pixel out. */
  degenerate: boolean;
};

/**
 * What came back, in numbers.
 *
 * The two failures worth naming are the uniform ones. A matte that keeps
 * everything means the model found no background; a matte that keeps nothing
 * means it found no person. Both look like "it did something" on a
 * chequerboard until you try to use the file, so the page checks.
 */
export function matteStats(m: Matte): MatteStats {
  const d = m.data;
  const n = d.length;
  let sum = 0;
  let soft = 0;
  for (let i = 0; i < n; i++) {
    const v = d[i];
    sum += v;
    if (v > 8 && v < 247) soft++;
  }
  const kept = n === 0 ? 0 : sum / (n * 255);
  return {
    kept,
    soft: n === 0 ? 0 : soft / n,
    degenerate: kept < 0.002 || kept > 0.998,
  };
}

/** Pixel coverage at a point, for callers that want to check a specific place. */
export function matteAt(m: Matte, x: number, y: number): number {
  const px = Math.min(m.width - 1, Math.max(0, Math.round(x)));
  const py = Math.min(m.height - 1, Math.max(0, Math.round(y)));
  return m.data[py * m.width + px];
}

/**
 * Composite the cut-out over another photo.
 *
 * `backdrop.replaceBackdrop` already handles transparent, flat colour and
 * blurred-self backings and is used for those. It has no photo backing,
 * because a flat key never needed one; this is that case. The backdrop is
 * drawn cover-style — scaled to fill and centre-cropped — which is what
 * someone dropping a landscape behind a portrait expects.
 */
export function compositeOverPhoto(
  image: ImageData,
  m: Matte,
  backdrop: ImageData,
): ImageData {
  const { width: w, height: h } = image;
  if (m.width !== w || m.height !== h) {
    throw new Error(
      `matte: matte is ${m.width}x${m.height} but the photo is ${w}x${h}.`,
    );
  }
  const src = image.data;
  const out = new Uint8ClampedArray(src.length);

  const bw = backdrop.width;
  const bh = backdrop.height;
  const scale = Math.max(w / bw, h / bh);
  const offX = (bw * scale - w) / 2;
  const offY = (bh * scale - h) / 2;
  const bd = backdrop.data;

  for (let y = 0; y < h; y++) {
    const sy = Math.min(bh - 1, Math.max(0, Math.floor((y + offY) / scale)));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(bw - 1, Math.max(0, Math.floor((x + offX) / scale)));
      const bi = (sy * bw + sx) * 4;
      const i = (y * w + x) * 4;
      const t = m.data[y * w + x] / 255;
      out[i] = bd[bi] + (src[i] - bd[bi]) * t;
      out[i + 1] = bd[bi + 1] + (src[i + 1] - bd[bi + 1]) * t;
      out[i + 2] = bd[bi + 2] + (src[i + 2] - bd[bi + 2]) * t;
      out[i + 3] = 255;
    }
  }
  return new ImageData(out, w, h);
}
