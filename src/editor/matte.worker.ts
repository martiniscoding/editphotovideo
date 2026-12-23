/**
 * The MODNet worker.
 *
 * Everything expensive lives here so the page keeps painting: the weights
 * download, the onnxruntime-web session compile, and the inference itself,
 * which on the single-threaded wasm backend is several seconds of unbroken
 * compute. On the main thread that is a frozen tab; the progress bar the user
 * is watching would be the first thing to stop moving.
 *
 * The runtime is imported dynamically, on the first message and never before,
 * so a visitor who only reads the page downloads none of it. The wasm binary
 * is pulled from /ort/ on our own origin — onnxruntime-web defaults to a
 * jsDelivr URL, and a surprise request to a CDN is exactly what this site
 * tells people it does not do.
 *
 * See matte.ts for the protocol; this file is the other end of it.
 */

import type { InferenceSession, Tensor } from "onnxruntime-web";

/* The worker globals, without pulling in the webworker lib (which collides
   with "dom" in this project's tsconfig). */
type WorkerScope = {
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
  onmessage: ((e: MessageEvent) => void) | null;
};
const ctx = self as unknown as WorkerScope;

/* ------------------------------------------------------------- protocol -- */

type Inbound =
  | { type: "prefetch"; id: number; url: string }
  | { type: "run"; id: number; url: string; rgba: ArrayBuffer; width: number; height: number }
  | { type: "cancel"; id: number };

type Stage = "download" | "compile" | "preprocess" | "run" | "resample" | "done";

function progress(id: number, stage: Stage, message: string, loaded?: number, total?: number) {
  ctx.postMessage({ type: "progress", id, stage, message, loaded, total });
}

function fail(id: number, e: unknown) {
  const message =
    e instanceof Error ? e.message : typeof e === "string" ? e : "The model failed to run.";
  ctx.postMessage({ type: "error", id, message });
}

/* ------------------------------------------------------- model constants -- */

/**
 * MODNet's published preprocessing, from the model's own preprocessor_config:
 * resize so the short edge is 512, keep the aspect ratio, round both sides to
 * a multiple of 32 (the backbone downsamples by 32), and normalise to -1..1.
 * Feeding it anything else is possible and measurably worse.
 */
const SHORT_EDGE = 512;
const DIVISIBILITY = 32;
/** A bound on compute for extreme aspect ratios; an ordinary 3:2 photo never reaches it. */
const MAX_EDGE = 1024;

const CACHE_NAME = "epv-models-v1";
/** The wasm runtime, cached by hand for the same reason the weights are: so the
    second visit costs nothing even if the host forgets a Cache-Control header. */
/* Model and runtime paths carry a version, so a far-future `immutable`
   cache header is safe on them: the URL changes when the bytes do, and a
   browser that cached the old one is never asked to revalidate the new.
   Without that, `immutable` would mean a model fix could never reach anyone
   who had already visited.

   The directory for each model is the first 8 hex of its sha256; the
   runtime's is the onnxruntime-web package version. REPLACING EITHER FILE
   MEANS CHANGING ITS DIRECTORY TOO -- otherwise caches keep serving the old
   bytes from the same URL, which is the exact failure this guards against. */
const WASM_URL = "/ort/1.31.1/ort-wasm-simd-threaded.wasm";

/* ---------------------------------------------------------------- state -- */

type OrtModule = typeof import("onnxruntime-web");

let ortPromise: Promise<OrtModule> | null = null;
let session: InferenceSession | null = null;
let sessionUrl: string | null = null;
const cancelled = new Set<number>();

async function ort(id: number, signalCancelled: () => boolean): Promise<OrtModule> {
  if (!ortPromise) {
    ortPromise = (async () => {
      // The wasm-only build: no WebGL, no WebGPU. One backend that behaves the
      // same in every browser beats a fast path that silently differs, and the
      // WebGPU binary is twice the download for a tool used once or twice.
      const mod = (await import("onnxruntime-web/wasm")) as unknown as OrtModule;
      mod.env.wasm.wasmPaths = "/ort/1.31.1/";
      // Hand onnxruntime the binary rather than letting it fetch: it goes
      // through the same cache as the weights, so a return visit downloads
      // nothing at all, and it can never reach for the default jsDelivr URL.
      mod.env.wasm.wasmBinary = new Uint8Array(
        await fetchBytes(id, WASM_URL, "Downloading the engine", signalCancelled),
      );
      // SharedArrayBuffer needs COOP/COEP, which this site deliberately does
      // not send (it would block cross-origin embeds). Without it there is one
      // thread, and claiming more just makes onnxruntime fall back noisily.
      mod.env.wasm.numThreads = 1;
      mod.env.wasm.proxy = false;
      mod.env.logLevel = "error";
      return mod;
    })();
  }
  return ortPromise;
}

