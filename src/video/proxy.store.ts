/**
 * Where proxies are kept between sessions.
 *
 * Split out of `proxy.ts` so that file can stay about the transcode. The
 * shape is deliberately the same as `persist.ts`: the shared `epv` database
 * is opened *without* a version to discover what version is already there,
 * and only reopened one higher if our own store is missing. Pinning a version
 * here would either clobber the photo editor's store or fail outright on a
 * machine where it got there first.
 *
 * Proxies are a cache of files the user still has on disk, so the budget
 * evicts the oldest rather than refusing the newest — losing a proxy costs a
 * re-transcode, never any work.
 */

import type { MediaAsset } from "./types";

/** How much disk the proxy cache may take before it starts dropping old ones. */
export const MAX_PROXY_BYTES = 512 * 1024 * 1024;

/**
 * Keyed on the things that identify a file to a user — its byte count, its
 * name, its duration and its size — rather than a content hash, because
 * hashing a gigabyte to decide whether to transcode it costs as much as a
 * chunk of the transcode. A collision would mean showing the wrong proxy, so
 * the duration is included at millisecond precision: two different files with
 * the same name, the same byte count, the same pixel size and the same
 * duration to the millisecond are not a case worth more code.
 */
export function proxyKey(asset: MediaAsset): string {
  let h = 0x811c9dc5;
  const s = `${asset.size}:${asset.name}:${Math.round(asset.duration * 1000)}:${asset.width}x${asset.height}`;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return `${(h >>> 0).toString(36)}-${asset.size.toString(36)}`;
}

const DB = "epv";
const STORE = "videoproxy";
const INDEX_KEY = "index";
const recordKey = (hash: string) => `px:${hash}`;

export type ProxyRecord = {
  width: number;
  height: number;
  frameRate: number;
  duration: number;
  builtAt: number;
  blob: Blob;
};

type ProxyIndex = Record<string, { bytes: number; builtAt: number }>;

function openAt(version?: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = version === undefined ? indexedDB.open(DB) : indexedDB.open(DB, version);
    req.onupgradeneeded = () => {
      // Only our own store. Everything the photo and video editors already
      // put in this database must survive an upgrade we triggered.
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onblocked = () => reject(new Error("blocked"));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("open failed"));
  });
}

async function open(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") throw new Error("no indexedDB");
  const db = await openAt();
  if (db.objectStoreNames.contains(STORE)) return db;
  const version = db.version + 1;
  db.close();
  return openAt(version);
}

function put(db: IDBDatabase, key: string, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("aborted"));
    tx.onerror = () => reject(tx.error ?? new Error("write failed"));
  });
}

function get<T>(db: IDBDatabase, key: string): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error ?? new Error("read failed"));
  });
}

function del(db: IDBDatabase, keys: string[]): Promise<void> {
  return new Promise((resolve) => {
    const tx = db.transaction(STORE, "readwrite");
    for (const k of keys) tx.objectStore(STORE).delete(k);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
    tx.onabort = () => resolve();
  });
}

async function readIndex(db: IDBDatabase): Promise<ProxyIndex> {
  const raw = await get<ProxyIndex>(db, INDEX_KEY);
  return raw && typeof raw === "object" ? raw : {};
}

/** The cached proxy for this asset, or null. Never throws. */
export async function proxyFor(asset: MediaAsset): Promise<ProxyRecord | null> {
  try {
    const db = await open();
    const rec = await get<ProxyRecord>(db, recordKey(proxyKey(asset)));
    db.close();
    if (!rec || !(rec.blob instanceof Blob) || rec.blob.size === 0) return null;
    return rec;
  } catch {
    return null;
  }
}

/** Cache a proxy. Returns false when the browser refused to store it. */
export async function putProxy(asset: MediaAsset, rec: ProxyRecord): Promise<boolean> {
  try {
    const db = await open();
    const hash = proxyKey(asset);
    const index = await readIndex(db);

    // Make room oldest-first rather than refusing: a proxy is a cache, and
    // the file it stands in for is still on the user's disk.
    index[hash] = { bytes: rec.blob.size, builtAt: rec.builtAt };
    let total = 0;
    for (const k of Object.keys(index)) total += index[k].bytes;
    if (total > MAX_PROXY_BYTES) {
      const order = Object.keys(index)
        .filter((k) => k !== hash)
        .sort((a, b) => index[a].builtAt - index[b].builtAt);
      const drop: string[] = [];
      for (const k of order) {
        if (total <= MAX_PROXY_BYTES) break;
        total -= index[k].bytes;
        delete index[k];
        drop.push(recordKey(k));
      }
      if (drop.length > 0) await del(db, drop);
    }

    await put(db, recordKey(hash), rec);
    await put(db, INDEX_KEY, index);
    db.close();
    return true;
  } catch {
    return false;
  }
}

export async function dropProxy(asset: MediaAsset): Promise<void> {
  try {
    const db = await open();
    const hash = proxyKey(asset);
    await del(db, [recordKey(hash)]);
    const index = await readIndex(db);
    delete index[hash];
    await put(db, INDEX_KEY, index);
    db.close();
  } catch {
    // A stale proxy record is harmless.
  }
}

export type ProxyUsage = { bytes: number; count: number; cap: number };

export async function proxyUsage(): Promise<ProxyUsage> {
  try {
    const db = await open();
    const index = await readIndex(db);
    db.close();
    const keys = Object.keys(index);
    let bytes = 0;
    for (const k of keys) bytes += index[k].bytes;
    return { bytes, count: keys.length, cap: MAX_PROXY_BYTES };
  } catch {
    return { bytes: 0, count: 0, cap: MAX_PROXY_BYTES };
  }
}

/** Forget every cached proxy. For the storage panel. */
export async function clearProxies(): Promise<void> {
  try {
    const db = await open();
    const index = await readIndex(db);
    await del(db, [INDEX_KEY, ...Object.keys(index).map(recordKey)]);
    db.close();
  } catch {
    // ignore
  }
}

