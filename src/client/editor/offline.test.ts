import { buildEditorFromExtensions, getExtensionDependencyFromEditor } from '@lexical/extension';
import { createYDoc, YCollabExtension } from '@lexical/y';
import { readYState } from '@lexical/y/headless';
import {
  attachYOfflineSession,
  openYOfflineStore,
  recoverYOfflineEdits,
  type YOfflineSession,
  type YOfflineStore,
} from '@lexical/y/offline';
import * as Y from '@y/y';
import { IDBFactory, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb';
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  type ElementNode,
  UNDO_COMMAND,
  configExtension,
  defineExtension,
} from 'lexical';
import { $createCodeNode } from '@lexical/code-core';
import { $createListItemNode, $createListNode } from '@lexical/list';
import { $addMarkID } from '@lexical/mark';
import { $createHeadingNode } from '@lexical/rich-text';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SCHEMA_VERSION } from '../../shared/schema';
import {
  COMMENTS_ORIGIN,
  newCommentId,
  readComments,
  writeReply,
  writeThread,
} from './comments/store';
import { jotEditorExtension } from './extensions';
import { shownCaptures } from './recovery/Recovery';
import {
  captureLegacyCopy,
  clearLocalCopies,
  countLocalCopies,
  holdsNothingNew,
  OFFLINE_AUTO_REPLAY,
  OFFLINE_CONFIG,
  OFFLINE_LEFTOVERS,
  OFFLINE_STAGE,
  LOCAL_COPY_MAX_AGE_MS,
  leftoversLabel,
  noteReleasing,
  OFFLINE_DATABASE,
  offlineStore,
  prepareNote,
  purgeExpired,
  purgeExpiredOnStartup,
  rawUnwrittenCaptures,
  recordWritten,
  setAsideLoaded,
  recoverIntoNote,
  resetOfflineStore,
  writtenCaptures,
} from './offline';
import { hasLocalCopies, LOCAL_COPIES_DATABASE } from '../startupPurge';

const ID = 'AAAAAAAAAAAAAAAAAAAAAA';

/** Web Locks for Node: enough of the API for the store to tell live tabs. */
function fakeLocks() {
  const held = new Map<string, number>();
  return {
    async request(name: string, callback: (lock: unknown) => Promise<unknown>) {
      held.set(name, (held.get(name) ?? 0) + 1);
      try {
        return await callback({ name });
      } finally {
        const n = (held.get(name) ?? 1) - 1;
        if (n === 0) {
          held.delete(name);
        } else {
          held.set(name, n);
        }
      }
    },
    query() {
      return Promise.resolve({ held: [...held.keys()].map((name) => ({ name })) });
    },
  };
}

/** A fresh IndexedDB, and Web Locks, for each test. */
function idb() {
  return { indexedDB: new IDBFactory(), IDBKeyRange, locks: fakeLocks() };
}

/** A note editor bound to `doc` as the page binds it (YCollabExtension, jot's nodes). */
function bound(doc: ReturnType<typeof createYDoc>) {
  const editor = buildEditorFromExtensions(
    defineExtension({
      name: 'test/offline',
      dependencies: [
        jotEditorExtension,
        configExtension(YCollabExtension, {
          doc,
          onYStatus: null,
          schemaVersion: SCHEMA_VERSION,
          synced: true,
        }),
      ],
      onWarn: () => {},
    }),
  );
  const collab = getExtensionDependencyFromEditor(editor, YCollabExtension).output.collab;
  return { editor, collab };
}

function type(editor: ReturnType<typeof bound>['editor'], text: string) {
  editor.update(
    () => {
      $getRoot().append($createParagraphNode().append($createTextNode(text)));
    },
    { discrete: true },
  );
}

/** The note's generation is confirmed ('same'), and the server holds everything: mark it synced. */
async function markSynced(session: YOfflineSession, epoch: string) {
  const verdict = await session.serverEpoch(epoch);
  expect(verdict.kind).toBe('same');
  if (verdict.kind === 'same') {
    verdict.markSynced();
  }
}

/** Every block as `type: text`, without empty paragraphs. */
function $linesOf(): string[] {
  return $getRoot()
    .getChildren()
    .map((node) => `${node.getType()}: ${node.getTextContent()}`)
    .filter((line) => line !== 'paragraph: ');
}
const linesOf = () => $linesOf();

afterEach(() => resetOfflineStore());

describe('the store (D38)', () => {
  it('runs without one where the browser has no IndexedDB', async () => {
    const opened = await offlineStore({ indexedDB: undefined, IDBKeyRange: undefined });
    expect(opened.store).toBeNull();
    expect(opened.problem).toBe('unavailable');
    const prepared = await prepareNote(ID);
    expect(prepared).toMatchObject({ store: null, loaded: null });
  });

  it('reads nothing for a note this device never stored', async () => {
    const prepared = await prepareNote(ID, idb());
    expect(prepared.store).not.toBeNull();
    expect(prepared.loaded).toBeNull();
  });
});

