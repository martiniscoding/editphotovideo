/**
 * The waveform cache.
 *
 * Recomputing a peak envelope on every reload is the slowest thing in the
 * editor — a 40-minute interview costs seconds before the timeline can draw —
 * so the envelope is kept in IndexedDB, keyed by file size + name + duration.
 *
 * The one decision that needs explaining is which database. The brief is to
 * live in the existing `epv` database beside the photo editor, and we do — but
 * only if the store is already there. `src/editor/storage.ts` opens `epv` with
 * a hard-coded version of 1, and bumping the database to version 2 from here
 * would make every one of its opens fail with a VersionError: photo autosave
 * would quietly stop working. So this module opens `epv` at whatever version
 * it is, uses a `wave` store when it finds one, and otherwise keeps its
 * records in a sibling `epv-wave` database. The day `storage.ts` creates
 * `wave` in its own upgrade handler, this picks it up with no migration and
 * the sibling can be deleted.
 */

const MAIN_DB = "epv";
const SIDE_DB = "epv-wave";
const STORE = "wave";
/** Envelopes kept before the oldest are dropped. ~1 MB each at 4096 buckets. */
const MAX_ENTRIES = 160;

export type WaveRecord = { wave: Float32Array; buckets: number; at: number };

type Handle = { db: IDBDatabase | null; store: string };

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function openExisting(name: string): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    let r: IDBOpenDBRequest;
    try {
      r = indexedDB.open(name);
    } catch {
      resolve(null);
      return;
    }
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => resolve(null);
    r.onblocked = () => resolve(null);
  });
}

function openSide(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    let r: IDBOpenDBRequest;
    try {
      r = indexedDB.open(SIDE_DB, 1);
    } catch {
      resolve(null);
      return;
    }
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains(STORE)) {
        r.result.createObjectStore(STORE);
      }
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => resolve(null);
    r.onblocked = () => resolve(null);
  });
}

async function openHandle(): Promise<Handle> {
  if (typeof indexedDB === "undefined") return { db: null, store: STORE };
  const main = await openExisting(MAIN_DB);
  if (main) {
    if (main.objectStoreNames.contains(STORE)) return { db: main, store: STORE };
    main.close();
  }
  return { db: await openSide(), store: STORE };
}

/* ---------------------------------------------------------------------------
   Keys
--------------------------------------------------------------------------- */

/** FNV-1a. Not a security hash; it only has to separate one file from another. */
function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

export type WaveKeyInput = { size: number; name: string; duration: number };

/**
 * Identity of a waveform: the file's size, name and duration, plus the bucket
 * count it was computed at. Two different files agreeing on all four is not a
 * case worth defending against — the worst outcome is a wrong grey shape.
 */
export function waveKey(input: WaveKeyInput, buckets: number): string {
  const d = Math.round(input.duration * 1000);
  return `w:${fnv1a(`${input.size}|${input.name}|${d}`)}:${buckets}`;
}

/* ---------------------------------------------------------------------------
   The cache
--------------------------------------------------------------------------- */

export type WaveformCache = {
  /** False when IndexedDB is unavailable; the cache then lives in memory only. */
  readonly persistent: boolean;
  key(input: WaveKeyInput, buckets: number): string;
  get(key: string): Promise<Float32Array | null>;
  put(key: string, wave: Float32Array, buckets: number): Promise<void>;
  remove(key: string): Promise<void>;
  clear(): Promise<void>;
  close(): void;
};

const memory = new Map<string, Float32Array>();

function memoryCache(): WaveformCache {
  return {
    persistent: false,
    key: waveKey,
    async get(k) {
      return memory.get(k) ?? null;
    },
    async put(k, wave) {
      memory.set(k, wave);
      if (memory.size > MAX_ENTRIES) {
        const first = memory.keys().next();
        if (!first.done) memory.delete(first.value);
      }
    },
    async remove(k) {
      memory.delete(k);
    },
    async clear() {
      memory.clear();
    },
    close() {},
  };
}

let shared: Promise<WaveformCache> | null = null;

/**
 * One cache per page. Opening IndexedDB per waveform would serialise every
 * lookup behind a connection, so the handle is shared and never closed until
 * `close()` is called explicitly.
 */
export function waveformCache(): Promise<WaveformCache> {
  if (!shared) shared = build();
  return shared;
}

async function build(): Promise<WaveformCache> {
  const handle = await openHandle();
  const db = handle.db;
  if (!db) return memoryCache();

  const tx = (mode: IDBTransactionMode) =>
    db.transaction(handle.store, mode).objectStore(handle.store);

  const prune = async () => {
    try {
      const store = tx("readwrite");
      const keys = await req(store.getAllKeys());
      if (keys.length <= MAX_ENTRIES) return;
      const records = await req(store.getAll());
      const aged = keys
        .map((k, i) => ({ k, at: (records[i] as WaveRecord | undefined)?.at ?? 0 }))
        .sort((a, b) => a.at - b.at)
        .slice(0, keys.length - MAX_ENTRIES);
      const wr = tx("readwrite");
      for (const e of aged) wr.delete(e.k);
    } catch {
      // A full or locked database is not a reason to stop drawing waveforms.
    }
  };

  return {
    persistent: true,
    key: waveKey,
    async get(key) {
      try {
        const rec = (await req(tx("readonly").get(key))) as WaveRecord | undefined;
        if (!rec || !rec.wave) return null;
        // Structured clone gives back a Float32Array; older records may be plain.
        return rec.wave instanceof Float32Array
          ? rec.wave
          : new Float32Array(rec.wave as ArrayLike<number>);
      } catch {
        return null;
      }
    },
    async put(key, wave, buckets) {
      try {
        const rec: WaveRecord = { wave, buckets, at: Date.now() };
        await req(tx("readwrite").put(rec, key) as IDBRequest<IDBValidKey>);
        void prune();
      } catch {
        // Quota denied (private windows). Silently fall back to recomputing.
      }
    },
    async remove(key) {
      try {
        await req(tx("readwrite").delete(key) as IDBRequest<undefined>);
      } catch {
        // ignore
      }
    },
    async clear() {
      try {
        await req(tx("readwrite").clear() as IDBRequest<undefined>);
      } catch {
        // ignore
      }
    },
    close() {
      try {
        db.close();
      } catch {
        // ignore
      }
      shared = null;
    },
  };
}
