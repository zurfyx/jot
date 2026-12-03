import * as Y from '@y/y';
import { IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { decodeUpload, sha256Hex, UNKNOWN_GENERATION } from '../../shared/fence';
import { LEGACY_PENDING_PREFIX } from '../notes';
import { legacyCopyIds, parseLegacyCopy, pushLegacyCopy } from './legacy';
import { offlineStore, resetOfflineStore } from './offline';

function stored(doc: Y.Doc): string {
  const update = Y.encodeStateAsUpdate(doc);
  return JSON.stringify({ id: 'draft', state: btoa(String.fromCharCode(...update)) });
}

function fakeStorage(entries: Record<string, string> = {}): Storage {
  const map = new Map(Object.entries(entries));
  return {
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  };
}

async function ackUpload(room: string, body: Uint8Array): Promise<Response> {
  const upload = decodeUpload(body);
  return Response.json({
    v: 1,
    room,
    replica: upload.replica,
    sourceGeneration: upload.source.generation ?? UNKNOWN_GENERATION,
    record: 'yr1-sha256:r',
    hash: 'yr1-sha256:r',
    upload: await sha256Hex(body),
    seq: 1,
    actionable: true,
  });
}

describe('parseLegacyCopy', () => {
  it('reads the Yjs update an earlier version stored', () => {
    const doc = new Y.Doc();
    doc.get('lexical-y').insert(0, 'Plan for Thursday');
    const update = parseLegacyCopy(stored(doc));
    expect(update).not.toBeNull();
    const restored = new Y.Doc();
    Y.applyUpdate(restored, update!);
    expect(restored.get('lexical-y').toString()).toBe(doc.get('lexical-y').toString());
  });

  it('is null for nothing, other JSON, bad base64 or a non-update', () => {
    expect(parseLegacyCopy(null)).toBeNull();
    expect(parseLegacyCopy('not json')).toBeNull();
    expect(parseLegacyCopy('{"id":"x"}')).toBeNull();
    expect(parseLegacyCopy('{"id":"x","state":""}')).toBeNull();
    expect(parseLegacyCopy('{"id":"x","state":"%%%"}')).toBeNull();
    expect(parseLegacyCopy(JSON.stringify({ id: 'x', state: btoa('\xff\xff\xff') }))).toBeNull();
  });
});

describe('legacyCopyIds', () => {
  it('lists the note ids with a pending copy, and nothing else', () => {
    const items = new Map([
      ['jot:pending:abc', '1'],
      ['jot:draft', '2'],
      ['jot:theme', 'dark'],
      ['jot:pending:def', '3'],
    ]);
    const keys = [...items.keys()];
    const storage = { length: keys.length, key: (i: number) => keys[i] ?? null } as Storage;
    expect(legacyCopyIds(storage)).toEqual(['abc', 'def']);
  });
});

describe('pushLegacyCopy', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    resetOfflineStore();
  });

  it('keeps the localStorage copy and skips uploading when capture enumeration aborts', async () => {
    const id = 'AAAAAAAAAAAAAAAAAAAAAA';
    const key = `${LEGACY_PENDING_PREFIX}${id}`;
    const doc = new Y.Doc();
    doc.get('lexical-y').insert(0, 'Pending legacy note');
    const payload = stored(doc);
    doc.destroy();

    const storage = fakeStorage({ [key]: payload });
    const fetchMock = vi.fn();
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('fetch', fetchMock);

    const opened = await offlineStore({
      indexedDB: new IDBFactory(),
      IDBKeyRange,
      locks: null,
    });
    expect(opened.store).not.toBeNull();
    const store = opened.store!;
    try {
      let abortNextCaptureRead = true;
      const originalGetAll = IDBObjectStore.prototype.getAll;
      vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementation(function (
        this: IDBObjectStore,
        query?: IDBValidKey | IDBKeyRange | null,
        count?: number,
      ) {
        const request = Reflect.apply(originalGetAll, this, [query, count]);
        if (
          this.name === 'captures' &&
          this.transaction.mode === 'readonly' &&
          abortNextCaptureRead
        ) {
          abortNextCaptureRead = false;
          this.transaction.abort();
        }
        return request;
      });

      await pushLegacyCopy(id);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(storage.getItem(key)).toBe(payload);

      // On the next open, when reads succeed, the copy is stored on this device and cleared.
      await pushLegacyCopy(id);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(storage.getItem(key)).toBeNull();
      const captures = await store.captures(id);
      expect(captures.ok && captures.value).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  it('uploads and clears the localStorage copy when the store refuses the write', async () => {
    const id = 'AAAAAAAAAAAAAAAAAAAAAA';
    const key = `${LEGACY_PENDING_PREFIX}${id}`;
    const doc = new Y.Doc();
    doc.get('lexical-y').insert(0, 'Pending legacy note on full disk');
    const payload = stored(doc);
    doc.destroy();

    const storage = fakeStorage({ [key]: payload });
    const fetchMock = vi.fn((_url: string, init?: RequestInit) =>
      ackUpload(id, init?.body as Uint8Array),
    );
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('sessionStorage', fakeStorage());
    vi.stubGlobal('fetch', fetchMock);

    const opened = await offlineStore({
      indexedDB: new IDBFactory(),
      IDBKeyRange,
      locks: null,
    });
    expect(opened.store).not.toBeNull();
    const store = opened.store!;
    try {
      const originalPut = IDBObjectStore.prototype.put;
      vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
        this: IDBObjectStore,
        value: unknown,
        putKey?: IDBValidKey,
      ) {
        const request = Reflect.apply(originalPut, this, [value, putKey]);
        if (this.name === 'captures') {
          this.transaction.abort();
        }
        return request;
      });

      await pushLegacyCopy(id);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(storage.getItem(key)).toBeNull();
    } finally {
      store.close();
    }
  });

  it('uploads and clears the localStorage copy when this browser has no offline store', async () => {
    const id = 'AAAAAAAAAAAAAAAAAAAAAA';
    const key = `${LEGACY_PENDING_PREFIX}${id}`;
    const doc = new Y.Doc();
    doc.get('lexical-y').insert(0, 'Pending legacy note without store');
    const payload = stored(doc);
    doc.destroy();

    const storage = fakeStorage({ [key]: payload });
    const fetchMock = vi.fn((_url: string, init?: RequestInit) =>
      ackUpload(id, init?.body as Uint8Array),
    );
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('sessionStorage', fakeStorage());
    vi.stubGlobal('fetch', fetchMock);

    await pushLegacyCopy(id);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(storage.getItem(key)).toBeNull();
  });
});