describe('a note page with edits the server has not taken', () => {
  it('stores them under the note and its generation, and a reload starts from them', async () => {
    const { store } = await offlineStore(idb());
    const doc = createYDoc();
    const { editor, collab } = bound(doc);
    const session = attachYOfflineSession({
      binding: collab,
      key: ID,
      epoch: null,
      loaded: null,
      offline: { stage: OFFLINE_STAGE, store: store!, persist: 'unsynced' },
      stopSync: () => {},
      onError: (error) => {
        throw new Error(error.message);
      },
    });
    await markSynced(session, 'g1:first');
    type(editor, 'Typed offline');
    await session.flush();
    expect(session.hasUnsyncedEdits).toBe(true);
    session.dispose();
    editor.dispose();

    const prepared = await prepareNote(ID);
    expect(prepared.loaded).toMatchObject({ epoch: 'g1:first', hasUnsyncedEdits: true });
    const reloaded = createYDoc(prepared.loaded!.state);
    expect(JSON.stringify(reloaded.get('lexical-y').toJSON())).toContain('Typed offline');
  });

  it('leaves a tab still open its rows: another page does not start from them', async () => {
    const { store } = await offlineStore(idb());
    const { editor, collab } = bound(createYDoc());
    const session = attachYOfflineSession({
      binding: collab,
      key: ID,
      epoch: 'g1:first',
      loaded: null,
      offline: { stage: OFFLINE_STAGE, store: store!, persist: 'unsynced' },
      stopSync: () => {},
      onError: () => {},
    });
    type(editor, 'Still open, offline');
    await session.flush();
    // The tab is open: its rows are its own.
    expect((await prepareNote(ID)).loaded).toBeNull();
    // Once it is gone (a reload, a closed tab), the next page starts from them.
    session.dispose();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const after = await prepareNote(ID);
    expect(after.loaded).toMatchObject({ epoch: 'g1:first', hasUnsyncedEdits: true });
    editor.dispose();
  });

  it('stores nothing once the server holds everything (keep: unsynced)', async () => {
    const { store } = await offlineStore(idb());
    const doc = createYDoc();
    const { editor, collab } = bound(doc);
    const session = attachYOfflineSession({
      binding: collab,
      key: ID,
      epoch: 'g1:first',
      loaded: null,
      offline: { stage: OFFLINE_STAGE, store: store!, persist: 'unsynced' },
      stopSync: () => {},
      onError: () => {},
    });
    type(editor, 'Sent');
    await session.flush();
    await markSynced(session, 'g1:first');
    await session.flush();
    expect(session.hasUnsyncedEdits).toBe(false);
    session.dispose();
    editor.dispose();
    expect((await prepareNote(ID)).loaded).toBeNull();
  });

  /**
   * A page synced at g1 makes `offline` edits; meanwhile the note moves to g2
   * with `meanwhile` applied; the page's verdict is stale, so it captures; a
   * fresh page at g2 recovers.
   */
  async function movedOn(
    offline: (editor: ReturnType<typeof bound>['editor']) => void,
    meanwhile: (editor: ReturnType<typeof bound>['editor']) => void = () => {},
    before: (editor: ReturnType<typeof bound>['editor']) => void = () => {},
  ) {
    const { store } = await offlineStore(idb());
    const server = createYDoc();
    const first = bound(server);
    type(first.editor, 'Shared start');
    type(first.editor, 'Second line');
    before(first.editor);
    const page = bound(createYDoc(Y.encodeStateAsUpdate(server)));
    const session = attachYOfflineSession({
      binding: page.collab,
      key: ID,
      epoch: 'g1:first',
      loaded: null,
      offline: { stage: OFFLINE_STAGE, store: store!, persist: 'unsynced' },
      stopSync: () => {},
      onError: () => {},
    });
    await markSynced(session, 'g1:first');
    offline(page.editor);
    await session.flush();
    meanwhile(first.editor);
    const moved = await session.serverEpoch('g1:second', { reason: 'stale' });
    expect(moved.kind).toBe('moved');
    expect(moved.kind === 'moved' && moved.saved.ok).toBe(true);
    expect(page.collab.status.kind).toBe('readonly');

    const freshDoc = createYDoc(Y.encodeStateAsUpdate(server));
    const fresh = bound(freshDoc);
    const freshSession = attachYOfflineSession({
      binding: fresh.collab,
      key: ID,
      epoch: 'g1:second',
      loaded: null,
      offline: { stage: OFFLINE_STAGE, store: store!, persist: 'unsynced' },
      stopSync: () => {},
      onError: () => {},
    });
    const recovered = await recoverYOfflineEdits({
      binding: fresh.collab,
      store,
      key: ID,
      epoch: 'g1:second',
      stage: OFFLINE_STAGE,
      autoReplay: OFFLINE_AUTO_REPLAY,
      leftovers: OFFLINE_LEFTOVERS,
      config: OFFLINE_CONFIG,
      session: freshSession,
    });
    expect(recovered.ok).toBe(true);
    const entries = recovered.ok ? recovered.value : [];
    // The note's lines, without the empty paragraph a new note starts with.
    const lines = fresh.editor.read(() => linesOf());
    // What the binding stored: a fresh read of the document, as the server and
    // every other client see it. The replay and the leftovers must be in it.
    const stored = readYState(Y.encodeStateAsUpdate(freshDoc), OFFLINE_CONFIG, linesOf);
    expect(stored).toEqual(lines);
    return { entries, lines, fresh };
  }

  const editLine = (index: number, text: string) => (editor: ReturnType<typeof bound>['editor']) =>
    editor.update(
      () => {
        const line = $getRoot().getChildAtIndex(index) as ElementNode;
        line.getLastDescendant()!.insertAfter($createTextNode(text));
      },
      { discrete: true },
    );

  // jot stores no block ids, so a capture's blocks are matched by position:
  // none is replayable, and every block the person added or changed goes
  // into the note at the top, under the leftovers label. Nothing is lost.
  it('writes what only this device added into the note that moved on, labelled, at the top', async () => {
    const { entries, lines } = await movedOn((editor) => type(editor, 'Written offline'));
    expect(entries).toHaveLength(1);
    expect(entries[0]!.capture.reason).toBe('stale');
    expect(entries[0]!.replay?.applied).toEqual([]);
    expect(lines).toEqual([
      expect.stringMatching(/^paragraph: Offline edits that didn’t merge · /),
      'quote: Written offline',
      'paragraph: Shared start',
      'paragraph: Second line',
    ]);
    expect(entries[0]!.capture.resolved).toBeDefined();
    expect(shownCaptures(entries)).toEqual([]);
  });

  it('keeps the note’s version of a block both sides changed, and writes the person’s under the label', async () => {
    const { entries, lines } = await movedOn(
      editLine(1, ' (mine, offline)'),
      editLine(1, ' (theirs, meanwhile)'),
    );
    const replay = entries[0]!.replay!;
    expect(replay.applied).toEqual([]);
    expect(replay.leftovers).toHaveLength(1);
    expect(lines).toEqual([
      expect.stringMatching(/^paragraph: Offline edits that didn’t merge · /),
      'quote: Shared start (mine, offline)',
      'paragraph: Shared start (theirs, meanwhile)',
      'paragraph: Second line',
    ]);
    expect(shownCaptures(entries)).toEqual([]);
  });

  /** Appends `text` to the last text of the note's last block. */
  const editLast = (editor: ReturnType<typeof bound>['editor'], text: string) =>
    editor.update(
      () => {
        const last = $getRoot().getLastChild() as ElementNode;
        last.getLastDescendant()!.insertAfter($createTextNode(text));
      },
      { discrete: true },
    );

  it.each([
    [
      'a list item',
      () => $createListNode('bullet').append($createListItemNode().append($createTextNode('Item'))),
    ],
    ['a heading', () => $createHeadingNode('h2').append($createTextNode('Heading'))],
    ['a code block', () => $createCodeNode().append($createTextNode('let a = 1;'))],
    [
      'a check list item',
      () =>
        $createListNode('check').append($createListItemNode(false).append($createTextNode('Todo'))),
    ],
  ])(
    'stores the leftovers of %s both sides changed: nothing is lost on the way to the document',
    async (_, $make) => {
      const { entries, lines } = await movedOn(
        (editor) => editLast(editor, ' (mine)'),
        (editor) => editLast(editor, ' (theirs)'),
        (editor) => editor.update(() => $getRoot().append($make()), { discrete: true }),
      );
      expect(entries).toHaveLength(1);
      expect(entries[0]!.replay?.leftovers.length).toBe(1);
      // movedOn checked that the stored document reads as the editor shows it:
      // the person's version is in both, after the label, and theirs stays.
      expect(lines.some((line) => line.includes('(theirs)'))).toBe(true);
      expect(lines.some((line) => line.includes('(mine)'))).toBe(true);
      expect(lines.some((line) => line.includes('Offline edits that didn’t merge'))).toBe(true);
    },
  );

  it('reapplies as one step: one undo takes the leftovers out again', async () => {
    const { fresh } = await movedOn(
      editLine(1, ' (mine, offline)'),
      editLine(1, ' (theirs, meanwhile)'),
    );
    fresh.editor.dispatchCommand(UNDO_COMMAND, undefined);
    expect(fresh.editor.read(linesOf)).toEqual([
      'paragraph: Shared start (theirs, meanwhile)',
      'paragraph: Second line',
    ]);
  });
});

describe('the leftovers label', () => {
  it('says when the edits were made', () => {
    const at = new Date(2026, 10, 15, 14, 5).getTime();
    expect(leftoversLabel(at)).toMatch(/^Offline edits that didn’t merge · Nov 15, 2:05\s?PM$/);
  });
});

describe('a replay whose record of being written is lost (D38)', () => {
  afterEach(() => vi.useRealTimers());

  it('never writes the same leftovers twice: the note records what went in', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { store: real } = await offlineStore(idb());
    // The store refuses only the write that marks a capture resolved.
    const store = new Proxy(real!, {
      get(target, name, receiver) {
        if (name === 'putCapture') {
          return (capture: Parameters<typeof target.putCapture>[0]) =>
            capture.resolved !== undefined
              ? Promise.resolve({ ok: false, error: { code: 'failed', message: 'refused' } })
              : target.putCapture(capture);
        }
        const value: unknown = Reflect.get(target, name, receiver);
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });
    const server = createYDoc();
    const first = bound(server);
    type(first.editor, 'Shared start');
    const page = bound(createYDoc(Y.encodeStateAsUpdate(server)));
    const session = attachYOfflineSession({
      binding: page.collab,
      key: ID,
      epoch: 'g1:first',
      loaded: null,
      offline: { stage: OFFLINE_STAGE, store, persist: 'unsynced' },
      stopSync: () => {},
      onError: () => {},
    });
    await markSynced(session, 'g1:first');
    type(page.editor, 'Written once');
    await session.flush();
    expect((await session.serverEpoch('g1:second', { reason: 'stale' })).kind).toBe('moved');

    const open = async () => {
      const doc = createYDoc(Y.encodeStateAsUpdate(server));
      const fresh = bound(doc);
      const freshSession = attachYOfflineSession({
        binding: fresh.collab,
        key: ID,
        epoch: 'g1:second',
        loaded: null,
        offline: { stage: OFFLINE_STAGE, store, persist: 'unsynced' },
        stopSync: () => {},
        onError: () => {},
      });
      const result = await recoverIntoNote({
        doc,
        binding: fresh.collab,
        store,
        key: ID,
        epoch: 'g1:second',
        session: freshSession,
        mayWrite: true,
      });
      // The first open stops on the refused write; the note records what went in.
      void result;
      // What this page wrote reaches the note (the server's copy).
      Y.applyUpdate(server, Y.encodeStateAsUpdate(doc));
      freshSession.dispose();
      fresh.editor.dispose();
    };
    await open();
    // Past the library's stale-claim time, a later page opens the note.
    vi.setSystemTime(Date.now() + 61_000);
    await open();
    const text = JSON.stringify(
      createYDoc(Y.encodeStateAsUpdate(server)).get('lexical-y').toJSON(),
    );
    expect(text.split('Written once').length - 1).toBe(1);
    page.editor.dispose();
    first.editor.dispose();
  });
});

