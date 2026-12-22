/**
 * Reload safety.
 *
 * The edit recipe for every open photo, and the original file bytes, are kept
 * in IndexedDB on the user's own device. Nothing is uploaded; closing the tab
 * or reloading the page does not lose work.
 *
 * The index (names, order, recipes) and the image bytes are stored apart, so
 * an autosave after moving a slider rewrites a few kilobytes of JSON rather
 * than re-serialising every open photograph.
 */
import { migrateDoc, type Doc } from "./types";

const DB = "epv";
const STORE = "photo";
const INDEX_KEY = "session";
const LEGACY_KEY = "current";
const blobKey = (id: string) => `img:${id}`;

export type SessionEntry = { id: string; name: string; doc: Doc };
export type SessionIndex = { entries: SessionEntry[]; activeId: string; savedAt: number };
export type RestoredImage = { id: string; name: string; doc: Doc; blob: Blob };
export type RestoredSession = { images: RestoredImage[]; activeId: string; savedAt: number };

/**
 * The `epv` database is shared with the video editor, which adds stores of its
 * own and so raises the version number. Opening at a pinned version would then
 * fail with a VersionError and this editor would quietly stop restoring work,
 * so the version is never named: open whatever is there, and only bump when
 * the store this module needs is genuinely absent.
 */
function openAt(version?: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = version === undefined ? indexedDB.open(DB) : indexedDB.open(DB, version);
    req.onupgradeneeded = () => {
      // Create only what is missing: the video editor's stores must survive.
      if (!req.result.objectStoreNames.contains(STORE)) {
        req.result.createObjectStore(STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function open(): Promise<IDBDatabase> {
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
    tx.onerror = () => reject(tx.error);
  });
}

function get<T>(db: IDBDatabase, key: string) {
  return new Promise<T | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

function del(db: IDBDatabase, keys: string[]) {
  return new Promise<void>((resolve) => {
    const tx = db.transaction(STORE, "readwrite");
    for (const k of keys) tx.objectStore(STORE).delete(k);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

/** Stores the bytes of one opened photo. Called once, when it is opened. */
export async function saveImageBlob(id: string, blob: Blob) {
  try {
    const db = await open();
    await put(db, blobKey(id), blob);
    db.close();
  } catch {
    // Storage can be unavailable (private windows, denied quota). Never block editing.
  }
}

/** Stores the recipes. Cheap enough to run on every edit, debounced. */
export async function saveSession(entries: SessionEntry[], activeId: string) {
  try {
    const db = await open();
    const index: SessionIndex = { entries, activeId, savedAt: Date.now() };
    await put(db, INDEX_KEY, index);
    db.close();
    return index.savedAt;
  } catch {
    return null;
  }
}

export async function forgetImage(id: string) {
  try {
    const db = await open();
    await del(db, [blobKey(id)]);
    db.close();
  } catch {
    // ignore
  }
}

export async function loadSession(): Promise<RestoredSession | null> {
  try {
    const db = await open();
    const index = await get<SessionIndex>(db, INDEX_KEY);

    if (!index || !Array.isArray(index.entries) || index.entries.length === 0) {
      // Work saved by an earlier build used a single record.
      const legacy = await get<{ doc: unknown; blob: Blob; savedAt: number }>(db, LEGACY_KEY);
      db.close();
      if (!legacy?.blob) return null;
      const doc = migrateDoc(legacy.doc);
      if (!doc) return null;
      const id = "legacy";
      void saveImageBlob(id, legacy.blob);
      return {
        images: [{ id, name: doc.name, doc, blob: legacy.blob }],
        activeId: id,
        savedAt: legacy.savedAt ?? Date.now(),
      };
    }

    const images: RestoredImage[] = [];
    for (const e of index.entries) {
      const blob = await get<Blob>(db, blobKey(e.id));
      const doc = migrateDoc(e.doc);
      if (!blob || !doc) continue;
      images.push({ id: e.id, name: e.name ?? doc.name, doc, blob });
    }
    db.close();
    if (!images.length) return null;
    const activeId = images.some((i) => i.id === index.activeId) ? index.activeId : images[0].id;
    return { images, activeId, savedAt: index.savedAt ?? Date.now() };
  } catch {
    return null;
  }
}

export async function clearSession() {
  try {
    const db = await open();
    const index = await get<SessionIndex>(db, INDEX_KEY);
    const keys = [INDEX_KEY, LEGACY_KEY, ...(index?.entries ?? []).map((e) => blobKey(e.id))];
    await del(db, keys);
    db.close();
  } catch {
    // ignore
  }
}

export async function requestPersistence() {
  try {
    if (navigator.storage?.persist) return await navigator.storage.persist();
  } catch {
    // ignore
  }
  return false;
}
