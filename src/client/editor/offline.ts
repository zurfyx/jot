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
  recoverYOfflineEdits,
  wrapLeftoversAsQuote,
  Y_OFFLINE_DEFAULTS,
  type YAutoReplay,
  type YLeftovers,
  type YOfflineCapture,
  type YOfflineErrorCode,
  type YOfflineBinding,
  type YOfflineLoaded,
  type YOfflineRecovered,
  type YOfflineResult,
  type YOfflineSession,
  type YOfflineLocks,
  type YOfflineStage,
  type YOfflineStore,
} from '@lexical/y/offline';

import * as Y from '@y/y';

import { jotNodesExtension } from '../../shared/nodes';
import { NOTE_MAX_BYTES } from '../../shared/limits';
import { LEFTOVERS_ROOT } from '../../shared/protocol';
import { SCHEMA_VERSION } from '../../shared/schema';
import { holdsUpdate } from '../../shared/updates';
import {
  docClientClock,
  localPersonId,
  ownClientClocks,
  recordOwnClientClock,
} from './blame/registry';
import { hasUnrecoveredComments, recoverOfflineComments } from './comments/store';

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
export const OFFLINE_LEFTOVERS: YLeftovers & { wrap: NonNullable<YLeftovers['wrap']> } = {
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
export type LocalProblem = YOfflineErrorCode | 'threw' | 'cleared';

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
    case 'cleared':
      return 'Local copies were cleared';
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
 * A slot this page could not open the note from (building the session from it
 * threw): its state becomes a capture of the note, written into it as
 * leftovers once it opens without it, and the rows this page loaded go (a live
 * tab's stay). False when it could not be kept: the slot then stays as it was.
 */
export async function setAsideLoaded(prepared: PreparedNote, id: string): Promise<boolean> {
  const { store, loaded } = prepared;
  if (store === null || loaded === null || loaded.state === null) {
    loaded?.slot?.close();
    return false;
  }
  try {
    const now = Date.now();
    const kept =
      (await putOnce(store, {
        id: `set-aside-${await contentId(loaded.state)}`,
        key: id,
        epoch: loaded.epoch,
        reason: 'stale',
        capturedAt: now,
        state: loaded.state,
        json: null,
        text: null,
        differs: false,
        base: loaded.base,
        claimed: false,
      })) === 'stored';
    if (kept) {
      await loaded.slot?.discard();
    }
    return kept;
  } catch {
    return false;
  } finally {
    loaded.slot?.close();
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
  const kept =
    (await putOnce(store, {
      id: `salvage-${await contentId(state)}`,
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
    })) === 'stored';
  if (kept) {
    await store.clear(id, { slots: { epoch }, captures: 'none' });
  }
}

/** Origin of the transaction that records captures written into the note. */
export const LEFTOVERS_ORIGIN = 'jot-leftovers';

/** A state vector as text: what a receipt says its leftovers' write reached. */
function vectorText(doc: Y.Doc): string {
  let text = '';
  for (const byte of Y.encodeStateVector(doc)) {
    text += String.fromCharCode(byte);
  }
  return btoa(text);
}

/** Whether `doc` holds everything up to `vector` (a {@link vectorText}). */
function holdsVector(doc: Y.Doc, vector: string): boolean {
  try {
    const wanted = Y.decodeStateVector(Uint8Array.from(atob(vector), (c) => c.charCodeAt(0)));
    const held = Y.decodeStateVector(Y.encodeStateVector(doc));
    for (const [client, clock] of wanted) {
      if ((held.get(client) ?? 0) < clock) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * The ids of the captures `doc` holds as written into it (D38): a receipt
 * counts only where the document also holds the write it names (its state
 * vector). The relay checks the 2 MB cap per update, so it can refuse the
 * leftovers and take the small receipt after them; a copy of the note with
 * such a receipt and without the leftovers doesn't count it.
 */
export function writtenCaptures(doc: Y.Doc): Set<string> {
  const written = new Set<string>();
  try {
    for (const [id, value] of Object.entries(doc.get(LEFTOVERS_ROOT).getAttrs())) {
      const vector = (value as { v?: unknown } | null)?.v;
      if (typeof vector === 'string' && holdsVector(doc, vector)) {
        written.add(id);
      }
    }
  } catch {
    // An unreadable record counts nothing as written.
  }
  return written;
}

/**
 * Records in `doc` that these captures were written into it: each with the
 * state vector the document had then, after the leftovers' write.
 */
export function recordWritten(doc: Y.Doc, captures: readonly YOfflineCapture[]): void {
  if (captures.length === 0) {
    return;
  }
  const v = vectorText(doc);
  doc.transact(() => {
    const root = doc.get(LEFTOVERS_ROOT);
    for (const capture of captures) {
      root.setAttr(capture.id, { at: capture.capturedAt, v });
    }
  }, LEFTOVERS_ORIGIN);
}

/**
 * Puts what this device captured of note `key` back into it (D38), once: a
 * capture the note already records as written (its own record of being
 * written was lost to a failed write or a closed tab) is deleted first once
 * the server holds the document, and without block ids a second replay would
 * write it again, so if captures can't be listed recovery fails closed for the
 * next open, and if a written capture can't be deleted nothing is written this
 * time. `claimCapture` and the post-claim `captures()` existence check also
 * recheck the note's receipts in case one arrives after preflight. Then
 * `recoverYOfflineEdits` writes each capture in, and what went in is recorded
 * in the note beside the leftovers. Answers the captures still worth a look
 * (not written, and holding something the note lacks); one the note holds in
 * full is deleted once nothing rests on it.
 */
/** Copies internal symbol tags (e.g. `@lexical/y/offline`'s update token) onto a cloned capture. */
function copyCaptureSymbols<T extends object>(from: object, to: T): T {
  for (const sym of Object.getOwnPropertySymbols(from)) {
    (to as Record<symbol, unknown>)[sym] = (from as Record<symbol, unknown>)[sym];
  }
  return to;
}

export async function recoverIntoNote(input: {
  doc: Y.Doc;
  binding: YOfflineBinding;
  store: YOfflineStore;
  key: string;
  epoch: string;
  session: YOfflineSession;
  mayWrite: boolean;
  /** Tests only: override the 2 MB cap used when staging offline comment recovery. */
  maxBytes?: number;
}): Promise<YOfflineResult<YOfflineRecovered[]>> {
  const { doc, store, key, maxBytes = NOTE_MAX_BYTES } = input;
  const serverHolds = () =>
    !input.session.ended && input.session.epoch === input.epoch && !input.session.hasUnsyncedEdits;
  const written = writtenCaptures(doc);
  let mayWrite = input.mayWrite;
  const before = await store.captures(key);
  if (!before.ok) {
    return before;
  }
  const failedDeletes = new Set<string>();
  for (const capture of before.value) {
    // Delete a text-receipted capture only when no unrecovered comments remain on it.
    if (written.has(capture.id) && !hasUnrecoveredComments(capture, doc) && serverHolds()) {
      const deleted = await store.deleteCapture(key, capture.id);
      if (!deleted.ok) {
        failedDeletes.add(capture.id);
        mayWrite = false;
      }
    }
  }
  // A capture's leftovers are recorded in the note in the same task as the
  // replay's write: the replay (one editor update, written to Yjs at once)
  // calls `wrap`, then marks the capture resolved, whose store write starts
  // synchronously, here. The record follows the leftovers in the document, so
  // a record means they were written; a crash in between can at worst leave
  // the leftovers without it (a retake writes them again: seen twice, never
  // lost). Exact by capture id: no capture is recorded that wasn't written.
  let wrote = false;
  let activeCapture: string | null = null;
  const skippedWritten = new Set<string>();
  const seenCaptures = new Map<string, YOfflineCapture>(
    before.value.map((capture) => [capture.id, capture]),
  );
  const unrecoveredComments = new Set<string>();
  const recoverCommentsFor = (
    capture: YOfflineCapture,
  ): { recovered: number; unrecovered: boolean } => {
    if (!hasUnrecoveredComments(capture, doc)) {
      return { recovered: 0, unrecovered: false };
    }
    if (!mayWrite) {
      unrecoveredComments.add(capture.id);
      return { recovered: 0, unrecovered: true };
    }
    const outcome = recoverOfflineComments(capture, doc, {
      localPerson: localPersonId(),
      ownClocks: ownClientClocks(),
      maxBytes,
    });
    if (outcome.wroteLocal) {
      recordOwnClientClock(doc.clientID, docClientClock(doc));
    }
    if (outcome.hadUnrecovered) {
      unrecoveredComments.add(capture.id);
      return { recovered: outcome.recovered, unrecovered: true };
    }
    return { recovered: outcome.recovered, unrecovered: false };
  };
  const wrap = OFFLINE_LEFTOVERS.wrap;
  const watched = new Proxy(store, {
    get(target, name, receiver) {
      if (name === 'captures') {
        return async (captureKey: string) => {
          const listed = await target.captures(captureKey);
          if (listed.ok) {
            for (const each of listed.value) {
              seenCaptures.set(each.id, each);
            }
          }
          if (activeCapture === null) {
            return listed;
          }
          if (!listed.ok) {
            activeCapture = null;
            return listed;
          }
          if (writtenCaptures(doc).has(activeCapture)) {
            const skipped = activeCapture;
            activeCapture = null;
            skippedWritten.add(skipped);
            // A receipt arrived during the post-claim existence check: hide
            // this capture so upstream skips replay without inserting again.
            return { ok: true as const, value: listed.value.filter((each) => each.id !== skipped) };
          }
          if (!listed.value.some((each) => each.id === activeCapture)) {
            activeCapture = null;
          }
          return listed;
        };
      }
      if (name === 'claimCapture') {
        return async (
          captureKey: string,
          captureId: string,
          options?: Parameters<YOfflineStore['claimCapture']>[2],
        ) => {
          wrote = false;
          activeCapture = null;
          // Once text leftovers for `captureId` are recorded in `doc`, never
          // claim it for text replay again (pending comments are retried below).
          if (writtenCaptures(doc).has(captureId)) {
            return { ok: true as const, value: false };
          }
          const claimed = await target.claimCapture(captureKey, captureId, options);
          if (claimed.ok && claimed.value) {
            if (writtenCaptures(doc).has(captureId)) {
              // Leaving the row claimed is harmless: its leftovers are already
              // in `doc`, and cleanup removes it once the server holds the note.
              return { ok: true as const, value: false };
            }
            activeCapture = captureId;
          }
          return claimed;
        };
      }
      if (name === 'putCapture') {
        return (capture: YOfflineCapture) => {
          seenCaptures.set(capture.id, capture);
          let toStore = capture;
          let recoveredHere = false;
          // Always record that text/leftovers were written into `doc` BEFORE
          // attempting comment recovery, so a cap-blocked comment retry on a
          // later open never re-inserts the same leftovers.
          if (wrote && toStore.resolved !== undefined && toStore.id === activeCapture) {
            recordWritten(doc, [toStore]);
          }
          if (toStore.resolved !== undefined && hasUnrecoveredComments(toStore, doc)) {
            const comments = recoverCommentsFor(toStore);
            if (comments.unrecovered) {
              // Text is receipted in `doc`, while comments could not fit: keep
              // the capture unresolved and unclaimed so retries attempt only
              // comments and Offline edits can still export it.
              toStore = copyCaptureSymbols(capture, {
                ...toStore,
                claimed: false,
                resolved: undefined,
              });
              seenCaptures.set(toStore.id, toStore);
              wrote = false;
              if (toStore.id === activeCapture) {
                activeCapture = null;
              }
              return target.putCapture(toStore);
            }
            if (comments.recovered > 0) {
              recoveredHere = true;
              toStore = copyCaptureSymbols(capture, {
                ...toStore,
                resolved: { ...toStore.resolved, vector: Y.encodeStateVector(doc) },
              });
              seenCaptures.set(toStore.id, toStore);
            }
          }
          if (recoveredHere && toStore.resolved !== undefined) {
            recordWritten(doc, [toStore]);
          }
          wrote = false;
          if (
            toStore.id === activeCapture &&
            (toStore.resolved !== undefined || !toStore.claimed)
          ) {
            activeCapture = null;
          }
          return target.putCapture(toStore);
        };
      }
      if (name === 'deleteCapture') {
        return async (captureKey: string, captureId: string) => {
          const capture = seenCaptures.get(captureId);
          if (capture !== undefined && hasUnrecoveredComments(capture, doc)) {
            const comments = recoverCommentsFor(capture);
            if (comments.unrecovered) {
              // Keep the unresolved capture exportable in Offline edits.
              return { ok: true as const, value: undefined };
            }
            if (comments.recovered > 0) {
              recordWritten(doc, [capture]);
              const resolved: YOfflineCapture = {
                ...capture,
                claimed: true,
                resolved: { at: Date.now(), inserted: [], vector: Y.encodeStateVector(doc) },
              };
              seenCaptures.set(captureId, resolved);
              await target.putCapture(resolved);
              return { ok: true as const, value: undefined };
            }
          }
          return target.deleteCapture(captureKey, captureId);
        };
      }
      const value: unknown = Reflect.get(target, name, receiver);
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value;
    },
  });
  const result = await recoverYOfflineEdits({
    binding: input.binding,
    store: watched,
    key,
    epoch: input.epoch,
    stage: mayWrite ? OFFLINE_STAGE : 'persist',
    autoReplay: OFFLINE_AUTO_REPLAY,
    leftovers: {
      placement: OFFLINE_LEFTOVERS.placement,
      wrap: (blocks, context) => {
        wrote = true;
        return wrap(blocks, context);
      },
    },
    config: OFFLINE_CONFIG,
    session: input.session,
  });
  if (!result.ok) {
    return result;
  }
  for (const captureId of skippedWritten) {
    const capture = seenCaptures.get(captureId);
    if (
      serverHolds() &&
      !failedDeletes.has(captureId) &&
      (capture === undefined || !hasUnrecoveredComments(capture, doc))
    ) {
      await store.deleteCapture(key, captureId);
    }
  }
  const writtenAfter = writtenCaptures(doc);
  const kept: YOfflineRecovered[] = [];
  const keptIds = new Set<string>();
  for (const entry of result.value) {
    if (unrecoveredComments.has(entry.capture.id)) {
      const latest = seenCaptures.get(entry.capture.id) ?? entry.capture;
      kept.push({
        capture: latest,
        report: entry.report.ok
          ? {
              ok: false as const,
              error: { code: 'failed' as const, message: 'offline comments waiting' },
            }
          : entry.report,
        replay: null,
      });
      keptIds.add(entry.capture.id);
      continue;
    }
    if (entry.replay !== null) {
      continue;
    }
    if (writtenAfter.has(entry.capture.id)) {
      // Text leftovers are already in `doc`: retry only any pending comments.
      if (hasUnrecoveredComments(entry.capture, doc)) {
        const comments = recoverCommentsFor(entry.capture);
        if (comments.unrecovered) {
          kept.push({
            capture: entry.capture,
            report: {
              ok: false as const,
              error: { code: 'failed' as const, message: 'offline comments waiting' },
            },
            replay: null,
          });
          keptIds.add(entry.capture.id);
          continue;
        }
        if (comments.recovered > 0) {
          recordWritten(doc, [entry.capture]);
          const resolved: YOfflineCapture = {
            ...entry.capture,
            claimed: true,
            resolved: { at: Date.now(), inserted: [], vector: Y.encodeStateVector(doc) },
          };
          await store.putCapture(resolved);
          continue;
        }
      }
      if (serverHolds() && !failedDeletes.has(entry.capture.id)) {
        await store.deleteCapture(key, entry.capture.id);
      }
      continue;
    }
    if (entry.capture.resolved === undefined && hasUnrecoveredComments(entry.capture, doc)) {
      const comments = recoverCommentsFor(entry.capture);
      if (comments.unrecovered) {
        kept.push({
          capture: entry.capture,
          report:
            entry.report.ok &&
            entry.report.value.blocks.length === 0 &&
            !entry.report.value.orderDiffers
              ? {
                  ok: false as const,
                  error: { code: 'failed' as const, message: 'offline comments waiting' },
                }
              : entry.report,
          replay: null,
        });
        keptIds.add(entry.capture.id);
        continue;
      }
      if (
        comments.recovered > 0 &&
        entry.report.ok &&
        entry.report.value.blocks.length === 0 &&
        !entry.report.value.orderDiffers
      ) {
        recordWritten(doc, [entry.capture]);
        const resolved: YOfflineCapture = {
          ...entry.capture,
          claimed: true,
          resolved: { at: Date.now(), inserted: [], vector: Y.encodeStateVector(doc) },
        };
        await store.putCapture(resolved);
        continue;
      }
    }
    if (holdsNothingNew(entry.capture.state, doc)) {
      if (serverHolds()) {
        await store.deleteCapture(key, entry.capture.id);
      }
    } else {
      kept.push(entry);
      keptIds.add(entry.capture.id);
    }
  }
  // Include any capture whose deletion was refused inside `recoverYOfflineEdits`
  // because its offline comments could not be written (read-only or full note).
  for (const captureId of unrecoveredComments) {
    if (keptIds.has(captureId)) {
      continue;
    }
    const capture = seenCaptures.get(captureId);
    if (capture !== undefined && capture.resolved === undefined) {
      kept.push({
        capture,
        report: {
          ok: false as const,
          error: { code: 'failed' as const, message: 'offline comments waiting' },
        },
        replay: null,
      });
    }
  }
  return { ok: true, value: kept };
}

/**
 * The note's unresolved captures as stored, each with no report: what a
 * recovery that failed leaves for the person to look at. Captures the note
 * already records as written are omitted so already-inserted leftovers are not
 * presented as unrecovered.
 */
export async function rawUnwrittenCaptures(
  store: YOfflineStore | null,
  key: string,
  doc: Y.Doc,
): Promise<YOfflineRecovered[]> {
  try {
    const captures = await store?.captures(key);
    if (captures === undefined || !captures.ok) {
      return [];
    }
    const written = writtenCaptures(doc);
    return captures.value
      .filter((capture) => capture.resolved === undefined && !written.has(capture.id))
      .map((capture) => ({
        capture,
        report: {
          ok: false as const,
          error: { code: 'failed' as const, message: 'not read' },
        },
        replay: null,
      }));
  } catch {
    return [];
  }
}

type PutOnceResult = 'stored' | 'read-failed' | 'write-failed';

/**
 * Stores `capture` unless a capture of that id is already stored: with an id
 * from the content, two pages taking the same copy at once (two tabs, React's
 * double mount in development) make one capture, and one already claimed or
 * written is left as it is. Fails closed (`'read-failed'`) if existing captures
 * can't be read, so a transient read failure never overwrites a claimed or
 * resolved capture.
 */
async function putOnce(store: YOfflineStore, capture: YOfflineCapture): Promise<PutOnceResult> {
  const existing = await store.captures(capture.key);
  if (!existing.ok) {
    return 'read-failed';
  }
  if (existing.value.some((each) => each.id === capture.id)) {
    return 'stored';
  }
  const put = await store.putCapture(capture);
  return put.ok ? 'stored' : 'write-failed';
}

/** A capture id from its content: the same copy, read twice, is one capture. */
async function contentId(state: Uint8Array): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', state as Uint8Array<ArrayBuffer>),
  );
  return [...digest.slice(0, 12)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Outcome of moving a D18 localStorage copy into this device's offline store. */
export type LegacyCaptureResult = 'stored' | 'later' | 'unavailable';

/**
 * Puts a copy an earlier jot kept in localStorage (D18) on this device as a
 * capture of its note, never merged into it. Its id comes from its content,
 * so two tabs taking the same copy make one capture, and a capture already
 * stored (written into the note, or not yet) is left as it is. Answers
 * `'stored'` once stored (now or before), `'later'` when existing captures
 * could not be read (so the caller keeps the localStorage copy and retries on
 * the next page instead of uploading a possible duplicate), and `'unavailable'`
 * when this browser has no store or refused the write after confirming the
 * capture is not stored (so the caller uploads a server record, D34).
 */
export async function captureLegacyCopy(
  store: YOfflineStore | null,
  id: string,
  state: Uint8Array,
  now = Date.now(),
): Promise<LegacyCaptureResult> {
  if (store === null) {
    return 'unavailable';
  }
  const outcome = await putOnce(store, {
    id: `legacy-${await contentId(state)}`,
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
  });
  if (outcome === 'stored') {
    return 'stored';
  }
  return outcome === 'read-failed' ? 'later' : 'unavailable';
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
        // A resolved capture is already in its note, as leftovers.
        (captures.ok && captures.value.some((capture) => capture.resolved === undefined));
      notes += unsynced ? 1 : 0;
    }
    return { notes };
  } catch {
    return null;
  }
}

/** Tabs of this browser hear of a Clear local copies here. */
const CLEARED_CHANNEL = 'jot:local-copies-cleared';
const clearedListeners = new Set<() => void>();
let clearedChannel: BroadcastChannel | null = null;
/** This page, in its own messages: a page hears its own clear once, directly. */
const PAGE_ID = Math.random().toString(36).slice(2);

/**
 * Calls `listener` when local copies are cleared, in this page or another tab
 * of this browser: an open note's session starts over, and until it has kept
 * the note again it says its unsynced edits are only in this tab.
 */
export function onLocalCopiesCleared(listener: () => void): () => void {
  clearedListeners.add(listener);
  if (clearedChannel === null && typeof BroadcastChannel === 'function') {
    clearedChannel = new BroadcastChannel(CLEARED_CHANNEL);
    clearedChannel.onmessage = (event: MessageEvent) => {
      if (event.data === PAGE_ID) {
        return;
      }
      for (const each of clearedListeners) {
        each();
      }
    };
  }
  return () => {
    clearedListeners.delete(listener);
    if (clearedListeners.size === 0 && clearedChannel !== null) {
      clearedChannel.close();
      clearedChannel = null;
    }
  };
}

/**
 * Clear local copies (D38): removes everything this device keeps for every
 * note, other tabs' unsynced edits included, and tells every open note (this
 * page's and other tabs'). A page still open keeps what it holds in memory and
 * syncs it when it can. True when every note was cleared.
 */
export async function clearLocalCopies(store: YOfflineStore): Promise<boolean> {
  let ok = true;
  try {
    const keys = await store.keys();
    if (!keys.ok) {
      ok = false;
    } else {
      for (const key of keys.value) {
        const cleared = await store.clear(key, { slots: 'all', captures: 'all' });
        ok &&= cleared.ok;
      }
    }
  } catch {
    ok = false;
  }
  for (const listener of clearedListeners) {
    listener();
  }
  try {
    const channel = new BroadcastChannel(CLEARED_CHANNEL);
    channel.postMessage(PAGE_ID);
    channel.close();
  } catch {
    // No BroadcastChannel: other tabs find out on their next open.
  }
  return ok;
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
    return holdsUpdate(current, state);
  } catch {
    return false;
  }
}
