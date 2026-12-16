/**
 * Durable handoff for imported `.jot` files and forked `/s#...` snapshots
 * (D46). Stores the validated Yjs state in IndexedDB (handling up to 2 MB
 * cleanly without `sessionStorage` quota limits) backed by an in-memory map
 * for instant access and private-window fallback.
 *
 * Tracks whether each staged record landed durably in IndexedDB (`durable:
 * true`) or lives only in this tab's memory (`durable: false`, e.g. when
 * IndexedDB is unavailable or denied) so the note session can warn the user
 * and enable the `beforeunload` leave guard until the room confirms the import.
 *
 * Abandoned records older than `STALE_IMPORT_MS` (7 days) are swept on stage
 * and load so failed or abandoned imports never linger in IndexedDB forever.
 */
import { generateNoteId, notePath } from '../../shared/ids';

const DB_NAME = 'jot-pending-imports';
const STORE_NAME = 'imports';
const DB_VERSION = 1;

/** Abandoned staged imports older than 7 days are pruned from IndexedDB. */
export const STALE_IMPORT_MS = 7 * 24 * 60 * 60 * 1000;

interface StoredImport {
  state: Uint8Array;
  createdAt: number;
}

export interface StagedImport {
  state: Uint8Array;
  /** True when stored durably in IndexedDB; false when held in this tab's memory only. */
  durable: boolean;
}

const memoryPending = new Map<string, StagedImport>();

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function sweepOnDb(db: IDBDatabase, now: number, excludeId?: string): Promise<number> {
  return new Promise((resolve) => {
    let removed = 0;
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const cursorReq = store.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor === null) {
          return;
        }
        const record = cursor.value as Partial<StoredImport> | undefined;
        const createdAt = typeof record?.createdAt === 'number' ? record.createdAt : 0;
        if (cursor.key !== excludeId && now - createdAt > STALE_IMPORT_MS) {
          cursor.delete();
          removed++;
        }
        cursor.continue();
      };
      tx.oncomplete = () => resolve(removed);
      tx.onerror = () => resolve(removed);
      tx.onabort = () => resolve(removed);
    } catch {
      resolve(removed);
    }
  });
}

/**
 * Deletes any abandoned staged import records older than `STALE_IMPORT_MS`
 * (7 days) from IndexedDB, optionally excluding `excludeId` so an actively
 * loaded pending import stays durable until the room confirms it.
 */
export async function sweepStaleImports(
  now: number = Date.now(),
  excludeId?: string,
): Promise<number> {
  const db = await openDb();
  if (db === null) {
    return 0;
  }
  try {
    return await sweepOnDb(db, now, excludeId);
  } finally {
    db.close();
  }
}

async function putInIdb(id: string, state: Uint8Array, now: number): Promise<boolean> {
  const db = await openDb();
  if (db === null) {
    return false;
  }
  try {
    const stored = await new Promise<boolean>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put({ state, createdAt: now } satisfies StoredImport, id);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
    await sweepOnDb(db, now, id);
    return stored;
  } finally {
    db.close();
  }
}

async function getFromIdb(id: string, now: number): Promise<Uint8Array | null> {
  const db = await openDb();
  if (db === null) {
    return null;
  }
  try {
    const found = await new Promise<Uint8Array | null>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const request = tx.objectStore(STORE_NAME).get(id);
        request.onsuccess = () => {
          const record = request.result as StoredImport | undefined;
          if (record !== undefined && record.state instanceof Uint8Array) {
            resolve(record.state.slice());
          } else {
            resolve(null);
          }
        };
        request.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    await sweepOnDb(db, now, id);
    return found;
  } finally {
    db.close();
  }
}

async function deleteFromIdb(id: string): Promise<void> {
  const db = await openDb();
  if (db === null) {
    return;
  }
  try {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  } finally {
    db.close();
  }
}

/**
 * Persists `state` for a fresh note id (in IndexedDB + memory) and returns its
 * `/n/<id>` path. Never throws if IndexedDB is unavailable; marks `durable:
 * false` so the note page warns and guards `beforeunload` until synced.
 */
export async function stageImport(state: Uint8Array, now: number = Date.now()): Promise<string> {
  const id = generateNoteId();
  const copy = state.slice();
  const durable = await putInIdb(id, copy, now);
  memoryPending.set(id, { state: copy, durable });
  return notePath(id);
}

/**
 * Loads any pending imported state for note `id` without deleting it, so an
 * offline reload still finds and syncs a durable import when the room connects.
 */
export async function loadPendingImport(
  id: string,
  now: number = Date.now(),
): Promise<StagedImport | null> {
  const inMemory = memoryPending.get(id);
  if (inMemory !== undefined) {
    return { state: inMemory.state.slice(), durable: inMemory.durable };
  }
  const fromIdb = await getFromIdb(id, now);
  if (fromIdb !== null) {
    memoryPending.set(id, { state: fromIdb, durable: true });
    return { state: fromIdb.slice(), durable: true };
  }
  return null;
}

/** Clears the staged import for note `id` once the room has confirmed it. */
export async function clearPendingImport(id: string): Promise<void> {
  memoryPending.delete(id);
  await deleteFromIdb(id);
}

/** Tests only: inspect in-memory pending state without consuming it. */
export function peekImport(id: string): StagedImport | null {
  return memoryPending.get(id) ?? null;
}

/** Tests only: clear all staged imports from memory. */
export function clearPendingImports(): void {
  memoryPending.clear();
}
