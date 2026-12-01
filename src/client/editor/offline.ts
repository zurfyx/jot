/**
 * Local edits (D38), through `@lexical/y/offline`: one IndexedDB store per
 * page, a slot per note keyed by its id and the generation (epoch) its
 * document belongs to, holding only what the server has not taken
 * (`persist: 'unsynced'`). A page reloaded, a tab closed or a note left with
 * edits waiting starts from them the next time the note opens; a note that
 * moved on meanwhile (a migration, or a note created again under its link)
 * gets them as a capture, which goes into the note as leftovers.
 */
import type { HeadlessYConfig } from '@lexical/y/headless';
import {
  openYOfflineStore,
  wrapLeftoversAsQuote,
  Y_OFFLINE_DEFAULTS,
  type YAutoReplay,
  type YLeftovers,
  type YOfflineCapture,
  type YOfflineErrorCode,
  type YOfflineLoaded,
  type YOfflineLocks,
  type YOfflineStage,
  type YOfflineStore,
} from '@lexical/y/offline';

import * as Y from '@y/y';

import { jotNodesExtension } from '../../shared/nodes';
import { SCHEMA_VERSION } from '../../shared/schema';

/**
 * Always `replay` where the browser has a store (D38: no flag). A note's
 * fresh page reapplies what this device captured: jot stores no block ids, so
 * every block the person added or changed goes into the note as leftovers,
 * at the top, under a label; nothing is written over anyone's text.
 */
export const OFFLINE_STAGE: YOfflineStage = 'replay';

/** Which blocks a replay writes by itself: every replayable one (only the person changed it). */
export const OFFLINE_AUTO_REPLAY: YAutoReplay = 'replayable';

const LEFTOVER_TIME = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

/** The label above leftover blocks: when the edits were made. */
export function leftoversLabel(capturedAt: number): string {
  return `Offline edits that didn’t merge · ${LEFTOVER_TIME.format(capturedAt)}`;
}

/**
 * Blocks a replay cannot apply go into the note after the block they
 * conflict with, or at the top where it cannot tell (no block ids): a bold
 * label line, then each block, a paragraph as a quote. Nothing typed is
 * dropped, and the person merges by hand.
 */
export const OFFLINE_LEFTOVERS: YLeftovers = {
  wrap: wrapLeftoversAsQuote((context) => leftoversLabel(context.capturedAt)),
  placement: 'after-block',
};

/**
 * Local copies older than this are removed from the device (D38): a note
 * expires 90 days after its last visit (D06), and so does what this device
 * kept of it. The note's own records age out the same way (D34).
 */
export const LOCAL_COPY_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

/** The database `@lexical/y/offline` opens (its default name). */
export const OFFLINE_DATABASE = Y_OFFLINE_DEFAULTS.databaseName;

/**
 * Milliseconds the session waits for typing to pause before it writes: none,
 * so a reload or a closed tab right after a keystroke keeps it (updates that
 * arrive while a write is in flight go in one row).
 */
export const OFFLINE_WRITE_DELAY_MS = 0;

/** How the reports read a capture: jot's node set, no DOM (`readYState`). */
export const OFFLINE_CONFIG: HeadlessYConfig = {
  extensions: [jotNodesExtension],
  schemaVersion: SCHEMA_VERSION,
  // A capture read with something it couldn't keep says so, in production too.
  onWarn: (warning) => console.warn('jot: reading offline edits', warning),
};

/**
 * Why this device isn't keeping a note's edits (D38), in the store's terms:
 * `unavailable` (no IndexedDB here: a private window, storage turned off, or
 * the open timed out), `quota` (the disk is full), `limit`, `blocked` (another
 * tab holds an older version of the database open), `corrupt`, `closed`,
 * `newer`, `failed`; `threw` for anything that threw instead of answering.
 */
export type LocalProblem = YOfflineErrorCode | 'threw';

/** What the page says about a {@link LocalProblem}: why, in a few words. */
export function localProblemText(problem: LocalProblem): string {
  switch (problem) {
    case 'unavailable':
      return 'This browser isn’t keeping edits on this device (a private window, or site storage turned off)';
    case 'quota':
    case 'limit':
      return 'This device’s storage for jot is full';
    case 'blocked':
      return 'Another jot tab is holding this device’s copy open; reload the other tabs';
    case 'newer':
      return 'A newer jot wrote this device’s copy; reload to update';
    default:
      return 'Edits couldn’t be saved on this device';
  }
}

export interface OfflineStore {
  /** Null when this browser has none (it says why in `problem`): the page runs at stage `off`. */
  store: YOfflineStore | null;
  problem: LocalProblem | null;
}

/** What a note page reads from the device before it builds its document. */
export interface PreparedNote extends OfflineStore {
  /** The newest slot stored for the note, or null. */
  loaded: YOfflineLoaded | null;
}

export interface IdbGlobals {
  indexedDB: IDBFactory | undefined;
  IDBKeyRange: typeof IDBKeyRange | undefined;
  /** Tests only: Web Locks of their own (the page uses `navigator.locks`). */
  locks?: YOfflineLocks | null;
}

