/**
 * Reload safety for the video editor.
 *
 * Same shape as `src/editor/storage.ts`: the recipe and the bytes live apart
 * in the one `epv` IndexedDB on the user's own device, so an autosave after
 * nudging a crop handle rewrites a few kilobytes of JSON instead of
 * re-serialising a gigabyte of video. Nothing is uploaded; there is no server.
 *
 * Two decisions are worth calling out.
 *
 * First, the database is opened *without* a version to discover what version
 * is already there, and only then reopened one higher to add the `video`
 * store. Hard-coding a version would either clobber the photo editor's store
 * or fail outright on a machine where the other editor got there first.
 *
 * Second, media is big enough to fill a disk. Bytes are refused past a cap and
 * the refusal is reported back through the return value rather than thrown —
 * the project JSON is still saved, so the session restores with the edit
 * decisions intact and the user only has to re-pick the file.
 */
import { migrateProject } from "./project";
import type { MediaAsset, Project } from "./types";

const DB = "epv";
const STORE = "video";
const PHOTO_STORE = "photo";
const PROJECT_KEY = "project";
const BYTES_KEY = "bytes";
const blobKey = (id: string) => `vid:${id}`;

/** Refuse to hold more than this much media. Roughly two gigabytes. */
export const MAX_STORED_BYTES = 2 * 1024 * 1024 * 1024;

export type SaveOutcome =
  | { ok: true; savedAt: number }
  | { ok: false; reason: "unavailable" | "quota" | "too-large"; message: string };

export type RestoredProject = {
  project: Project;
  /** Source bytes by asset id. The caller owns these. */
  blobs: Map<string, Blob>;
  /** Assets whose bytes were not stored; the user must re-pick these files. */
  missing: string[];
  savedAt: number;
};

type StoredRecord = { project: unknown; savedAt: number };
type ByteIndex = Record<string, number>;

/* ---------------------------------------------------------------------------
   IndexedDB plumbing
--------------------------------------------------------------------------- */

function openAt(version?: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = version === undefined ? indexedDB.open(DB) : indexedDB.open(DB, version);
    req.onupgradeneeded = () => {
      const db = req.result;
      // Create only what is missing: the photo editor's store must survive.
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      if (!db.objectStoreNames.contains(PHOTO_STORE)) db.createObjectStore(PHOTO_STORE);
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

function put(db: IDBDatabase, key: string, value: unknown) {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("aborted"));
    tx.onerror = () => reject(tx.error ?? new Error("write failed"));
  });
}

function get<T>(db: IDBDatabase, key: string) {
  return new Promise<T | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error ?? new Error("read failed"));
  });
}

function del(db: IDBDatabase, keys: string[]) {
  return new Promise<void>((resolve) => {
    const tx = db.transaction(STORE, "readwrite");
    for (const k of keys) tx.objectStore(STORE).delete(k);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
    tx.onabort = () => resolve();
  });
}

function isQuotaError(e: unknown): boolean {
  return (
    typeof DOMException !== "undefined" &&
    e instanceof DOMException &&
    (e.name === "QuotaExceededError" || e.code === 22)
  );
}

/* ---------------------------------------------------------------------------
   Serialising
--------------------------------------------------------------------------- */

/** Object URLs die with the session, so they are never written down. */
function stripAsset(a: MediaAsset): MediaAsset {
  return a.url === "" && a.poster === null ? a : { ...a, url: "", poster: null };
}

/** The project as it goes to IndexedDB: structured-clone safe, no live URLs. */
export function storableProject(p: Project): Project {
  return { ...p, assets: p.assets.map(stripAsset) };
}

/** The project as it goes into a .epvproj file: plain JSON, no typed arrays. */
function jsonProject(p: Project): unknown {
  return {
    ...p,
    assets: p.assets.map(stripAsset),
    luts: p.luts.map((l) => ({ id: l.id, name: l.name, size: l.size, data: Array.from(l.data) })),
  };
}

/* ---------------------------------------------------------------------------
   Saving
--------------------------------------------------------------------------- */

