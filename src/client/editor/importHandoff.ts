/**
 * Durable handoff for imported `.jot` files and forked `/s#...` snapshots
 * (D46). Stores the validated Yjs state in IndexedDB (handling up to 2 MB
 * cleanly without `sessionStorage` quota limits) backed by an in-memory map
 * for instant access and private-window fallback.
 *
 * The staged record stays durable across offline spells and page reloads until
 * the new `/n/<id>` room has confirmed the imported update (or already holds
 * remote content), at which point `clearPendingImport(id)` removes it.
 */
import { generateNoteId, notePath } from '../../shared/ids';

const DB_NAME = 'jot-pending-imports';
const STORE_NAME = 'imports';
const DB_VERSION = 1;

interface StoredImport {
  state: Uint8Array;
  createdAt: number;
}

const memoryPending = new Map<string, Uint8Array>();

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

async function putInIdb(id: string, state: Uint8Array): Promise<void> {
  const db = await openDb();
  if (db === null) {
    return;
  }
  try {
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put({ state, createdAt: Date.now() } satisfies StoredImport, id);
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

async function getFromIdb(id: string): Promise<Uint8Array | null> {
  const db = await openDb();
  if (db === null) {
    return null;
  }
  try {
    return await new Promise<Uint8Array | null>((resolve) => {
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
 * Persists `state` durably (in memory + IndexedDB) for a fresh note id and
 * returns its `/n/<id>` path. Never throws if IndexedDB is unavailable.
 */
export async function stageImport(state: Uint8Array): Promise<string> {
  const id = generateNoteId();
  const copy = state.slice();
  memoryPending.set(id, copy);
  await putInIdb(id, copy);
  return notePath(id);
}

/**
 * Loads any pending imported state for note `id` without deleting it, so an
 * offline reload still finds and syncs the import when the room connects.
 */
export async function loadPendingImport(id: string): Promise<Uint8Array | null> {
  const inMemory = memoryPending.get(id);
  if (inMemory !== undefined) {
    return inMemory.slice();
  }
  const fromIdb = await getFromIdb(id);
  if (fromIdb !== null) {
    memoryPending.set(id, fromIdb);
    return fromIdb.slice();
  }
  return null;
}

/** Clears the staged import for note `id` once the room has confirmed it. */
export async function clearPendingImport(id: string): Promise<void> {
  memoryPending.delete(id);
  await deleteFromIdb(id);
}

/** Tests only: inspect in-memory pending state without consuming it. */
export function peekImport(id: string): Uint8Array | null {
  return memoryPending.get(id) ?? null;
}

/** Tests only: clear all staged imports from memory. */
export function clearPendingImports(): void {
  memoryPending.clear();
}