let opened: Promise<OfflineStore> | null = null;

/**
 * The page's store, opened once. An open that fails (a private window, a
 * full disk, a moment's refusal) is not remembered: the next note page tries
 * again, so one failure doesn't keep local edits off for the rest of the visit.
 */
export function offlineStore(idb?: IdbGlobals): Promise<OfflineStore> {
  if (opened !== null) {
    return opened;
  }
  const attempt = openStore(
    idb ?? {
      indexedDB: globalThis.indexedDB as IDBFactory | undefined,
      IDBKeyRange: globalThis.IDBKeyRange as typeof IDBKeyRange | undefined,
    },
  ).then((result) => {
    if (result.store === null && opened === attempt) {
      opened = null;
    }
    return result;
  });
  opened = attempt;
  return attempt;
}

/** Tests only: forget the page's store. */
export function resetOfflineStore(): void {
  opened = null;
  releasing.clear();
}

async function openStore(idb: IdbGlobals): Promise<OfflineStore> {
  try {
    const { locks, ...globals } = idb;
    const result = await openYOfflineStore(
      locks === undefined ? { idb: globals } : { idb: globals, locks },
    );
    if (result.ok) {
      return { store: result.value, problem: null };
    }
    console.warn('jot: this device’s store did not open', result.error.code, result.error.message);
    // A full disk, or another tab holding an older database, says so; any
    // other refusal to open is a browser that keeps nothing here.
    const { code } = result.error;
    return { store: null, problem: code === 'quota' || code === 'blocked' ? code : 'unavailable' };
  } catch (error) {
    console.warn('jot: this device’s store did not open', error);
    return { store: null, problem: 'unavailable' };
  }
}

/**
 * Note sessions of this page still letting go of their slot (a flush, then
 * the Web Lock that marks their rows as a live tab's). A note opened again
 * in the same page (Back after Go home) waits for it, so it starts from what
 * the last session stored instead of taking those rows for another tab's.
 */
const releasing = new Map<string, Promise<void>>();

/** A note session of this page lets go of note `id`'s slot: `done` settles once it has. */
export function noteReleasing(id: string, done: Promise<unknown>): void {
  const settled = done.then(
    () => undefined,
    () => undefined,
  );
  releasing.set(id, settled);
  void settled.then(() => {
    if (releasing.get(id) === settled) {
      releasing.delete(id);
    }
  });
}

/**
 * Reads what this device holds for note `id`: the newest slot with rows no
 * live tab holds (a page that reloaded, a tab that closed, this page's own
 * earlier session of the note). Never rejects.
 *
 * `loadYOffline` also loads the rows of a tab still open on the note (and
 * flags them, `unsyncedInLiveTabs`, so it no longer captures them on a moved
 * generation). jot reads only rows of tabs that are gone: this page must not
 * start from, or sync, edits a tab keeps back with Work offline. Those rows
 * stay that tab's; it syncs or captures them itself.
 *
 * A slot past {@link LOCAL_COPY_MAX_AGE_MS} is removed, never loaded (D38). A
 * slot whose rows don't read (`corrupt`) is kept as a capture of what does
 * read, so it goes into the note as leftovers; the page says why.
 */
export async function prepareNote(
  id: string,
  idb?: IdbGlobals,
  now = Date.now(),
): Promise<PreparedNote> {
  await releasing.get(id);
  const { store, problem } = await offlineStore(idb);
  if (store === null) {
    return { store, problem, loaded: null };
  }
  try {
    const slots = await store.slots(id);
    if (!slots.ok) {
      return { store, problem: slots.error.code, loaded: null };
    }
    let trouble: LocalProblem | null = null;
    const newestFirst = [...slots.value].sort((a, b) => b.updatedAt - a.updatedAt);
    for (const info of newestFirst) {
      if (now - info.updatedAt > LOCAL_COPY_MAX_AGE_MS) {
        await store.clear(id, { slots: { epoch: info.epoch }, captures: 'none' });
        continue;
      }
      const slot = store.slot(id, info.epoch);
      const read = await slot.load({ writers: 'gone' });
      if (!read.ok) {
        slot.close();
        trouble = read.error.code;
        if (read.error.code === 'corrupt' && read.error.where === 'slot') {
          await keepSalvage(store, id, info.epoch, read.error.salvage.state, now);
        }
        continue;
      }
      if (read.value !== null) {
        const loaded: YOfflineLoaded = {
          epoch: info.epoch,
          state: read.value.state,
          base: read.value.base,
          baseAt: read.value.baseAt ?? null,
          hasUnsyncedEdits: read.value.hasUnsyncedEdits,
          // Only rows of tabs that are gone were read.
          unsyncedInLiveTabs: false,
          slot,
        };
        return { store, problem: trouble, loaded };
      }
      slot.close();
    }
    return { store, problem: trouble, loaded: null };
  } catch (error) {
    console.error('jot: this device’s copy of the note did not load', error);
    return { store, problem: 'threw', loaded: null };
  }
}

/**
 * The rows of a slot that still read become a capture (no base, so its blocks
 * go into the note as leftovers), and the slot goes. With nothing readable, or
 * if the capture isn't stored, the slot stays as it was.
 */