describe('the record of written leftovers is exact (D38)', () => {
  afterEach(() => vi.useRealTimers());

  /** A note at g1:second and the store, holding the captures `make` puts. */
  async function noteWithCaptures(
    make: (store: YOfflineStore, server: ReturnType<typeof createYDoc>) => Promise<void>,
  ) {
    const { store } = await offlineStore(idb());
    const server = createYDoc();
    const first = bound(server);
    type(first.editor, 'Shared start');
    await make(store!, server);
    first.editor.dispose();
    return { store: store!, server };
  }

  /** A capture of the note with one line of its own, never synced. */
  async function capture(
    store: YOfflineStore,
    server: ReturnType<typeof createYDoc>,
    id: string,
    line: string,
    extra: Partial<Parameters<YOfflineStore['putCapture']>[0]> = {},
  ) {
    const page = bound(createYDoc(Y.encodeStateAsUpdate(server)));
    type(page.editor, line);
    await store.putCapture({
      id,
      key: ID,
      epoch: 'g1:first',
      reason: 'stale',
      capturedAt: 1000,
      state: Y.encodeStateAsUpdate(page.collab.binding.doc),
      json: null,
      text: null,
      differs: false,
      base: Y.encodeStateAsUpdate(server),
      claimed: false,
      ...extra,
    });
    page.editor.dispose();
  }

  /** A page opening the note: recovery into a fresh copy of the server's document. */
  async function open(
    store: YOfflineStore,
    server: ReturnType<typeof createYDoc>,
    { holdResolve = false }: { holdResolve?: boolean } = {},
  ) {
    const doc = createYDoc(Y.encodeStateAsUpdate(server));
    const fresh = bound(doc);
    const session = attachYOfflineSession({
      binding: fresh.collab,
      key: ID,
      epoch: 'g1:second',
      loaded: null,
      offline: { stage: OFFLINE_STAGE, store, persist: 'unsynced' },
      stopSync: () => {},
      onError: () => {},
    });
    const target = holdResolve
      ? (new Proxy(store, {
          get(base, name, receiver) {
            if (name === 'putCapture') {
              return (put: Parameters<YOfflineStore['putCapture']>[0]) =>
                put.resolved !== undefined
                  ? new Promise(() => {}) // The tab closes before it lands.
                  : base.putCapture(put);
            }
            const value: unknown = Reflect.get(base, name, receiver);
            return typeof value === 'function'
              ? (value as (...args: unknown[]) => unknown).bind(base)
              : value;
          },
        }) as YOfflineStore)
      : store;
    const done = recoverIntoNote({
      doc,
      binding: fresh.collab,
      store: target,
      key: ID,
      epoch: 'g1:second',
      session,
      mayWrite: true,
    });
    if (holdResolve) {
      // What the page wrote before it closed reaches the note; nothing after.
      await new Promise((resolve) => setTimeout(resolve, 50));
    } else {
      await done;
    }
    Y.applyUpdate(server, Y.encodeStateAsUpdate(doc));
    session.dispose();
    fresh.editor.dispose();
  }

  const noteText = (server: ReturnType<typeof createYDoc>) =>
    JSON.stringify(createYDoc(Y.encodeStateAsUpdate(server)).get('lexical-y').toJSON());

  it('a tab that closes before marking a capture resolved: the next open writes it once', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { store, server } = await noteWithCaptures((store, server) =>
      capture(store, server, 'c1', 'Written once'),
    );
    await open(store, server, { holdResolve: true });
    expect(noteText(server).split('Written once').length - 1).toBe(1);
    vi.setSystemTime(Date.now() + 61_000);
    await open(store, server);
    expect(noteText(server).split('Written once').length - 1).toBe(1);
  });

  it('records only the capture it wrote: another taken at the same moment, by a tab that died, still goes in', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { store, server } = await noteWithCaptures(async (store, server) => {
      await capture(store, server, 'c1', 'From this page');
      // Claimed by a tab that closed before it wrote anything.
      await capture(store, server, 'c2', 'From the tab that died', {
        claimed: true,
        claimedAt: Date.now(),
      });
    });
    await open(store, server, { holdResolve: true });
    expect(noteText(server)).toContain('From this page');
    expect(writtenCaptures(server)).toEqual(new Set(['c1']));
    vi.setSystemTime(Date.now() + 61_000);
    await open(store, server);
    const text = noteText(server);
    expect(text.split('From this page').length - 1).toBe(1);
    expect(text.split('From the tab that died').length - 1).toBe(1);
  });
});

describe('captures written into the note (D38)', () => {
  it('are recorded in the note, and the record reads back', async () => {
    const doc = createYDoc();
    expect(writtenCaptures(doc)).toEqual(new Set());
    doc.get('lexical-y').insert(0, 'the leftovers');
    recordWritten(doc, [
      { id: 'c1', capturedAt: 5 } as Parameters<typeof recordWritten>[1][number],
    ]);
    // Another client's copy of the note has the record too.
    const other = createYDoc(Y.encodeStateAsUpdate(doc));
    expect(writtenCaptures(other)).toEqual(new Set(['c1']));
  });

  it('count only where the note holds the write they name: the relay may refuse the leftovers and take the receipt', async () => {
    const page = createYDoc();
    page.get('lexical-y').insert(0, 'shared start');
    const server = createYDoc(Y.encodeStateAsUpdate(page));
    const updates: Uint8Array[] = [];
    page.on('update', (update: Uint8Array) => updates.push(update));
    page.get('lexical-y').insert(0, 'the leftovers, refused at the cap ');
    recordWritten(page, [
      { id: 'c1', capturedAt: 5 } as Parameters<typeof recordWritten>[1][number],
    ]);
    expect(updates).toHaveLength(2);
    // The relay applies the receipt alone.
    Y.applyUpdate(server, updates[1]!);
    expect(writtenCaptures(server)).toEqual(new Set());
    // A copy of the note from it, as another tab gets it: no receipt counts.
    expect(writtenCaptures(createYDoc(Y.encodeStateAsUpdate(server)))).toEqual(new Set());
    // With the leftovers too, it counts.
    Y.applyUpdate(server, updates[0]!);
    expect(writtenCaptures(server)).toEqual(new Set(['c1']));
  });
});

describe('copies an earlier jot kept in localStorage (D18)', () => {
  it('make one capture however often they are taken: its id is its content', async () => {
    const { store } = await offlineStore(idb());
    const doc = createYDoc();
    doc.get('lexical-y').insert(0, 'the same copy');
    const state = Y.encodeStateAsUpdate(doc);
    await Promise.all([
      captureLegacyCopy(store, ID, state, 1000),
      captureLegacyCopy(store, ID, state, 2000),
    ]);
    expect(await captureLegacyCopy(store, ID, state, 3000)).toBe('stored');
    const captures = await store!.captures(ID);
    expect(captures.ok && captures.value.length).toBe(1);
  });

  it('become captures of their note on this device, never merged', async () => {
    const { store } = await offlineStore(idb());
    const doc = createYDoc();
    doc.get('lexical-y').insert(0, 'old copy');
    expect(await captureLegacyCopy(store, ID, Y.encodeStateAsUpdate(doc), 1000)).toBe('stored');
    const captures = await store!.captures(ID);
    expect(captures.ok && captures.value.map((c) => [c.reason, c.epoch, c.base])).toEqual([
      ['legacy', null, null],
    ]);
    expect(await captureLegacyCopy(null, ID, Y.encodeStateAsUpdate(doc))).toBe('unavailable');
  });
});

describe('a capture behind the note', () => {
  it('holds nothing new when the note has every item and deletion it has', async () => {
    const note = createYDoc();
    note.get('lexical-y').insert(0, 'Hello world');
    const copy = Y.encodeStateAsUpdate(note);
    note.get('lexical-y').insert(11, ' again');
    expect(holdsNothingNew(copy, note)).toBe(true);
    // An item the note lacks, and a deletion it lacks, are new.
    const ahead = createYDoc(copy);
    ahead.get('lexical-y').insert(0, '!');
    expect(holdsNothingNew(Y.encodeStateAsUpdate(ahead), note)).toBe(false);
    const deleted = createYDoc(copy);
    deleted.get('lexical-y').delete(0, 5);
    expect(holdsNothingNew(Y.encodeStateAsUpdate(deleted), note)).toBe(false);
  });
});

