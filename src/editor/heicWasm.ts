/**
 * The WebAssembly route to HEIC pixels, and the only module that knows the
 * decoder exists.
 *
 * It is a separate module from `heic.ts` on purpose: `heic.ts` reaches it with
 * a dynamic `import()`, so the bundler puts it in its own chunk and a visitor
 * who never opens a HEIC never fetches it. The worker it starts is not created
 * until the first decode, and the 1.5 MB of libheif the worker loads is not
 * fetched until the worker gets its first job. Three gates, all of them shut
 * until a HEIC actually arrives.
 */

const WORKER_URL = "/workers/heic-worker.js";

/** Free the worker (and the ~16 MB of wasm heap behind it) after a quiet spell. */
const IDLE_MS = 90_000;

export type WorkerDecoded = {
  bitmap: ImageBitmap;
  width: number;
  height: number;
  total: number;
};

type Reply = {
  id: number;
  ok: boolean;
  error?: string;
  width?: number;
  height?: number;
  total?: number;
  bitmap?: ImageBitmap | null;
  data?: ArrayBuffer | null;
};

type Pending = {
  resolve: (value: WorkerDecoded) => void;
  reject: (reason: Error) => void;
};

let worker: Worker | null = null;
let nextId = 1;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
const pending = new Map<number, Pending>();

function failAll(message: string) {
  for (const p of pending.values()) p.reject(new Error(message));
  pending.clear();
}

function stopWorker() {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  worker?.terminate();
  worker = null;
}

function scheduleIdleStop() {
  if (idleTimer !== null) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (pending.size === 0) stopWorker();
  }, IDLE_MS);
}

function getWorker(): Worker {
  if (worker) return worker;
  // A classic worker, not a module one: it reaches libheif with
  // importScripts(), which keeps the library a separate unmodified file
  // instead of something a bundler has rewritten. See the worker's own notes.
  const w = new Worker(WORKER_URL);
  w.onmessage = (event: MessageEvent<Reply>) => {
    const msg = event.data;
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    scheduleIdleStop();
    if (!msg.ok) {
      entry.reject(new Error(msg.error ?? "The HEIC decoder failed."));
      return;
    }
    const width = msg.width ?? 0;
    const height = msg.height ?? 0;
    const total = msg.total ?? 1;
    if (msg.bitmap) {
      entry.resolve({ bitmap: msg.bitmap, width, height, total });
      return;
    }
    if (msg.data) {
      // Fallback path: the worker could not make an ImageBitmap, so it sent
      // raw RGBA and we pay for the wrap here.
      const image = new ImageData(new Uint8ClampedArray(msg.data), width, height);
      createImageBitmap(image).then(
        (bitmap) => entry.resolve({ bitmap, width, height, total }),
        (err: unknown) =>
          entry.reject(err instanceof Error ? err : new Error(String(err))),
      );
      return;
    }
    entry.reject(new Error("The HEIC decoder returned no pixels."));
  };
  w.onerror = () => {
    // The usual cause is the worker script or /vendor/libheif being missing.
    failAll(
      "The HEIC decoder could not be started. Check that this page is being served over http(s) rather than opened from a file.",
    );
    stopWorker();
  };
  worker = w;
  return w;
}

/** Decode a HEIC file off the main thread. Rejects with a readable message. */
export async function decodeHeicInWorker(file: File): Promise<WorkerDecoded> {
  const bytes = await file.arrayBuffer();
  const w = getWorker();
  const id = nextId++;
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  return new Promise<WorkerDecoded>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    // The buffer is transferred, not copied: a 12 MP HEIC is a few megabytes
    // and the main thread has no further use for it.
    w.postMessage({ id, bytes }, [bytes]);
  });
}

/** Drop the worker now. Exposed for tests and for pages that unmount for good. */
export function releaseHeicWorker() {
  failAll("The HEIC decoder was shut down.");
  stopWorker();
}