/** Writes the edit decisions. Cheap; the caller debounces it. */
export async function saveProject(p: Project): Promise<SaveOutcome> {
  try {
    const db = await open();
    const record: StoredRecord = { project: storableProject(p), savedAt: Date.now() };
    await put(db, PROJECT_KEY, record);
    db.close();
    return { ok: true, savedAt: record.savedAt };
  } catch (e) {
    if (isQuotaError(e)) {
      return { ok: false, reason: "quota", message: "Out of storage space for the project." };
    }
    return { ok: false, reason: "unavailable", message: "This browser will not store the project." };
  }
}

async function byteIndex(db: IDBDatabase): Promise<ByteIndex> {
  const raw = await get<ByteIndex>(db, BYTES_KEY);
  return raw && typeof raw === "object" ? raw : {};
}

function totalBytes(index: ByteIndex, skip?: string): number {
  let sum = 0;
  for (const k of Object.keys(index)) {
    if (k === skip) continue;
    const v = index[k];
    if (typeof v === "number" && Number.isFinite(v)) sum += v;
  }
  return sum;
}

/**
 * Stores one source file's bytes. Called once, when the file is opened.
 * Refuses rather than filling the disk; the project is still restorable
 * without it.
 */
export async function saveAssetBlob(id: string, blob: Blob): Promise<SaveOutcome> {
  try {
    const db = await open();
    const index = await byteIndex(db);
    if (totalBytes(index, id) + blob.size > MAX_STORED_BYTES) {
      db.close();
      return {
        ok: false,
        reason: "too-large",
        message: `Not keeping ${Math.round(blob.size / 1e6)} MB offline — the editor caches at most ${Math.round(MAX_STORED_BYTES / 1e9)} GB. Your edit is still saved; you will be asked for the file again after a reload.`,
      };
    }
    await put(db, blobKey(id), blob);
    index[id] = blob.size;
    await put(db, BYTES_KEY, index);
    db.close();
    return { ok: true, savedAt: Date.now() };
  } catch (e) {
    if (isQuotaError(e)) {
      return {
        ok: false,
        reason: "quota",
        message: "The browser ran out of storage, so this file will not survive a reload.",
      };
    }
    return { ok: false, reason: "unavailable", message: "This browser will not store media offline." };
  }
}

export async function forgetAsset(id: string): Promise<void> {
  try {
    const db = await open();
    await del(db, [blobKey(id)]);
    const index = await byteIndex(db);
    delete index[id];
    await put(db, BYTES_KEY, index);
    db.close();
  } catch {
    // Nothing to do; stale bytes are harmless.
  }
}

export async function clearProject(): Promise<void> {
  try {
    const db = await open();
    const index = await byteIndex(db);
    const keys = [PROJECT_KEY, BYTES_KEY, ...Object.keys(index).map(blobKey)];
    await del(db, keys);
    db.close();
  } catch {
    // ignore
  }
}

/* ---------------------------------------------------------------------------
   Loading
--------------------------------------------------------------------------- */

/**
 * Restores the last session. Assets whose bytes are still here get a fresh
 * object URL; the rest come back with an empty `url` and are named in
 * `missing` so the UI can offer to relink them.
 */
export async function loadProject(): Promise<RestoredProject | null> {
  try {
    const db = await open();
    const record = await get<StoredRecord>(db, PROJECT_KEY);
    if (!record || !record.project) {
      db.close();
      return null;
    }
    const project = migrateProject(record.project);
    const blobs = new Map<string, Blob>();
    const missing: string[] = [];
    const assets: MediaAsset[] = [];
    for (const asset of project.assets) {
      const blob = await get<Blob>(db, blobKey(asset.id));
      if (blob instanceof Blob) {
        blobs.set(asset.id, blob);
        assets.push({ ...asset, url: URL.createObjectURL(blob) });
      } else {
        missing.push(asset.id);
        assets.push({ ...asset, url: "" });
      }
    }
    db.close();
    return {
      project: { ...project, assets },
      blobs,
      missing,
      savedAt: typeof record.savedAt === "number" ? record.savedAt : Date.now(),
    };
  } catch {
    return null;
  }
}