/** A page's session on note `key` at `epoch`, with `text` typed and stored (not synced). */
async function storedEdit(
  store: YOfflineStore,
  key: string,
  text: string,
  { epoch = 'g1:first' }: { epoch?: string } = {},
) {
  const { editor, collab } = bound(createYDoc());
  const session = attachYOfflineSession({
    binding: collab,
    key,
    epoch,
    loaded: null,
    offline: { stage: OFFLINE_STAGE, store, persist: 'unsynced' },
    stopSync: () => {},
    onError: () => {},
  });
  type(editor, text);
  await session.flush();
  session.dispose();
  editor.dispose();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('the store, when it does not open', () => {
  it('is tried again on the next page instead of staying off', async () => {
    const first = await offlineStore({ indexedDB: undefined, IDBKeyRange: undefined });
    expect(first).toEqual({ store: null, problem: 'unavailable' });
    // A later note page (same visit) opens it.
    const second = await offlineStore(idb());
    expect(second.store).not.toBeNull();
    expect(second.problem).toBeNull();
  });

  it('reads a throw as a browser that keeps nothing, and runs without a store', async () => {
    const throwing = {
      indexedDB: {
        open() {
          throw new Error('SecurityError');
        },
      } as unknown as IDBFactory,
      IDBKeyRange,
    };
    const opened = await offlineStore(throwing);
    expect(opened).toEqual({ store: null, problem: 'unavailable' });
  });
});

describe('fresh client ids (never reused across reloads)', () => {
  it('starts a reloaded page from the stored edits with a client id none of them has', async () => {
    const { store } = await offlineStore(idb());
    await storedEdit(store!, ID, 'Typed before the reload');
    const prepared = await prepareNote(ID);
    const stored = prepared.loaded!.state!;
    const writers = new Set(Y.decodeUpdate(stored).structs.map((struct) => struct.id.client));
    const reloaded = createYDoc(stored);
    expect(writers.size).toBeGreaterThan(0);
    expect(writers.has(reloaded.clientID)).toBe(false);
  });
});

describe('in-app navigation', () => {
  it('waits for the session that let go of the note, then starts from what it stored', async () => {
    const { store } = await offlineStore(idb());
    const { editor, collab } = bound(createYDoc());
    const session = attachYOfflineSession({
      binding: collab,
      key: ID,
      epoch: 'g1:first',
      loaded: null,
      offline: { stage: OFFLINE_STAGE, store: store!, persist: 'unsynced' },
      stopSync: () => {},
      onError: () => {},
    });
    type(editor, 'Typed, then Go home');
    // NotePage's cleanup: flush, then let go; Back opens the note at once.
    noteReleasing(
      ID,
      session.flush().finally(() => session.dispose()),
    );
    const prepared = await prepareNote(ID);
    expect(prepared.loaded).toMatchObject({ epoch: 'g1:first', hasUnsyncedEdits: true });
    const doc = createYDoc(prepared.loaded!.state);
    expect(JSON.stringify(doc.get('lexical-y').toJSON())).toContain('Typed, then Go home');
    editor.dispose();
  });
});

/** The same database, through a store whose clock reads `at` (its rows' `updatedAt`). */
async function storeAt(indexed: ReturnType<typeof idb>, at: number): Promise<YOfflineStore> {
  const opened = await openYOfflineStore({
    idb: { indexedDB: indexed.indexedDB, IDBKeyRange: indexed.IDBKeyRange },
    locks: indexed.locks,
    now: () => at,
  });
  if (!opened.ok) {
    throw new Error(opened.error.message);
  }
  return opened.value;
}

describe('expiry (D38)', () => {
  it('removes slots and captures past 90 days, of every note, and keeps the rest', async () => {
    const indexed = idb();
    const { store } = await offlineStore(indexed);
    const day = 24 * 60 * 60 * 1000;
    const now = 400 * day;
    await storedEdit(await storeAt(indexed, now - LOCAL_COPY_MAX_AGE_MS - day), ID, 'Old');
    await storedEdit(await storeAt(indexed, now - day), 'BBBBBBBBBBBBBBBBBBBBBB', 'Recent');
    const copy = (text: string) => {
      const doc = createYDoc();
      doc.get('lexical-y').insert(0, text);
      return Y.encodeStateAsUpdate(doc);
    };
    await captureLegacyCopy(store, ID, copy('old copy'), now - LOCAL_COPY_MAX_AGE_MS - 1);
    await captureLegacyCopy(store, ID, copy('recent copy'), now - 1000);
    expect(await purgeExpired(store!, now)).toBe(2);
    const old = await store!.slots(ID);
    expect(old.ok && old.value).toEqual([]);
    const recent = await store!.slots('BBBBBBBBBBBBBBBBBBBBBB');
    expect(recent.ok && recent.value.length).toBe(1);
    const captures = await store!.captures(ID);
    expect(captures.ok && captures.value.map((c) => c.capturedAt)).toEqual([now - 1000]);
  });

  it('never loads a slot past 90 days into a note page, and removes it', async () => {
    const indexed = idb();
    const { store } = await offlineStore(indexed);
    const day = 24 * 60 * 60 * 1000;
    const now = 400 * day;
    await storedEdit(await storeAt(indexed, now - LOCAL_COPY_MAX_AGE_MS - day), ID, 'Too old');
    expect((await prepareNote(ID, undefined, now)).loaded).toBeNull();
    const slots = await store!.slots(ID);
    expect(slots.ok && slots.value).toEqual([]);
  });

  it('purges on startup only where the database exists, so a visit creates none', async () => {
    expect(LOCAL_COPIES_DATABASE).toBe(OFFLINE_DATABASE);
    const empty = new IDBFactory();
    expect(await hasLocalCopies(empty)).toBe(false);
    expect((await empty.databases()).map((d) => d.name)).not.toContain(OFFLINE_DATABASE);
    const indexed = idb();
    await offlineStore(indexed);
    expect(await hasLocalCopies(indexed.indexedDB)).toBe(true);
    expect(await purgeExpiredOnStartup()).toBe(0);
  });
});

describe('Clear local copies (D38)', () => {
  it('counts the notes with unsynced edits, and clears every one', async () => {
    const { store } = await offlineStore(idb());
    expect(await countLocalCopies(store!)).toEqual({ notes: 0 });
    await storedEdit(store!, ID, 'One');
    await storedEdit(store!, 'BBBBBBBBBBBBBBBBBBBBBB', 'Two');
    await captureLegacyCopy(store, 'CCCCCCCCCCCCCCCCCCCCCC', Y.encodeStateAsUpdate(createYDoc()));
    expect(await countLocalCopies(store!)).toEqual({ notes: 3 });
    expect(await clearLocalCopies(store!)).toBe(true);
    expect(await countLocalCopies(store!)).toEqual({ notes: 0 });
    expect((await prepareNote(ID)).loaded).toBeNull();
  });
});

describe('a copy the note can’t be opened from (D38)', () => {
  it('is set aside as one capture, however many pages do it at once, and its slot goes', async () => {
    const { store } = await offlineStore(idb());
    await storedEdit(store!, ID, 'Set aside, not lost');
    const [first, second] = await Promise.all([prepareNote(ID), prepareNote(ID)]);
    expect(first.loaded).not.toBeNull();
    await Promise.all([setAsideLoaded(first, ID), setAsideLoaded(second, ID)]);
    const captures = await store!.captures(ID);
    expect(captures.ok && captures.value.length).toBe(1);
    const kept = createYDoc(captures.ok ? captures.value[0]!.state : null);
    expect(JSON.stringify(kept.get('lexical-y').toJSON())).toContain('Set aside, not lost');
    expect((await prepareNote(ID)).loaded).toBeNull();
  });
});

describe('a copy on this device that does not read', () => {
  it('keeps what reads as a capture of the note, and says why', async () => {
    const indexed = idb();
    const { store } = await offlineStore(indexed);
    // Two rows: the whole document, then one more update.
    {
      const { editor, collab } = bound(createYDoc());
      const session = attachYOfflineSession({
        binding: collab,
        key: ID,
        epoch: 'g1:first',
        loaded: null,
        offline: { stage: OFFLINE_STAGE, store: store!, persist: 'unsynced' },
        stopSync: () => {},
        onError: () => {},
      });
      type(editor, 'Kept despite a bad row');
      await session.flush();
      type(editor, 'Lost with the bad row');
      await session.flush();
      session.dispose();
      editor.dispose();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    // A row that isn't what the store wrote.
    await new Promise<void>((resolve, reject) => {
      const open = indexed.indexedDB.open(OFFLINE_DATABASE);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const names = [...db.objectStoreNames];
        const tx = db.transaction(names, 'readwrite');
        const rows = tx.objectStore(names.find((n) => /row|slot|update/i.test(n)) ?? names[0]!);
        const cursor = rows.openCursor();
        let broke = false;
        let seen = 0;
        cursor.onsuccess = () => {
          const at = cursor.result;
          if (at === null || broke) {
            return;
          }
          const value = at.value as Record<string, unknown>;
          // The second row: the first, the whole document, still reads.
          if (seen++ === 0) {
            at.continue();
            return;
          }
          for (const field of Object.keys(value)) {
            if (value[field] instanceof Uint8Array && !broke) {
              at.update({ ...value, [field]: new Uint8Array([255, 255, 255]) });
              broke = true;
            }
          }
          at.continue();
        };
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
    });
    // Two pages read the broken copy at once: one capture between them.
    const [prepared] = await Promise.all([prepareNote(ID), prepareNote(ID)]);
    expect(prepared.problem).toBe('corrupt');
    expect(prepared.loaded).toBeNull();
    const captures = await store!.captures(ID);
    expect(captures.ok && captures.value.length).toBe(1);
    const kept = createYDoc(captures.ok ? captures.value[0]!.state : null);
    expect(JSON.stringify(kept.get('lexical-y').toJSON())).toContain('Kept despite a bad row');
    // The slot went with its bad row; the capture holds what read.
    const slots = await store!.slots(ID);
    expect(slots.ok && slots.value).toEqual([]);
  });
});

describe('failed preflight and receipt races during recovery (D38, J-009)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  function attach(page: ReturnType<typeof bound>, store: YOfflineStore, epoch: string) {
    return attachYOfflineSession({
      binding: page.collab,
      key: ID,
      epoch,
      loaded: null,
      offline: { stage: OFFLINE_STAGE, store, persist: 'unsynced' },
      stopSync: () => {},
      onError: () => {},
    });
  }

  /**
   * Aborts real fake-indexeddb transactions on demand: resolved-mark puts and
   * readonly capture reads. Restored by `vi.restoreAllMocks()` in `afterEach`.
   */
  function installCaptureAbortSpies(initial?: {
    abortResolvedPut?: boolean;
    abortCaptureRead?: boolean;
  }) {
    const state = {
      abortResolvedPut: initial?.abortResolvedPut ?? false,
      abortCaptureRead: initial?.abortCaptureRead ?? false,
      resolvedAborts: 0,
      readAborts: 0,
    };
    const originalPut = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore,
      value: unknown,
      key?: IDBValidKey,
    ) {
      const request = Reflect.apply(originalPut, this, [value, key]);
      if (
        this.name === 'captures' &&
        typeof value === 'object' &&
        value !== null &&
        'resolved' in value &&
        value.resolved !== undefined &&
        state.abortResolvedPut
      ) {
        state.abortResolvedPut = false;
        state.resolvedAborts++;
        this.transaction.abort();
      }
      return request;
    });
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
        state.abortCaptureRead
      ) {
        state.abortCaptureRead = false;
        state.readAborts++;
        this.transaction.abort();
      }
      return request;
    });
    return state;
  }

  /** Creates one real stale capture for `text` on `server` at `g1:first` -> `g1:second`. */
  async function createStaleCapture(
    store: YOfflineStore,
    server: ReturnType<typeof createYDoc>,
    text: string,
  ): Promise<void> {
    const offlineDoc = createYDoc(Y.encodeStateAsUpdate(server));
    const offlinePage = bound(offlineDoc);
    const offlineSession = attach(offlinePage, store, 'g1:first');
    try {
      await markSynced(offlineSession, 'g1:first');
      type(offlinePage.editor, text);
      await offlineSession.flush();
      const moved = await offlineSession.serverEpoch('g1:second', { reason: 'stale' });
      expect(moved.kind).toBe('moved');
      expect(moved.kind === 'moved' && moved.saved.ok).toBe(true);
    } finally {
      offlineSession.dispose();
      offlinePage.editor.dispose();
      offlineDoc.destroy();
    }
  }

  /** Opens a synced page at `g1:second`, runs recovery, verifies stored state, and relays to `server`. */
  async function openAndRecover(store: YOfflineStore, server: ReturnType<typeof createYDoc>) {
    const doc = createYDoc(Y.encodeStateAsUpdate(server));
    const page = bound(doc);
    const session = attach(page, store, 'g1:second');
    try {
      await markSynced(session, 'g1:second');
      const result = await recoverIntoNote({
        doc,
        binding: page.collab,
        store,
        key: ID,
        epoch: 'g1:second',
        session,
        mayWrite: true,
      });
      const editorLines = page.editor.read(linesOf);
      const storedLines = readYState(Y.encodeStateAsUpdate(doc), OFFLINE_CONFIG, linesOf);
      expect(storedLines).toEqual(editorLines);
      Y.applyUpdate(server, Y.encodeStateAsUpdate(doc));
      await session.flush();
      return { result, editorLines, storedLines };
    } finally {
      session.dispose();
      page.editor.dispose();
      doc.destroy();
    }
  }

  /** Runs peer recovery of `capture` on a separate store and returns its Yjs update. */
  async function buildPeerRecoveryUpdate(
    server: ReturnType<typeof createYDoc>,
    capture: Parameters<YOfflineStore['putCapture']>[0],
  ): Promise<Uint8Array> {
    const peerIndexed = idb();
    const peerOpened = await openYOfflineStore({
      idb: { indexedDB: peerIndexed.indexedDB, IDBKeyRange: peerIndexed.IDBKeyRange },
      locks: peerIndexed.locks,
    });
    if (!peerOpened.ok) {
      throw new Error(peerOpened.error.message);
    }
    const peerStore = peerOpened.value;
    const peerDoc = createYDoc(Y.encodeStateAsUpdate(server));
    const peerPage = bound(peerDoc);
    const peerSession = attach(peerPage, peerStore, 'g1:second');
    try {
      await markSynced(peerSession, 'g1:second');
      await peerStore.putCapture({ ...capture, claimed: false });
      const peerResult = await recoverIntoNote({
        doc: peerDoc,
        binding: peerPage.collab,
        store: peerStore,
        key: ID,
        epoch: 'g1:second',
        session: peerSession,
        mayWrite: true,
      });
      expect(peerResult.ok).toBe(true);
      return Y.encodeStateAsUpdate(peerDoc);
    } finally {
      peerSession.dispose();
      peerPage.editor.dispose();
      peerDoc.destroy();
      peerStore.close();
    }
  }

  // Real fake-indexeddb transaction aborts on the resolved-mark write and the
  // preflight captures() read; no capture, claim or receipt row is forged.
  it.each([
    ['fault', true, true],
    ['retry-control', true, false],
    ['no-failure-control', false, false],
  ] as const)(
    '%s: a receipted capture is never inserted again, even when preflight enumeration aborts',
    async (_scenario, abortResolve, abortRead) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-02T02:00:00Z'));

      const text = 'Written once';
      const faults = installCaptureAbortSpies({ abortResolvedPut: abortResolve });
      let trackRetry = false;
      let retryCapturesCalls = 0;
      let retryClaimCalls = 0;

      const opened = await offlineStore(idb());
      expect(opened.store).not.toBeNull();
      const real = opened.store!;
      const store = new Proxy(real, {
        get(target, name, receiver) {
          if (name === 'captures') {
            return async (key: string) => {
              if (trackRetry) {
                retryCapturesCalls++;
              }
              return target.captures(key);
            };
          }
          if (name === 'claimCapture') {
            return async (...args: Parameters<YOfflineStore['claimCapture']>) => {
              if (trackRetry) {
                retryClaimCalls++;
              }
              return target.claimCapture(...args);
            };
          }
          const value: unknown = Reflect.get(target, name, receiver);
          return typeof value === 'function'
            ? (value as (...args: unknown[]) => unknown).bind(target)
            : value;
        },
      });

      const server = createYDoc();
      try {
        const seed = bound(server);
        type(seed.editor, 'Shared start');
        seed.editor.dispose();

        await createStaleCapture(store, server, text);
        const initial = await real.captures(ID);
        expect(initial.ok && initial.value.length).toBe(1);
        if (!initial.ok) {
          throw new Error(initial.error.message);
        }
        const captureId = initial.value[0]!.id;

        const first = await openAndRecover(store, server);
        expect(first.storedLines.filter((line) => line === `quote: ${text}`)).toHaveLength(1);
        expect(writtenCaptures(server).has(captureId)).toBe(true);
        const afterFirst = await real.captures(ID);
        expect(afterFirst.ok && afterFirst.value.length).toBe(1);
        if (!afterFirst.ok) {
          throw new Error(afterFirst.error.message);
        }
        expect(afterFirst.value[0]!.resolved === undefined).toBe(abortResolve);
        if (abortResolve) {
          expect(first.result).toMatchObject({ ok: false, error: { code: 'failed' } });
          expect(afterFirst.value[0]!.claimed).toBe(true);
          expect(afterFirst.value[0]!.claimedWrite).toBeUndefined();
        } else {
          expect(first.result.ok).toBe(true);
        }

        // Past the 60 s stale-claim timeout, reopen with the fault injection active.
        vi.setSystemTime(Date.now() + 61_000);
        faults.abortCaptureRead = abortRead;
        trackRetry = true;
        const retry = await openAndRecover(store, server);
        trackRetry = false;

        expect(faults.resolvedAborts).toBe(abortResolve ? 1 : 0);
        expect(faults.readAborts).toBe(abortRead ? 1 : 0);
        expect(retry.storedLines.filter((line) => line === `quote: ${text}`)).toHaveLength(1);

        const afterRetry = await real.captures(ID);
        expect(afterRetry.ok).toBe(true);
        if (!afterRetry.ok) {
          throw new Error(afterRetry.error.message);
        }

        if (abortRead) {
          // Failed preflight fails closed: never enters replay, preserves the capture.
          expect(retry.result).toMatchObject({ ok: false, error: { code: 'failed' } });
          expect(retryCapturesCalls).toBe(1);
          expect(retryClaimCalls).toBe(0);
          expect(afterRetry.value).toHaveLength(1);

          // A later clean open still works: deletes the receipted capture without reinserting.
          const clean = await openAndRecover(store, server);
          expect(clean.result).toEqual({ ok: true, value: [] });
          expect(clean.storedLines.filter((line) => line === `quote: ${text}`)).toHaveLength(1);
          const afterClean = await real.captures(ID);
          expect(afterClean.ok && afterClean.value).toEqual([]);
        } else {
          expect(retry.result).toEqual({ ok: true, value: [] });
          expect(afterRetry.value).toEqual([]);
        }
      } finally {
        real.close();
        server.destroy();
      }
    },
  );

  it('preserves pending captures on a failed preflight read and recovers them on the next clean open', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-02T02:00:00Z'));

    const faults = installCaptureAbortSpies({ abortResolvedPut: true });
    const opened = await offlineStore(idb());
    const store = opened.store!;
    const server = createYDoc();
    try {
      const seed = bound(server);
      type(seed.editor, 'Shared start');
      seed.editor.dispose();

      // First capture is written and receipted, but its resolved mark aborts.
      await createStaleCapture(store, server, 'Already in note');
      const first = await openAndRecover(store, server);
      expect(first.result).toMatchObject({ ok: false, error: { code: 'failed' } });
      expect(first.storedLines.filter((line) => line === 'quote: Already in note')).toHaveLength(1);

      // A second offline capture arrives before the next open.
      vi.setSystemTime(Date.now() + 61_000);
      await createStaleCapture(store, server, 'Pending second capture');
      const bothBefore = await store.captures(ID);
      expect(bothBefore.ok && bothBefore.value).toHaveLength(2);

      // Failed preflight defers everything and preserves both captures.
      faults.abortCaptureRead = true;
      const deferred = await openAndRecover(store, server);
      expect(deferred.result).toMatchObject({ ok: false, error: { code: 'failed' } });
      expect(deferred.storedLines.filter((line) => line === 'quote: Already in note')).toHaveLength(
        1,
      );
      expect(
        deferred.storedLines.filter((line) => line === 'quote: Pending second capture'),
      ).toHaveLength(0);
      const preserved = await store.captures(ID);
      expect(preserved.ok && preserved.value).toHaveLength(2);

      // Next clean open deletes the receipted capture and replays the pending one once.
      const clean = await openAndRecover(store, server);
      expect(clean.result).toEqual({ ok: true, value: [] });
      expect(clean.storedLines.filter((line) => line === 'quote: Already in note')).toHaveLength(1);
      expect(
        clean.storedLines.filter((line) => line === 'quote: Pending second capture'),
      ).toHaveLength(1);
      const afterClean = await store.captures(ID);
      expect(afterClean.ok && afterClean.value).toHaveLength(1);
      expect(afterClean.ok && afterClean.value[0]!.resolved).toBeDefined();
    } finally {
      store.close();
      server.destroy();
    }
  });

  it('disables replay when preflight deleteCapture fails, and cleans up once deletes succeed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-02T02:00:00Z'));

    let failResolve = true;
    let failDelete = false;
    let trackBlocked = false;
    let blockedClaimCalls = 0;
    const opened = await offlineStore(idb());
    const real = opened.store!;
    const store = new Proxy(real, {
      get(target, name, receiver) {
        if (name === 'putCapture') {
          return (capture: Parameters<YOfflineStore['putCapture']>[0]) => {
            if (capture.resolved !== undefined && failResolve) {
              failResolve = false;
              return Promise.resolve({
                ok: false as const,
                error: { code: 'failed' as const, message: 'refused' },
              });
            }
            return target.putCapture(capture);
          };
        }
        if (name === 'deleteCapture') {
          return (key: string, captureId: string) => {
            if (failDelete) {
              return Promise.resolve({
                ok: false as const,
                error: { code: 'failed' as const, message: 'delete refused' },
              });
            }
            return target.deleteCapture(key, captureId);
          };
        }
        if (name === 'claimCapture') {
          return (...args: Parameters<YOfflineStore['claimCapture']>) => {
            if (trackBlocked) {
              blockedClaimCalls++;
            }
            return target.claimCapture(...args);
          };
        }
        const value: unknown = Reflect.get(target, name, receiver);
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });

    const server = createYDoc();
    try {
      const seed = bound(server);
      type(seed.editor, 'Shared start');
      seed.editor.dispose();

      await createStaleCapture(store, server, 'Delete failed once');
      const first = await openAndRecover(store, server);
      expect(first.result).toMatchObject({ ok: false, error: { code: 'failed' } });

      vi.setSystemTime(Date.now() + 61_000);
      failDelete = true;
      trackBlocked = true;
      const blocked = await openAndRecover(store, server);
      trackBlocked = false;
      expect(blocked.result).toEqual({ ok: true, value: [] });
      expect(blockedClaimCalls).toBe(0);
      expect(
        blocked.storedLines.filter((line) => line === 'quote: Delete failed once'),
      ).toHaveLength(1);
      const stillStored = await real.captures(ID);
      expect(stillStored.ok && stillStored.value).toHaveLength(1);

      failDelete = false;
      const clean = await openAndRecover(store, server);
      expect(clean.result).toEqual({ ok: true, value: [] });
      expect(clean.storedLines.filter((line) => line === 'quote: Delete failed once')).toHaveLength(
        1,
      );
      const cleared = await real.captures(ID);
      expect(cleared.ok && cleared.value).toEqual([]);
    } finally {
      real.close();
      server.destroy();
    }
  });

  it('keeps receipted captures durable across serial and overlapping unsynced refreshes until synced', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-02T02:00:00Z'));

    const faults = installCaptureAbortSpies({ abortResolvedPut: true });
    const opened = await offlineStore(idb());
    const real = opened.store!;
    const server = createYDoc();
    try {
      const seed = bound(server);
      type(seed.editor, 'Shared start');
      seed.editor.dispose();

      await createStaleCapture(real, server, 'Unsynced durable');
      const doc = createYDoc(Y.encodeStateAsUpdate(server));
      const page = bound(doc);
      const session = attach(page, real, 'g1:second');
      try {
        await markSynced(session, 'g1:second');

        // Overlapping refreshes on the same session: B finishes preflight before A
        // replays, then resumes after A inserts the leftovers and receipt while
        // `session.hasUnsyncedEdits` is still true.
        let releaseB!: () => void;
        const bReady = new Promise<void>((resolve) => {
          releaseB = resolve;
        });
        let bEnteredPreflight!: () => void;
        const waitForBPreflight = new Promise<void>((resolve) => {
          bEnteredPreflight = resolve;
        });
        let bDelayed = false;
        const storeForB = new Proxy(real, {
          get(target, name, receiver) {
            if (name === 'captures') {
              return async (key: string) => {
                const res = await target.captures(key);
                if (!bDelayed) {
                  bDelayed = true;
                  bEnteredPreflight();
                  await bReady;
                }
                return res;
              };
            }
            const value: unknown = Reflect.get(target, name, receiver);
            return typeof value === 'function'
              ? (value as (...args: unknown[]) => unknown).bind(target)
              : value;
          },
        });

        let runB: Promise<Awaited<ReturnType<typeof recoverIntoNote>>> | null = null;
        try {
          runB = recoverIntoNote({
            doc,
            binding: page.collab,
            store: storeForB,
            key: ID,
            epoch: 'g1:second',
            session,
            mayWrite: true,
          });
          await waitForBPreflight;

          // Call A writes the leftovers + receipt, and its resolved-mark write aborts.
          const resA = await recoverIntoNote({
            doc,
            binding: page.collab,
            store: real,
            key: ID,
            epoch: 'g1:second',
            session,
            mayWrite: true,
          });
          expect(resA).toMatchObject({ ok: false, error: { code: 'failed' } });
          expect(faults.resolvedAborts).toBe(1);
          expect(session.hasUnsyncedEdits).toBe(true);

          // Now release B: it sees the receipt in `writtenAfter` while unsynced.
          releaseB();
          const resB = await runB;
          runB = null;
          expect(resB).toEqual({ ok: true, value: [] });
          expect(
            readYState(Y.encodeStateAsUpdate(doc), OFFLINE_CONFIG, linesOf).filter(
              (line) => line === 'quote: Unsynced durable',
            ),
          ).toHaveLength(1);
          // Overlapping unsynced refresh must NOT delete the capture before sync.
          const afterOverlap = await real.captures(ID);
          expect(afterOverlap.ok && afterOverlap.value).toHaveLength(1);

          // Serial unsynced refresh (past stale-claim timeout) must neither reinsert
          // nor delete the capture before sync.
          vi.setSystemTime(Date.now() + 61_000);
          const resSerial = await recoverIntoNote({
            doc,
            binding: page.collab,
            store: real,
            key: ID,
            epoch: 'g1:second',
            session,
            mayWrite: true,
          });
          expect(resSerial).toEqual({ ok: true, value: [] });
          expect(
            readYState(Y.encodeStateAsUpdate(doc), OFFLINE_CONFIG, linesOf).filter(
              (line) => line === 'quote: Unsynced durable',
            ),
          ).toHaveLength(1);
          const afterSerial = await real.captures(ID);
          expect(afterSerial.ok && afterSerial.value).toHaveLength(1);

          // Once synced, cleanup deletes the receipted capture cleanly.
          await markSynced(session, 'g1:second');
          expect(session.hasUnsyncedEdits).toBe(false);
          const resSynced = await recoverIntoNote({
            doc,
            binding: page.collab,
            store: real,
            key: ID,
            epoch: 'g1:second',
            session,
            mayWrite: true,
          });
          expect(resSynced).toEqual({ ok: true, value: [] });
          const afterSynced = await real.captures(ID);
          expect(afterSynced.ok && afterSynced.value).toEqual([]);
        } finally {
          releaseB();
          await runB?.catch(() => {});
        }
      } finally {
        session.dispose();
        page.editor.dispose();
        doc.destroy();
      }
    } finally {
      real.close();
      server.destroy();
    }
  });

  it('rawUnwrittenCaptures omits already-receipted captures while listing unreceipted ones', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-02T02:00:00Z'));

    const faults = installCaptureAbortSpies({ abortResolvedPut: true });
    const opened = await offlineStore(idb());
    const store = opened.store!;
    const server = createYDoc();
    try {
      const seed = bound(server);
      type(seed.editor, 'Shared start');
      seed.editor.dispose();

      await createStaleCapture(store, server, 'Capture A written');
      // Distinct timestamps ensure A always sorts strictly before B by capturedAt.
      vi.setSystemTime(Date.now() + 1_000);
      await createStaleCapture(store, server, 'Capture B pending');
      const initial = await store.captures(ID);
      expect(initial.ok && initial.value).toHaveLength(2);
      if (!initial.ok) {
        throw new Error(initial.error.message);
      }
      const [captureA, captureB] = initial.value;

      const doc = createYDoc(Y.encodeStateAsUpdate(server));
      const page = bound(doc);
      const session = attach(page, store, 'g1:second');
      try {
        await markSynced(session, 'g1:second');
        // Recovery writes A + receipt, then aborts on A's resolved-mark put before reaching B.
        const result = await recoverIntoNote({
          doc,
          binding: page.collab,
          store,
          key: ID,
          epoch: 'g1:second',
          session,
          mayWrite: true,
        });
        expect(result).toMatchObject({ ok: false, error: { code: 'failed' } });
        expect(faults.resolvedAborts).toBe(1);

        // Both captures remain unresolved in IndexedDB, A appears once in the note,
        // and the fallback lists only B.
        const stored = await store.captures(ID);
        expect(stored.ok && stored.value.map((c) => c.id)).toEqual([captureA!.id, captureB!.id]);
        expect(
          readYState(Y.encodeStateAsUpdate(doc), OFFLINE_CONFIG, linesOf).filter(
            (line) => line === 'quote: Capture A written',
          ),
        ).toHaveLength(1);
        const fallback = await rawUnwrittenCaptures(store, ID, doc);
        expect(fallback.map((entry) => entry.capture.id)).toEqual([captureB!.id]);
      } finally {
        session.dispose();
        page.editor.dispose();
        doc.destroy();
      }
    } finally {
      store.close();
      server.destroy();
    }
  });

  it('putOnce fails closed on a failed captures() read instead of overwriting a claimed/resolved capture', async () => {
    const opened = await offlineStore(idb());
    const store = opened.store!;
    try {
      const doc = createYDoc();
      doc.get('lexical-y').insert(0, 'legacy edits');
      const state = Y.encodeStateAsUpdate(doc);
      doc.destroy();

      expect(await captureLegacyCopy(store, ID, state, 1000)).toBe('stored');
      const before = await store.captures(ID);
      expect(before.ok && before.value).toHaveLength(1);
      if (!before.ok) {
        throw new Error(before.error.message);
      }
      const existing = before.value[0]!;
      const resolvedMark = { at: 2000, inserted: [], vector: new Uint8Array([0]) };
      const marked = await store.putCapture({
        ...existing,
        claimed: true,
        claimedAt: 2000,
        resolved: resolvedMark,
      });
      expect(marked.ok).toBe(true);

      const faults = installCaptureAbortSpies({ abortCaptureRead: true });
      expect(await captureLegacyCopy(store, ID, state, 3000)).toBe('later');
      expect(faults.readAborts).toBe(1);
      const after = await store.captures(ID);
      expect(after.ok && after.value).toHaveLength(1);
      if (!after.ok) {
        throw new Error(after.error.message);
      }
      expect(after.value[0]!.claimed).toBe(true);
      expect(after.value[0]!.claimedAt).toBe(2000);
      expect(after.value[0]!.resolved).toBeDefined();
    } finally {
      store.close();
    }
  });

  it.each(['before-claim', 'during-claim', 'during-post-claim-check'] as const)(
    'does not insert leftovers when a remote receipt arrives %s',
    async (timing) => {
      const opened = await offlineStore(idb());
      const real = opened.store!;
      const server = createYDoc();
      try {
        const seed = bound(server);
        type(seed.editor, 'Shared start');
        seed.editor.dispose();

        await createStaleCapture(real, server, 'Raced receipt');
        const initial = await real.captures(ID);
        expect(initial.ok && initial.value).toHaveLength(1);
        if (!initial.ok) {
          throw new Error(initial.error.message);
        }
        const peerUpdate = await buildPeerRecoveryUpdate(server, initial.value[0]!);

        const doc = createYDoc(Y.encodeStateAsUpdate(server));
        const page = bound(doc);
        const session = attach(page, real, 'g1:second');
        let injected = false;
        let underlyingClaims = 0;
        const racingStore = new Proxy(real, {
          get(target, name, receiver) {
            if (name === 'slots' && timing === 'before-claim') {
              return async (key: string) => {
                const res = await target.slots(key);
                if (!injected) {
                  injected = true;
                  Y.applyUpdate(doc, peerUpdate, 'remote');
                }
                return res;
              };
            }
            if (name === 'claimCapture') {
              return async (...args: Parameters<YOfflineStore['claimCapture']>) => {
                underlyingClaims++;
                const claimed = await target.claimCapture(...args);
                if (timing === 'during-claim' && !injected) {
                  injected = true;
                  Y.applyUpdate(doc, peerUpdate, 'remote');
                }
                return claimed;
              };
            }
            if (name === 'captures' && timing === 'during-post-claim-check') {
              return async (key: string) => {
                const res = await target.captures(key);
                if (underlyingClaims > 0 && !injected) {
                  injected = true;
                  Y.applyUpdate(doc, peerUpdate, 'remote');
                }
                return res;
              };
            }
            const value: unknown = Reflect.get(target, name, receiver);
            return typeof value === 'function'
              ? (value as (...args: unknown[]) => unknown).bind(target)
              : value;
          },
        });
        try {
          await markSynced(session, 'g1:second');
          const result = await recoverIntoNote({
            doc,
            binding: page.collab,
            store: racingStore,
            key: ID,
            epoch: 'g1:second',
            session,
            mayWrite: true,
          });
          expect(result).toEqual({ ok: true, value: [] });
          expect(underlyingClaims).toBe(timing === 'before-claim' ? 0 : 1);
          const storedLines = readYState(Y.encodeStateAsUpdate(doc), OFFLINE_CONFIG, linesOf);
          expect(storedLines.filter((line) => line === 'quote: Raced receipt')).toHaveLength(1);
          const remaining = await real.captures(ID);
          expect(remaining.ok && remaining.value).toEqual([]);
        } finally {
          session.dispose();
          page.editor.dispose();
          doc.destroy();
        }
      } finally {
        real.close();
        server.destroy();
      }
    },
  );

  it('deduplicates captures when two tabs concurrently restore one closed writer on a moved generation (J-008)', async () => {
    const indexed = idb();
    const { store } = await offlineStore(indexed);
    expect(store).not.toBeNull();
    const server = createYDoc();
    try {
      const seed = bound(server);
      type(seed.editor, 'Shared base');
      seed.editor.dispose();

      // One writer goes offline, types a unique line, flushes to IndexedDB, and closes.
      const writerDoc = createYDoc(Y.encodeStateAsUpdate(server));
      const writerPage = bound(writerDoc);
      const writerSession = attach(writerPage, store!, 'g1:first');
      try {
        await markSynced(writerSession, 'g1:first');
        type(writerPage.editor, 'Unique offline marker');
        await writerSession.flush();
      } finally {
        writerSession.dispose();
        writerPage.editor.dispose();
        writerDoc.destroy();
      }
      await new Promise((resolve) => setTimeout(resolve, 0));

      // Two tabs prepare and restore the same closed writer's slot before either hears the new generation.
      const [prepA, prepB] = await Promise.all([prepareNote(ID), prepareNote(ID)]);
      expect(prepA.loaded).not.toBeNull();
      expect(prepB.loaded).not.toBeNull();

      const docA = createYDoc(prepA.loaded!.state);
      const pageA = bound(docA);
      const sessionA = attachYOfflineSession({
        binding: pageA.collab,
        key: ID,
        epoch: prepA.loaded!.epoch,
        loaded: prepA.loaded,
        offline: { stage: OFFLINE_STAGE, store: store!, persist: 'unsynced' },
        stopSync: () => {},
        onError: () => {},
      });

      const docB = createYDoc(prepB.loaded!.state);
      const pageB = bound(docB);
      const sessionB = attachYOfflineSession({
        binding: pageB.collab,
        key: ID,
        epoch: prepB.loaded!.epoch,
        loaded: prepB.loaded,
        offline: { stage: OFFLINE_STAGE, store: store!, persist: 'unsynced' },
        stopSync: () => {},
        onError: () => {},
      });

      try {
        const [verdictA, verdictB] = await Promise.all([
          sessionA.serverEpoch('g1:second', { reason: 'stale' }),
          sessionB.serverEpoch('g1:second', { reason: 'stale' }),
        ]);
        expect(verdictA.kind).toBe('moved');
        expect(verdictB.kind).toBe('moved');
        if (verdictA.kind !== 'moved' || verdictB.kind !== 'moved') {
          throw new Error('expected moved verdicts');
        }
        expect(verdictA.saved.ok).toBe(true);
        expect(verdictB.saved.ok).toBe(true);
        // Exactly one tab creates the capture; the other deduplicates to capture: null.
        const capturesReturned = [verdictA.capture, verdictB.capture].filter((c) => c !== null);
        expect(capturesReturned).toHaveLength(1);
      } finally {
        sessionA.dispose();
        pageA.editor.dispose();
        docA.destroy();
        sessionB.dispose();
        pageB.editor.dispose();
        docB.destroy();
      }

      const stored = await store!.captures(ID);
      expect(stored.ok && stored.value).toHaveLength(1);

      const recovered = await openAndRecover(store!, server);
      expect(recovered.result).toEqual({ ok: true, value: [] });
      expect(
        recovered.storedLines.filter((line) => line === 'quote: Unique offline marker'),
      ).toHaveLength(1);
    } finally {
      store!.close();
      server.destroy();
    }
  });

  it('recovers offline new comments and reply-only edits across a generation change, and keeps captures unresolved on read-only notes (D34, D45)', async () => {
    const globals = idb();
    const { store } = await offlineStore(globals);
    expect(store).not.toBeNull();

    // Case 1: New comment created offline -> close tab -> generation changes -> reopen.
    const base1 = createYDoc();
    const pBase1 = bound(base1);
    pBase1.editor.update(
      () => {
        $getRoot()
          .clear()
          .append($createParagraphNode().append($createTextNode('Original note')));
      },
      { discrete: true },
    );
    const seedBytes = Y.encodeStateAsUpdate(base1);
    pBase1.editor.dispose();
    base1.destroy();

    const offDoc = createYDoc(seedBytes);
    const offPage = bound(offDoc);
    const offSession = attach(offPage, store!, 'g0:first');
    await markSynced(offSession, 'g0:first');
    const newThreadId = newCommentId();
    offDoc.transact(() => {
      offPage.editor.update(
        () => {
          const text = ($getRoot().getFirstChild() as ElementNode).getFirstChild()! as ReturnType<
            typeof $createTextNode
          >;
          $addMarkID(newThreadId, text.select(0, 8));
        },
        { discrete: true },
      );
      writeThread(offDoc, {
        id: newThreadId,
        personId: 'person-ana',
        quote: 'Original',
        body: 'Created offline before generation bump',
      });
    }, COMMENTS_ORIGIN);
    await offSession.flush();
    offSession.dispose();
    offPage.editor.dispose();
    offDoc.destroy();

    // Reopen on generation g1 (read-only first: capture must NOT be marked resolved or deleted).
    const serverG1 = createYDoc(seedBytes);
    const roDoc = createYDoc(Y.encodeStateAsUpdate(serverG1));
    const roPage = bound(roDoc);
    const roSession = attach(roPage, store!, 'g1:second');
    await markSynced(roSession, 'g1:second');
    const roResult = await recoverIntoNote({
      doc: roDoc,
      binding: roPage.collab,
      store: store!,
      key: ID,
      epoch: 'g1:second',
      session: roSession,
      mayWrite: false,
    });
    expect(roResult.ok).toBe(true);
    expect(roResult.ok && shownCaptures(roResult.value)).toHaveLength(1);
    expect(readComments(roDoc).size).toBe(0);
    roSession.dispose();
    roPage.editor.dispose();
    roDoc.destroy();

    // Reopen on generation g1 (editable: comment thread is recovered into jot-comments).
    const rwDoc = createYDoc(Y.encodeStateAsUpdate(serverG1));
    const rwPage = bound(rwDoc);
    const rwSession = attach(rwPage, store!, 'g1:second');
    await markSynced(rwSession, 'g1:second');
    const rwResult = await recoverIntoNote({
      doc: rwDoc,
      binding: rwPage.collab,
      store: store!,
      key: ID,
      epoch: 'g1:second',
      session: rwSession,
      mayWrite: true,
    });
    expect(rwResult.ok).toBe(true);
    const recoveredNew = readComments(rwDoc).get(newThreadId);
    expect(recoveredNew).toBeDefined();
    expect(recoveredNew!.quote).toBe('Original');
    expect(recoveredNew!.replies[0]!.body).toBe('Created offline before generation bump');
    rwSession.dispose();
    rwPage.editor.dispose();
    rwDoc.destroy();
    serverG1.destroy();

    // Case 2: Reply-only offline edit (zero lexical-y edits!) -> close tab -> generation changes -> reopen.
    const key2 = `${ID}-reply`;
    const seededWithThread = createYDoc(seedBytes);
    const existingThreadId = newCommentId();
    writeThread(seededWithThread, {
      id: existingThreadId,
      personId: 'person-ana',
      quote: 'Original',
      body: 'Initial synced comment',
    });
    const seedWithThreadBytes = Y.encodeStateAsUpdate(seededWithThread);
    seededWithThread.destroy();

    const replyOffDoc = createYDoc(seedWithThreadBytes);
    const replyOffPage = bound(replyOffDoc);
    const replyOffSession = attachYOfflineSession({
      binding: replyOffPage.collab,
      key: key2,
      epoch: 'g0:first',
      loaded: null,
      offline: { stage: OFFLINE_STAGE, store: store!, persist: 'unsynced' },
      stopSync: () => {},
      onError: () => {},
    });
    await markSynced(replyOffSession, 'g0:first');
    writeReply(replyOffDoc, {
      threadId: existingThreadId,
      personId: 'person-ana',
      body: 'Offline reply only',
    });
    await replyOffSession.flush();
    replyOffSession.dispose();
    replyOffPage.editor.dispose();
    replyOffDoc.destroy();

    // Read-only open on g1: reply-only capture must NOT be deleted and must stay shown in Offline edits.
    const roReplyDoc = createYDoc(seedWithThreadBytes);
    const roReplyPage = bound(roReplyDoc);
    const roReplySession = attachYOfflineSession({
      binding: roReplyPage.collab,
      key: key2,
      epoch: 'g1:second',
      loaded: null,
      offline: { stage: OFFLINE_STAGE, store: store!, persist: 'unsynced' },
      stopSync: () => {},
      onError: () => {},
    });
    await markSynced(roReplySession, 'g1:second');
    const roReplyRes = await recoverIntoNote({
      doc: roReplyDoc,
      binding: roReplyPage.collab,
      store: store!,
      key: key2,
      epoch: 'g1:second',
      session: roReplySession,
      mayWrite: false,
    });
    expect(roReplyRes.ok).toBe(true);
    expect(roReplyRes.ok && shownCaptures(roReplyRes.value)).toHaveLength(1);
    expect(readComments(roReplyDoc).get(existingThreadId)!.replies).toHaveLength(1);
    roReplySession.dispose();
    roReplyPage.editor.dispose();
    roReplyDoc.destroy();

    // Editable open on g1: offline reply is recovered into the existing thread.
    const rwReplyDoc = createYDoc(seedWithThreadBytes);
    const rwReplyPage = bound(rwReplyDoc);
    const rwReplySession = attachYOfflineSession({
      binding: rwReplyPage.collab,
      key: key2,
      epoch: 'g1:second',
      loaded: null,
      offline: { stage: OFFLINE_STAGE, store: store!, persist: 'unsynced' },
      stopSync: () => {},
      onError: () => {},
    });
    await markSynced(rwReplySession, 'g1:second');
    const rwReplyRes = await recoverIntoNote({
      doc: rwReplyDoc,
      binding: rwReplyPage.collab,
      store: store!,
      key: key2,
      epoch: 'g1:second',
      session: rwReplySession,
      mayWrite: true,
    });
    expect(rwReplyRes.ok).toBe(true);
    const repliesAfter = readComments(rwReplyDoc).get(existingThreadId)!.replies;
    expect(repliesAfter.map((r) => r.body)).toEqual([
      'Initial synced comment',
      'Offline reply only',
    ]);
    rwReplySession.dispose();
    rwReplyPage.editor.dispose();
    rwReplyDoc.destroy();

    store!.close();
  });

  it('never repeats offline text leftovers across repeated reopens when comments cannot fit under cap (D34, D45)', async () => {
    const globals = idb();
    const { store } = await offlineStore(globals);
    expect(store).not.toBeNull();
    const keyCap = `${ID}-cap-repeat`;

    const base = createYDoc();
    const pBase = bound(base);
    pBase.editor.update(
      () => {
        $getRoot()
          .clear()
          .append($createParagraphNode().append($createTextNode('Base line')));
      },
      { discrete: true },
    );
    const seedBytes = Y.encodeStateAsUpdate(base);
    pBase.editor.dispose();
    base.destroy();

    // Offline edit adds a new paragraph AND a comment thread with a large body.
    const offDoc = createYDoc(seedBytes);
    const offPage = bound(offDoc);
    const offSession = attachYOfflineSession({
      binding: offPage.collab,
      key: keyCap,
      epoch: 'g0:first',
      loaded: null,
      offline: { stage: OFFLINE_STAGE, store: store!, persist: 'unsynced' },
      stopSync: () => {},
      onError: () => {},
    });
    await markSynced(offSession, 'g0:first');
    offPage.editor.update(
      () => {
        $getRoot().append($createParagraphNode().append($createTextNode('Unique offline para')));
      },
      { discrete: true },
    );
    const threadId = newCommentId();
    writeThread(offDoc, {
      id: threadId,
      personId: 'person-ana',
      quote: 'Unique offline para',
      body: 'Offline comment body '.repeat(60),
    });
    await offSession.flush();
    offSession.dispose();
    offPage.editor.dispose();
    offDoc.destroy();

    // Server moved to generation g1 with a different base text.
    const server = createYDoc();
    const pServer = bound(server);
    pServer.editor.update(
      () => {
        $getRoot()
          .clear()
          .append($createParagraphNode().append($createTextNode('New gen base')));
      },
      { discrete: true },
    );
    pServer.editor.dispose();

    // Cap sits just above the leftovers write but strictly below the comment thread size.
    const tightCap = Y.encodeStateAsUpdate(server).byteLength + 1200;

    // Reopen 3 times while comments still exceed `tightCap`.
    for (let attempt = 1; attempt <= 3; attempt++) {
      const doc = createYDoc(Y.encodeStateAsUpdate(server));
      const page = bound(doc);
      const session = attachYOfflineSession({
        binding: page.collab,
        key: keyCap,
        epoch: 'g1:second',
        loaded: null,
        offline: { stage: OFFLINE_STAGE, store: store!, persist: 'unsynced' },
        stopSync: () => {},
        onError: () => {},
      });
      await markSynced(session, 'g1:second');
      const res = await recoverIntoNote({
        doc,
        binding: page.collab,
        store: store!,
        key: keyCap,
        epoch: 'g1:second',
        session,
        mayWrite: true,
        maxBytes: tightCap,
      });
      expect(res.ok).toBe(true);
      // Capture stays unresolved & exportable while comments do not fit.
      expect(res.ok && shownCaptures(res.value)).toHaveLength(1);
      expect(readComments(doc).size).toBe(0);
      // Sync live doc back to server (simulating the leftovers write syncing between opens).
      Y.applyUpdate(server, Y.encodeStateAsUpdate(doc));
      const occurrences =
        page.editor
          .getEditorState()
          .read(() => $getRoot().getTextContent())
          .split('Unique offline para').length - 1;
      expect(occurrences, `attempt ${attempt} must keep leftovers once`).toBe(1);
      session.dispose();
      page.editor.dispose();
      doc.destroy();
    }

    // 4th open once room opens up: comments recover cleanly, text STILL appears exactly once.
    const finalDoc = createYDoc(Y.encodeStateAsUpdate(server));
    const finalPage = bound(finalDoc);
    const finalSession = attachYOfflineSession({
      binding: finalPage.collab,
      key: keyCap,
      epoch: 'g1:second',
      loaded: null,
      offline: { stage: OFFLINE_STAGE, store: store!, persist: 'unsynced' },
      stopSync: () => {},
      onError: () => {},
    });
    await markSynced(finalSession, 'g1:second');
    const finalRes = await recoverIntoNote({
      doc: finalDoc,
      binding: finalPage.collab,
      store: store!,
      key: keyCap,
      epoch: 'g1:second',
      session: finalSession,
      mayWrite: true,
    });
    expect(finalRes.ok).toBe(true);
    expect(finalRes.ok && shownCaptures(finalRes.value)).toHaveLength(0);
    expect(readComments(finalDoc).get(threadId)?.quote).toBe('Unique offline para');
    const finalCount =
      finalPage.editor
        .getEditorState()
        .read(() => $getRoot().getTextContent())
        .split('Unique offline para').length - 1;
    expect(finalCount).toBe(1);

    finalSession.dispose();
    finalPage.editor.dispose();
    finalDoc.destroy();
    server.destroy();
    store!.close();
  });
});
