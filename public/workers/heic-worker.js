/*
 * HEIC decode worker.
 *
 * A 12 MP HEIC takes one to three seconds to decode, which is far too long to
 * spend on the main thread: the page would stop painting, the drop zone would
 * stop responding and the tab would be flagged as unresponsive. So the whole
 * libheif run happens here and only pixels cross back.
 *
 * This file is deliberately plain JavaScript served straight out of `public/`
 * rather than a bundled module, for two reasons:
 *
 *  1. LGPL. `libheif.js` and `libheif.wasm` must stay a separate, unmodified,
 *     dynamically loaded artifact that someone can swap for their own build.
 *     `importScripts()` of a fixed URL is exactly that — no bundler ever sees
 *     the library, so it cannot be inlined, minified or merged into a chunk.
 *  2. `output: "export"`. A static build has no server and no module graph
 *     rewriting to rely on; a file in `public/` is copied to `out/` verbatim
 *     and is reachable at the same URL in dev and in production.
 *
 * Nothing here is loaded until the first HEIC actually arrives: the client
 * (src/editor/heic.ts) does not construct the Worker until it has a HEIC in
 * hand, and this script does not call importScripts() until its first job.
 */

/* global importScripts, libheif */

"use strict";

const LIBHEIF_JS = "/vendor/libheif/libheif.js";
const LIBHEIF_WASM = "/vendor/libheif/libheif.wasm";

/** The initialised emscripten module, or the promise that is making one. */
let modulePromise = null;

function loadLibheif() {
  if (modulePromise) return modulePromise;
  modulePromise = new Promise((resolve, reject) => {
    try {
      // Fetches ~91 KB of glue. The 1.4 MB .wasm follows, via locateFile.
      importScripts(LIBHEIF_JS);
    } catch (err) {
      reject(new Error("Could not load the HEIC decoder: " + String(err)));
      return;
    }
    if (typeof libheif !== "function") {
      reject(new Error("The HEIC decoder loaded but did not register itself."));
      return;
    }
    let settled = false;
    let ready = false;
    let mod = null;
    // emscripten can call onRuntimeInitialized from inside the factory call,
    // before it has returned the module — so readiness and the module arrive
    // in either order, and whichever lands second does the resolving.
    const settle = () => {
      if (settled || !ready || !mod) return;
      settled = true;
      resolve(mod);
    };
    mod = libheif({
      // importScripts() leaves the module resolving relative paths against the
      // worker's own URL, which is a different directory. Be explicit.
      locateFile: (path) => (path.endsWith(".wasm") ? LIBHEIF_WASM : path),
      onRuntimeInitialized: () => {
        ready = true;
        settle();
      },
      onAbort: (what) => {
        if (settled) return;
        settled = true;
        reject(new Error("The HEIC decoder failed to start: " + String(what)));
      },
    });
    if (mod && mod.calledRun) ready = true;
    settle();
  });
  // A failed load must not be cached as a permanent failure: a flaky network
  // on the first HEIC should not poison every later one.
  modulePromise.catch(() => {
    modulePromise = null;
  });
  return modulePromise;
}

/** libheif hands pixels back through a callback; make it a promise. */
function renderTo(image, imageData) {
  return new Promise((resolve, reject) => {
    try {
      image.display(imageData, (out) => {
        if (!out) reject(new Error("The HEIC image could not be rendered."));
        else resolve(out);
      });
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

/**
 * Pick the image to hand back from a container that may hold several.
 *
 * Live Photos, bursts and depth/HDR captures are all multi-image HEICs. The
 * still that the person thinks of as "the photo" is the primary item, which
 * libheif flags; everything else is an auxiliary frame. We decode only the
 * primary — decoding a 10-frame burst to hand back one still would cost ten
 * times the time and memory for nothing — but we count the rest and say so,
 * so the UI can tell the truth rather than silently dropping frames.
 */
function pickPrimary(images) {
  for (let i = 0; i < images.length; i++) {
    try {
      if (images[i].is_primary()) return i;
    } catch {
      /* older builds may not expose it; fall through to index 0 */
    }
  }
  return 0;
}

async function decode(bytes) {
  const mod = await loadLibheif();
  const decoder = new mod.HeifDecoder();
  let images = [];
  try {
    images = decoder.decode(new Uint8Array(bytes));
  } catch (err) {
    throw new Error("This file is not a HEIC image we can read: " + String(err));
  }
  if (!images || images.length === 0) {
    throw new Error(
      "No image was found inside this HEIC file. It may be damaged, or it may be a video rather than a photo.",
    );
  }

  const index = pickPrimary(images);
  const image = images[index];
  const width = image.get_width();
  const height = image.get_height();
  if (!width || !height) throw new Error("This HEIC file reports no image size.");

  try {
    const imageData = new ImageData(width, height);
    await renderTo(image, imageData);

    // Hand back an ImageBitmap when we can: it is a transferable GPU-ready
    // object, so the main thread does no decoding work at all. If a browser
    // will not make one in a worker, transfer the raw buffer instead.
    let bitmap = null;
    if (typeof createImageBitmap === "function") {
      try {
        bitmap = await createImageBitmap(imageData);
      } catch {
        bitmap = null;
      }
    }
    if (bitmap) {
      return {
        payload: { width, height, total: images.length, bitmap, data: null },
        transfer: [bitmap],
      };
    }
    return {
      payload: { width, height, total: images.length, bitmap: null, data: imageData.data.buffer },
      transfer: [imageData.data.buffer],
    };
  } finally {
    for (const img of images) {
      try {
        img.free();
      } catch {
        /* already freed */
      }
    }
  }
}

self.onmessage = (event) => {
  const msg = event.data;
  if (!msg || typeof msg.id !== "number") return;
  decode(msg.bytes).then(
    (result) => {
      self.postMessage({ id: msg.id, ok: true, ...result.payload }, result.transfer);
    },
    (err) => {
      self.postMessage({
        id: msg.id,
        ok: false,
        error: err && err.message ? err.message : String(err),
      });
    },
  );
};