/**
 * Fetch the weights, reporting bytes as they arrive, and keep them in the
 * Cache API so this is once per device rather than once per visit.
 */
async function fetchBytes(
  id: number,
  url: string,
  label: string,
  signalCancelled: () => boolean,
): Promise<ArrayBuffer> {
  let cache: Cache | null = null;
  if (typeof caches !== "undefined") {
    try {
      cache = await caches.open(CACHE_NAME);
      const hit = await cache.match(url);
      if (hit) {
        progress(id, "download", `${label} — already on this device`, 1, 1);
        return await hit.arrayBuffer();
      }
    } catch {
      cache = null; // No cache available; download every time instead of failing.
    }
  }

  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} could not be loaded (HTTP ${res.status}).`);

  // Content-Length is the compressed length when the host gzips, which is the
  // number the user is actually waiting on, so it is the right one to show.
  const header = res.headers.get("content-length");
  const total = header ? Number(header) : undefined;

  let bytes: ArrayBuffer;
  if (res.body) {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (signalCancelled()) {
        await reader.cancel();
        throw new Error("Cancelled.");
      }
      chunks.push(value);
      loaded += value.byteLength;
      progress(id, "download", label, loaded, total);
    }
    const joined = new Uint8Array(loaded);
    let at = 0;
    for (const c of chunks) {
      joined.set(c, at);
      at += c.byteLength;
    }
    bytes = joined.buffer;
  } else {
    bytes = await res.arrayBuffer();
  }

  if (cache) {
    try {
      // Store a copy: `bytes` is about to be handed to onnxruntime.
      await cache.put(url, new Response(bytes.slice(0), { headers: res.headers }));
    } catch {
      /* Over quota, or private mode. The model still works, it just re-downloads. */
    }
  }
  return bytes;
}

async function getSession(
  id: number,
  url: string,
  signalCancelled: () => boolean,
): Promise<InferenceSession> {
  if (session && sessionUrl === url) return session;
  if (session) {
    await session.release();
    session = null;
    sessionUrl = null;
  }
  // Runtime first, so the two downloads are reported in the order they happen.
  const mod = await ort(id, signalCancelled);
  const weights = await fetchBytes(id, url, "Downloading the model", signalCancelled);
  progress(id, "compile", "Preparing the model");
  const s = await mod.InferenceSession.create(new Uint8Array(weights), {
    executionProviders: ["wasm"],
    graphOptimizationLevel: "all",
  });
  session = s;
  sessionUrl = url;
  return s;
}

/* -------------------------------------------------------------- resizing -- */

/** The size the model is actually fed, from the photo's size. */
function modelSize(w: number, h: number): { mw: number; mh: number } {
  const short = Math.min(w, h);
  let s = SHORT_EDGE / short;
  if (Math.max(w, h) * s > MAX_EDGE) s = MAX_EDGE / Math.max(w, h);
  const snap = (v: number) =>
    Math.max(DIVISIBILITY, Math.round((v * s) / DIVISIBILITY) * DIVISIBILITY);
  return { mw: snap(w), mh: snap(h) };
}

/**
 * Area-average downsample straight into the normalised NCHW tensor.
 *
 * Bilinear sampling a 5500 px photo down to 768 px throws away all but one
 * pixel in seven and aliases hair into stripes, which the model then mattes
 * as stripes. Averaging the whole source box is both more correct and, done
 * this way, a single pass over the source pixels.
 */
function toTensorData(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  mw: number,
  mh: number,
): Float32Array {
  const plane = mw * mh;
  const out = new Float32Array(plane * 3);
  const xScale = w / mw;
  const yScale = h / mh;

  for (let y = 0; y < mh; y++) {
    const y0 = Math.floor(y * yScale);
    const y1 = Math.max(y0 + 1, Math.min(h, Math.ceil((y + 1) * yScale)));
    for (let x = 0; x < mw; x++) {
      const x0 = Math.floor(x * xScale);
      const x1 = Math.max(x0 + 1, Math.min(w, Math.ceil((x + 1) * xScale)));
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let sy = y0; sy < y1; sy++) {
        let i = (sy * w + x0) * 4;
        for (let sx = x0; sx < x1; sx++, i += 4) {
          r += rgba[i];
          g += rgba[i + 1];
          b += rgba[i + 2];
          n++;
        }
      }
      const p = y * mw + x;
      // (v/255 - 0.5) / 0.5, i.e. straight to -1..1, in one multiply.
      out[p] = (r / n) * (2 / 255) - 1;
      out[plane + p] = (g / n) * (2 / 255) - 1;
      out[2 * plane + p] = (b / n) * (2 / 255) - 1;
    }
  }
  return out;
}

/**
 * Bilinear upsample of the alpha plane back to the photo's real size.
 *
 * Nearest-neighbour here is immediately visible: a hard cut-out gets a stepped
 * edge at every scale factor above about two, and this one is usually seven.
 */
function upsampleAlpha(
  src: Float32Array,
  mw: number,
  mh: number,
  w: number,
  h: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h);
  const xScale = mw / w;
  const yScale = mh / h;
  for (let y = 0; y < h; y++) {
    const fy = Math.min(mh - 1, Math.max(0, (y + 0.5) * yScale - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(mh - 1, y0 + 1);
    const ty = fy - y0;
    const row0 = y0 * mw;
    const row1 = y1 * mw;
    const dst = y * w;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(mw - 1, Math.max(0, (x + 0.5) * xScale - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(mw - 1, x0 + 1);
      const tx = fx - x0;
      const a = src[row0 + x0] + (src[row0 + x1] - src[row0 + x0]) * tx;
      const b = src[row1 + x0] + (src[row1 + x1] - src[row1 + x0]) * tx;
      // The model's output is a probability in 0..1; anything outside is noise.
      const v = a + (b - a) * ty;
      out[dst + x] = v <= 0 ? 0 : v >= 1 ? 255 : v * 255;
    }
  }
  return out;
}

/* ----------------------------------------------------------------- main -- */

async function run(msg: Extract<Inbound, { type: "run" }>): Promise<void> {
  const { id, url, width: w, height: h } = msg;
  const isCancelled = () => cancelled.has(id);

  const s = await getSession(id, url, isCancelled);
  if (isCancelled()) throw new Error("Cancelled.");

  progress(id, "preprocess", "Reading the photo");
  const rgba = new Uint8ClampedArray(msg.rgba);
  const { mw, mh } = modelSize(w, h);
  const data = toTensorData(rgba, w, h, mw, mh);

  if (isCancelled()) throw new Error("Cancelled.");
  progress(id, "run", `Finding the person (${mw}x${mh})`);

  const mod = await ort(id, isCancelled);
  const input = new mod.Tensor("float32", data, [1, 3, mh, mw]);
  const outputs = await s.run({ [s.inputNames[0]]: input });
  const tensor = outputs[s.outputNames[0]] as Tensor;
  const raw = tensor.data as Float32Array;
  if (raw.length !== mw * mh) {
    throw new Error(
      `The model returned ${raw.length} values but ${mw * mh} were expected.`,
    );
  }

  if (isCancelled()) throw new Error("Cancelled.");
  progress(id, "resample", "Scaling the matte to full resolution");
  const alpha = upsampleAlpha(raw, mw, mh, w, h);

  progress(id, "done", "Done");
  const buf = alpha.buffer as ArrayBuffer;
  ctx.postMessage({ type: "result", id, alpha: buf, width: w, height: h }, [buf]);
}

ctx.onmessage = async (e: MessageEvent<Inbound>) => {
  const msg = e.data;
  if (msg.type === "cancel") {
    cancelled.add(msg.id);
    return;
  }
  try {
    if (msg.type === "prefetch") {
      await getSession(msg.id, msg.url, () => cancelled.has(msg.id));
      progress(msg.id, "done", "Ready");
      ctx.postMessage({ type: "prefetched", id: msg.id });
    } else {
      await run(msg);
    }
  } catch (err) {
    fail(msg.id, err);
  } finally {
    cancelled.delete(msg.id);
  }
};