async function keepSalvage(
  store: YOfflineStore,
  id: string,
  epoch: string | null,
  state: Uint8Array | null,
  now: number,
): Promise<void> {
  if (state === null) {
    return;
  }
  const put = await store.putCapture({
    id: `salvage-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    key: id,
    epoch,
    reason: 'stale',
    capturedAt: now,
    state,
    json: null,
    text: null,
    differs: false,
    base: null,
    claimed: false,
  });
  if (put.ok) {
    await store.clear(id, { slots: { epoch }, captures: 'none' });
  }
}

/**
 * Puts a copy an earlier jot kept in localStorage (D18) on this device as a
 * capture of its note, never merged into it. False when it could not be
 * stored (no store here): the caller keeps the copy.
 */
export async function captureLegacyCopy(
  store: YOfflineStore | null,
  id: string,
  state: Uint8Array,
  now = Date.now(),
): Promise<boolean> {
  if (store === null) {
    return false;
  }
  const capture: YOfflineCapture = {
    id: `legacy-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    key: id,
    epoch: null,
    reason: 'legacy',
    capturedAt: now,
    state,
    json: null,
    text: null,
    differs: false,
    base: null,
    claimed: false,
  };
  const result = await store.putCapture(capture);
  return result.ok;
}

/**
 * Removes what this device kept that is older than {@link LOCAL_COPY_MAX_AGE_MS}
 * (D38): a note's slot whose newest row is, and each capture taken that long
 * ago. `keys` limits it to those notes; by default every note the store
 * holds, those this page will never open included. Never rejects; answers
 * how many slots and captures went.
 */
export async function purgeExpired(
  store: YOfflineStore,
  now = Date.now(),
  keys?: readonly string[],
): Promise<number> {
  let removed = 0;
  try {
    let all = keys;
    if (all === undefined) {
      const listed = await store.keys();
      if (!listed.ok) {
        return 0;
      }
      all = listed.value;
    }
    for (const key of all) {
      const slots = await store.slots(key);
      if (slots.ok) {
        for (const info of slots.value) {
          if (now - info.updatedAt > LOCAL_COPY_MAX_AGE_MS) {
            const cleared = await store.clear(key, {
              slots: { epoch: info.epoch },
              captures: 'none',
            });
            removed += cleared.ok ? 1 : 0;
          }
        }
      }
      const captures = await store.captures(key);
      if (captures.ok) {
        for (const capture of captures.value) {
          if (now - capture.capturedAt > LOCAL_COPY_MAX_AGE_MS) {
            const deleted = await store.deleteCapture(key, capture.id);
            removed += deleted.ok ? 1 : 0;
          }
        }
      }
    }
  } catch (error) {
    console.error('jot: old local copies could not be removed', error);
  }
  return removed;
}

/**
 * The startup purge (startupPurge.ts, D38), once it found the database: every
 * note's copies past 90 days go. Never rejects.
 */
export async function purgeExpiredOnStartup(): Promise<number> {
  try {
    const { store } = await offlineStore();
    return store === null ? 0 : await purgeExpired(store);
  } catch {
    return 0;
  }
}

/** What this device keeps: notes with edits the server hasn't taken, for Clear local copies. */
export interface LocalCopies {
  /** Notes holding edits not yet synced, in a slot or a capture. */
  notes: number;
}

/** Counts the notes this device holds unsynced edits for. Null when it can't tell. */
export async function countLocalCopies(store: YOfflineStore): Promise<LocalCopies | null> {
  try {
    const keys = await store.keys();
    if (!keys.ok) {
      return null;
    }
    let notes = 0;
    for (const key of keys.value) {
      const slots = await store.slots(key);
      const captures = await store.captures(key);
      const unsynced =
        (slots.ok && slots.value.some((info) => info.hasUnsyncedEdits)) ||
        (captures.ok && captures.value.length > 0);
      notes += unsynced ? 1 : 0;
    }
    return { notes };
  } catch {
    return null;
  }
}

/**
 * Clear local copies (D38): removes everything this device keeps for every
 * note, other tabs' unsynced edits included. A page still open keeps what it
 * holds in memory and syncs it when it can. True when every note was cleared.
 */
export async function clearLocalCopies(store: YOfflineStore): Promise<boolean> {
  try {
    const keys = await store.keys();
    if (!keys.ok) {
      return false;
    }
    let ok = true;
    for (const key of keys.value) {
      const cleared = await store.clear(key, { slots: 'all', captures: 'all' });
      ok &&= cleared.ok;
    }
    return ok;
  } catch {
    return false;
  }
}

/**
 * Whether a capture holds nothing the note lacks: every item it has, and
 * every deletion, the note's document already holds (a copy behind the note,
 * or edits that did reach the server before it moved on). Such a capture is
 * not worth a look; the reports judge by blocks and would list any block that
 * changed since.
 */
export function holdsNothingNew(state: Uint8Array, current: Y.Doc): boolean {
  try {
    return Y.snapshotContainsUpdate(Y.snapshot(current), state);
  } catch {
    return false;
  }
}