/** Re-points a restored asset at a file the user picked again. */
export async function relinkAsset(id: string, blob: Blob): Promise<{ url: string; stored: SaveOutcome }> {
  const stored = await saveAssetBlob(id, blob);
  return { url: URL.createObjectURL(blob), stored };
}

/* ---------------------------------------------------------------------------
   Quota
--------------------------------------------------------------------------- */

export async function requestPersistence(): Promise<boolean> {
  try {
    if (navigator.storage?.persist) return await navigator.storage.persist();
  } catch {
    // ignore
  }
  return false;
}

export type Usage = {
  /** Bytes the origin is using, as the browser reports it. */
  used: number;
  /** Bytes the origin may use. 0 when the browser will not say. */
  quota: number;
  /** Bytes of media this editor has cached. */
  cached: number;
  /** Our own cap, so the UI can draw the right bar. */
  cap: number;
  /** True when the browser promised not to evict us. */
  persisted: boolean;
};

/** What is left, so the UI can warn before a 4 GB import fails. */
export async function estimateUsage(): Promise<Usage> {
  let used = 0;
  let quota = 0;
  let persisted = false;
  try {
    if (navigator.storage?.estimate) {
      const e = await navigator.storage.estimate();
      used = e.usage ?? 0;
      quota = e.quota ?? 0;
    }
    if (navigator.storage?.persisted) persisted = await navigator.storage.persisted();
  } catch {
    // Reporting is best-effort; a missing estimate is not an error.
  }
  let cached = 0;
  try {
    const db = await open();
    cached = totalBytes(await byteIndex(db));
    db.close();
  } catch {
    // ignore
  }
  return { used, quota, cached, cap: MAX_STORED_BYTES, persisted };
}

/** True when `extra` more bytes would go past our cap or the browser's. */
export async function canStore(extra: number): Promise<{ ok: boolean; message: string | null }> {
  const u = await estimateUsage();
  if (u.cached + extra > MAX_STORED_BYTES) {
    return { ok: false, message: "Past the editor's 2 GB offline cache — the file will work now but not survive a reload." };
  }
  if (u.quota > 0 && u.used + extra > u.quota * 0.95) {
    return { ok: false, message: "Nearly out of browser storage for this site." };
  }
  return { ok: true, message: null };
}

/* ---------------------------------------------------------------------------
   The .epvproj file — edit decisions the user can keep
--------------------------------------------------------------------------- */

export const PROJECT_FILE_EXT = ".epvproj";

export function exportProjectFile(p: Project): Blob {
  const payload = {
    format: "epvproj",
    formatVersion: 1,
    savedAt: new Date().toISOString(),
    project: jsonProject(p),
  };
  return new Blob([JSON.stringify(payload)], { type: "application/json" });
}

/** Reads a .epvproj back. Rejects only when the file is not JSON at all. */
export async function importProjectFile(file: Blob): Promise<Project> {
  const text = await file.text();
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("That file is not an EPV project.");
  }
  if (raw && typeof raw === "object" && "project" in raw) {
    return migrateProject((raw as { project: unknown }).project);
  }
  // `migrateProject` is deliberately forgiving — it has to be, to open a file
  // written by an older version — so it turns `{}` into a valid empty project
  // rather than refusing. That is right for a project file and wrong for
  // arbitrary JSON, so the shape is checked before it gets there.
  if (!looksLikeProject(raw)) throw new Error("That file is not an EPV project.");
  return migrateProject(raw);
}

/** A project has at least one of the fields only a project would carry. */
function looksLikeProject(raw: unknown): boolean {
  if (!raw || typeof raw !== "object") return false;
  const o = raw as Record<string, unknown>;
  return (
    Array.isArray(o.tracks) ||
    Array.isArray(o.assets) ||
    Array.isArray(o.overlays) ||
    (typeof o.width === "number" && typeof o.height === "number")
  );
}

/** Convenience for the save button; the caller revokes the URL. */
export function projectFileName(p: Project): string {
  const safe = p.name.replace(/[^\w\-. ]+/g, "").trim() || "project";
  return `${safe}${PROJECT_FILE_EXT}`;
}
