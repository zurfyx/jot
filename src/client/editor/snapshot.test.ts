import {
  buildEditorFromExtensions,
  getExtensionDependencyFromEditor,
  signal,
} from '@lexical/extension';
import { $addMarkID, SuggestedInsertionExtension } from '@lexical/mark';
import { RichTextExtension } from '@lexical/rich-text';
import {
  createYCollabConfig,
  createYDoc,
  createYServerLayoutUpgrade,
  YCollabExtension,
} from '@lexical/y';
import { readYState, seedYState } from '@lexical/y/headless';
import * as Y from '@y/y';
import {
  $createParagraphNode,
  $createRangeSelection,
  $createTextNode,
  $getRoot,
  defineExtension,
} from 'lexical';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { NOTE_MAX_BYTES } from '../../shared/limits';
import { jotNodesExtension } from '../../shared/nodes';
import { SCHEMA_VERSION } from '../../shared/schema';
import { computeBlame } from './blame/attribution';
import { localPersonId, resetPageClientClocks, writeEntry } from './blame/registry';
import { createComments } from './comments/controller';
import { writeThread } from './comments/store';
import { jotEditorExtension } from './extensions';
import {
  clearPendingImport,
  clearPendingImports,
  loadPendingImport,
  peekImport,
  STALE_IMPORT_MS,
  stageImport,
  sweepStaleImports,
} from './importHandoff';
import {
  buildSnapshotUrl,
  compressDeflateRaw,
  decodeJotFile,
  decodeSnapshotFragment,
  decompressDeflateRaw,
  encodeJotFile,
  encodeJotState,
  fromBase64Url,
  JOT_HEADER_BYTES,
  JOT_MAGIC,
  JOT_MAX_FILE_BYTES,
  jotFilename,
  readJotFileInput,
  SNAPSHOT_URL_MAX_CHARS,
  SnapshotSizeError,
  toBase64Url,
} from './snapshot';
import { createSuggestions } from './suggestions/controller';
import { newSuggestionId, writeRecords } from './suggestions/records';

function makeRichDoc() {
  const doc = createYDoc(null);
  const editor = buildEditorFromExtensions(
    defineExtension({
      name: 'jot/snapshot-test',
      dependencies: [
        jotEditorExtension,
        createYCollabConfig({
          doc,
          schemaVersion: SCHEMA_VERSION,
          layoutUpgrade: createYServerLayoutUpgrade(),
          synced: true,
          onYStatus: null,
        }),
      ],
    }),
  );
  const collab = getExtensionDependencyFromEditor(editor, YCollabExtension).output;
  collab.binding.initialize();

  const suggestionId = newSuggestionId();
  const commentId = 'cAAAAAAAAAAAAAAAAAAAAAA';

  editor.update(
    () => {
      const root = $getRoot();
      root.clear();
      const title = $createParagraphNode().append($createTextNode('Quarterly roadmap'));
      const body = $createParagraphNode();
      const plain = $createTextNode('Ship portable snapshots ');
      const suggested = $createTextNode('fast');
      body.append(plain, suggested);
      root.append(title, body);

      // Attach a comment anchor to "portable".
      const commentRange = $createRangeSelection();
      commentRange.anchor.set(plain.getKey(), 5, 'text');
      commentRange.focus.set(plain.getKey(), 13, 'text');
      $addMarkID(commentId, commentRange);

      // Attach a pending suggested insertion to "fast".
      const suggestRange = $createRangeSelection();
      suggestRange.anchor.set(suggested.getKey(), 0, 'text');
      suggestRange.focus.set(suggested.getKey(), 4, 'text');
      $addMarkID(SuggestedInsertionExtension, suggestionId, suggestRange);
    },
    { discrete: true },
  );

  // Record blame author, suggestion author, and comment thread under doc.clientID.
  writeEntry(doc, doc.clientID, {
    personId: 'ana-person-1',
    name: 'Ana',
    color: 1,
    kind: 'person',
    seen: Math.floor(Date.now() / 1000),
  });
  writeRecords(doc, [suggestionId], 'ana-person-1');
  writeThread(doc, {
    id: commentId,
    personId: 'ana-person-1',
    quote: 'portable',
    body: 'Looks solid!',
  });

  return { doc, editor, suggestionId, commentId, authorClient: doc.clientID };
}

afterEach(() => {
  clearPendingImports();
  resetPageClientClocks();
  vi.restoreAllMocks();
});

describe('JOT1 portable format & snapshot URLs (D46)', () => {
  it('round-trips rich text, blame, pending suggestions and comment threads', async () => {
    const source = makeRichDoc();
    try {
      const jotBytes = encodeJotFile(source.doc);
      expect(jotBytes.subarray(0, 4)).toEqual(JOT_MAGIC);

      const decoded = decodeJotFile(jotBytes);
      expect(decoded.ok).toBe(true);
      if (!decoded.ok) {
        return;
      }

      // Also round-trip through /s#<base64url-deflated>.
      const built = await buildSnapshotUrl(source.doc, 'https://jot.rovira.sh');
      expect(built.ok).toBe(true);
      if (!built.ok) {
        return;
      }
      expect(built.url.startsWith('https://jot.rovira.sh/s#')).toBe(true);
      const fragment = built.url.slice(built.url.indexOf('#'));
      const fromUrl = await decodeSnapshotFragment(fragment);
      expect(fromUrl.ok).toBe(true);
      if (!fromUrl.ok) {
        return;
      }

      // Load into a fresh doc via Y.applyUpdate and inspect all roots.
      const loaded = createYDoc(null);
      Y.applyUpdate(loaded, fromUrl.state);
      const editor = buildEditorFromExtensions(
        defineExtension({
          name: 'jot/snapshot-verify',
          dependencies: [
            jotEditorExtension,
            createYCollabConfig({
              doc: loaded,
              schemaVersion: SCHEMA_VERSION,
              layoutUpgrade: createYServerLayoutUpgrade(),
              synced: true,
              onYStatus: null,
            }),
          ],
        }),
      );
      const collab = getExtensionDependencyFromEditor(editor, YCollabExtension).output;
      collab.binding.initialize();
      const suggestions = createSuggestions({ noteId: '', editor, doc: loaded, provider: null });
      const comments = createComments({
        editor,
        doc: loaded,
        bytes: signal(fromUrl.bytes),
        cap: signal('ok'),
        shortcuts: false,
      });

      const text = editor.getEditorState().read(() => $getRoot().getTextContent());
      expect(text).toContain('Quarterly roadmap');
      expect(text).toContain('Ship portable snapshots fast');

      const blame = computeBlame(loaded);
      expect(blame.shares.map((s) => s.person.name)).toContain('Ana');

      const pending = suggestions.orderedPending();
      expect(pending).toHaveLength(1);
      expect(pending[0]?.id).toBe(source.suggestionId);
      expect(pending[0]?.author).toBe('Ana');
      expect(pending[0]?.insertedText).toBe('fast');

      const threads = comments.threads.peek();
      expect(threads).toHaveLength(1);
      expect(threads[0]?.id).toBe(source.commentId);
      expect(threads[0]?.quote).toBe('portable');
      expect(threads[0]?.replies[0]?.author).toBe('Ana');
      expect(threads[0]?.replies[0]?.body).toBe('Looks solid!');

      comments.dispose();
      suggestions.dispose();
      editor.dispose();
      loaded.destroy();
    } finally {
      source.editor.dispose();
      source.doc.destroy();
    }
  });

  it('rejects empty, invalid magic, truncated and corrupt payloads cleanly', async () => {
    expect(decodeJotFile(new Uint8Array())).toMatchObject({ ok: false, code: 'empty' });
    expect(decodeJotFile(new Uint8Array([0x4a, 0x4f, 0x54]))).toMatchObject({
      ok: false,
      code: 'invalid-magic',
    });
    expect(decodeJotFile(new TextEncoder().encode('JOT2hello'))).toMatchObject({
      ok: false,
      code: 'invalid-magic',
    });
    expect(decodeJotFile(JOT_MAGIC)).toMatchObject({ ok: false, code: 'empty' });
    expect(decodeJotFile(encodeJotState(new Uint8Array([255, 255, 255])))).toMatchObject({
      ok: false,
      code: 'corrupt',
    });
    // Valid Yjs update with no lexical-y layout record (uninitialized).
    const emptyDoc = new Y.Doc();
    emptyDoc.get('other').setAttr('k', 1);
    const uninit = encodeJotState(Y.encodeStateAsUpdate(emptyDoc));
    emptyDoc.destroy();
    expect(decodeJotFile(uninit)).toMatchObject({ ok: false, code: 'corrupt' });

    // Oversized JOT1 file (> NOTE_MAX_BYTES).
    const tooBig = new Uint8Array(JOT_MAX_FILE_BYTES + 1);
    tooBig.set(JOT_MAGIC, 0);
    expect(decodeJotFile(tooBig)).toMatchObject({ ok: false, code: 'too-large' });

    // Fragment edge cases.
    expect(await decodeSnapshotFragment('')).toMatchObject({ ok: false, code: 'empty' });
    expect(await decodeSnapshotFragment('#')).toMatchObject({ ok: false, code: 'empty' });
    expect(await decodeSnapshotFragment('#not valid base64!')).toMatchObject({
      ok: false,
      code: 'corrupt',
    });
    expect(await decodeSnapshotFragment('#AAAA')).toMatchObject({ ok: false, code: 'corrupt' });
  });

  it('rejects future schema versions and pre-freeze / older layouts cleanly (D43)', () => {
    // Future schema version.
    const futureSchema = seedYState(
      { extensions: [RichTextExtension], schemaVersion: SCHEMA_VERSION + 1, onWarn: null },
      () => {
        $getRoot().append($createParagraphNode().append($createTextNode('Future jot')));
      },
    );
    expect(decodeJotFile(encodeJotState(futureSchema))).toMatchObject({
      ok: false,
      code: 'unsupported-schema',
    });

    // Older / unsupported layout record (e.g. layout 1 below MIN_LAYOUT 4).
    const oldLayoutDoc = new Y.Doc();
    const root = oldLayoutDoc.get('lexical-y');
    root.setAttr('lexical-y:1', true);
    root.insert(0, [new Y.Node('paragraph')]);
    const oldLayout = Y.encodeStateAsUpdate(oldLayoutDoc);
    oldLayoutDoc.destroy();
    expect(decodeJotFile(encodeJotState(oldLayout))).toMatchObject({
      ok: false,
      code: 'unsupported-layout',
    });

    // Future layout record (e.g. layout 99).
    const futureLayoutDoc = new Y.Doc();
    const futureRoot = futureLayoutDoc.get('lexical-y');
    futureRoot.setAttr('lexical-y:99', true);
    const futureLayout = Y.encodeStateAsUpdate(futureLayoutDoc);
    futureLayoutDoc.destroy();
    expect(decodeJotFile(encodeJotState(futureLayout))).toMatchObject({
      ok: false,
      code: 'unsupported-layout',
    });
  });

  it('rejects incomplete Yjs updates with missing dependencies (pendingStructs)', () => {
    const doc = createYDoc(null);
    const editor = buildEditorFromExtensions(
      defineExtension({
        name: 'jot/incomplete-test',
        dependencies: [
          jotEditorExtension,
          createYCollabConfig({
            doc,
            schemaVersion: SCHEMA_VERSION,
            layoutUpgrade: createYServerLayoutUpgrade(),
            synced: true,
            onYStatus: null,
          }),
        ],
      }),
    );
    getExtensionDependencyFromEditor(editor, YCollabExtension).output.binding.initialize();

    editor.update(
      () => {
        const root = $getRoot();
        root.clear();
        root.append(
          $createParagraphNode().append($createTextNode('Paragraph 0')),
          $createParagraphNode().append($createTextNode('Paragraph 1')),
        );
      },
      { discrete: true },
    );
    const base = Y.encodeStateAsUpdate(doc);

    editor.update(
      () => {
        $getRoot().append($createParagraphNode().append($createTextNode('Paragraph 2')));
      },
      { discrete: true },
    );
    const v2 = Y.encodeStateVector(doc);

    editor.update(
      () => {
        $getRoot().append($createParagraphNode().append($createTextNode('Paragraph 3')));
      },
      { discrete: true },
    );
    const delta3 = Y.encodeStateAsUpdate(doc, v2);
    editor.dispose();
    doc.destroy();

    // Merge base + delta3 while omitting Paragraph 2 so delta3 has missing dependencies.
    const incomplete = Y.mergeUpdates([base, delta3]);
    expect(decodeJotFile(encodeJotState(incomplete))).toMatchObject({
      ok: false,
      code: 'corrupt',
    });
  });

  it('aborts streaming decompression immediately on a 100 MB zip bomb (> NOTE_MAX_BYTES + 4)', async () => {
    // 100 MB of zeros compresses to ~97 KB with deflate-raw.
    const bombPlain = new Uint8Array(100_000_000);
    const bombCompressed = await compressDeflateRaw(bombPlain);
    expect(bombCompressed.byteLength).toBeLessThan(120_000);

    const started = Date.now();
    await expect(decompressDeflateRaw(bombCompressed, JOT_MAX_FILE_BYTES)).rejects.toBeInstanceOf(
      SnapshotSizeError,
    );
    expect(Date.now() - started).toBeLessThan(2000);

    const fragment = `#${toBase64Url(bombCompressed)}`;
    expect(await decodeSnapshotFragment(fragment)).toMatchObject({
      ok: false,
      code: 'too-large',
    });
  });

  it('enforces the 16,000-character snapshot URL cap and CompressionStream fallback', async () => {
    const doc = createYDoc(null);
    // High-entropy random-looking text that does not compress below ~16 KB.
    const chunks: string[] = [];
    let seed = 0x12345678;
    const nextChar = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return String.fromCharCode(33 + (seed % 90));
    };
    for (let i = 0; i < 20_000; i++) {
      chunks.push(nextChar());
    }
    const bigText = chunks.join('');
    const seeded = seedYState(
      { extensions: [jotNodesExtension], schemaVersion: SCHEMA_VERSION, onWarn: null },
      () => {
        $getRoot().append($createParagraphNode().append($createTextNode(bigText)));
      },
    );
    Y.applyUpdate(doc, seeded);

    const tooLarge = await buildSnapshotUrl(doc, 'https://jot.rovira.sh');
    expect(tooLarge.ok).toBe(false);
    if (!tooLarge.ok) {
      expect(tooLarge.reason).toBe('too-large');
      expect(tooLarge.urlLength).toBeGreaterThan(SNAPSHOT_URL_MAX_CHARS);
    }

    // Missing CompressionStream falls back cleanly.
    const originalCS = globalThis.CompressionStream;
    vi.stubGlobal('CompressionStream', undefined);
    try {
      const unsupported = await buildSnapshotUrl(doc, 'https://jot.rovira.sh');
      expect(unsupported).toMatchObject({ ok: false, reason: 'unsupported' });
    } finally {
      vi.stubGlobal('CompressionStream', originalCS);
    }
    doc.destroy();
  });

  it('preserves original client IDs and clocks on import so strangers never appear as "You"', () => {
    const myPersonId = localPersonId();
    const strangerDoc = createYDoc(null);
    const strangerClient = strangerDoc.clientID;
    const editor = buildEditorFromExtensions(
      defineExtension({
        name: 'jot/stranger',
        dependencies: [
          jotEditorExtension,
          createYCollabConfig({
            doc: strangerDoc,
            schemaVersion: SCHEMA_VERSION,
            layoutUpgrade: createYServerLayoutUpgrade(),
            synced: true,
            onYStatus: null,
          }),
        ],
      }),
    );
    getExtensionDependencyFromEditor(editor, YCollabExtension).output.binding.initialize();
    const suggestionId = newSuggestionId();
    const commentId = 'cBBBBBBBBBBBBBBBBBBBBBB';
    editor.update(
      () => {
        const root = $getRoot();
        root.clear();
        const p = $createParagraphNode();
        const text = $createTextNode('Forged note');
        p.append(text);
        root.append(p);
        const range = $createRangeSelection();
        range.anchor.set(text.getKey(), 0, 'text');
        range.focus.set(text.getKey(), 6, 'text');
        $addMarkID(commentId, range);
        $addMarkID(SuggestedInsertionExtension, suggestionId, range);
      },
      { discrete: true },
    );
    // Stranger tries to spoof our personId and name themselves "You".
    writeEntry(strangerDoc, strangerClient, {
      personId: myPersonId,
      name: 'You',
      color: 3,
      kind: 'person',
      seen: Math.floor(Date.now() / 1000),
    });
    writeRecords(strangerDoc, [suggestionId], myPersonId);
    writeThread(strangerDoc, {
      id: commentId,
      personId: myPersonId,
      quote: 'Forged',
      body: 'Not really you',
    });

    const jotBytes = encodeJotFile(strangerDoc);
    editor.dispose();
    strangerDoc.destroy();

    const decoded = decodeJotFile(jotBytes);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) {
      return;
    }

    // Import into a live browser doc via Y.applyUpdate: original client IDs stay intact.
    const liveDoc = createYDoc(null);
    expect(liveDoc.clientID).not.toBe(strangerClient);
    Y.applyUpdate(liveDoc, decoded.state);
    expect(liveDoc.store.clients.has(strangerClient)).toBe(true);
    expect(liveDoc.store.clients.has(liveDoc.clientID)).toBe(false);

    const liveEditor = buildEditorFromExtensions(
      defineExtension({
        name: 'jot/live-import',
        dependencies: [
          jotEditorExtension,
          createYCollabConfig({
            doc: liveDoc,
            schemaVersion: SCHEMA_VERSION,
            layoutUpgrade: createYServerLayoutUpgrade(),
            synced: true,
            onYStatus: null,
          }),
        ],
      }),
    );
    getExtensionDependencyFromEditor(liveEditor, YCollabExtension).output.binding.initialize();
    const suggestions = createSuggestions({
      noteId: '',
      editor: liveEditor,
      doc: liveDoc,
      provider: null,
    });
    const comments = createComments({
      editor: liveEditor,
      doc: liveDoc,
      bytes: signal(decoded.bytes),
      cap: signal('ok'),
      shortcuts: false,
    });

    // Neither comment, suggestion, nor blame may attribute stranger's items to "You".
    expect(comments.threads.peek()[0]?.replies[0]?.author).toBe('Someone');
    expect(comments.threads.peek()[0]?.replies[0]?.mine).toBe(false);
    expect(suggestions.orderedPending()[0]?.author).toBe('Someone');

    const blame = computeBlame(liveDoc);
    expect(blame.shares.every((share) => share.person.id !== myPersonId)).toBe(true);

    comments.dispose();
    suggestions.dispose();
    liveEditor.dispose();
    liveDoc.destroy();
  });

  it('stages imports durably in IndexedDB (never sessionStorage) across reloads until cleared', async () => {
    const { IDBFactory } = await import('fake-indexeddb');
    vi.stubGlobal('indexedDB', new IDBFactory());
    const state = seedYState(
      { extensions: [jotNodesExtension], schemaVersion: SCHEMA_VERSION, onWarn: null },
      () => {
        $getRoot().append($createParagraphNode().append($createTextNode('Staged')));
      },
    );
    const setItem = vi.fn();
    vi.stubGlobal('sessionStorage', { setItem });
    const path = await stageImport(state);
    expect(setItem).not.toHaveBeenCalled();
    expect(path).toMatch(/^\/n\/[\w-]{22}$/);
    const id = path.slice('/n/'.length);
    expect(peekImport(id)).toEqual({ state, durable: true });

    // Loading does NOT delete it, and clearing memory simulates a page reload before sync.
    expect(await loadPendingImport(id)).toEqual({ state, durable: true });
    clearPendingImports();
    expect(peekImport(id)).toBeNull();
    expect(await loadPendingImport(id)).toEqual({ state, durable: true });

    // Clearing after room confirmation deletes from both memory and IndexedDB.
    await clearPendingImport(id);
    expect(peekImport(id)).toBeNull();
    expect(await loadPendingImport(id)).toBeNull();
    expect(
      readYState(
        state,
        { extensions: [jotNodesExtension], schemaVersion: SCHEMA_VERSION, onWarn: null },
        () => $getRoot().getTextContent(),
      ),
    ).toBe('Staged');
  });

  it('marks staged imports non-durable when IndexedDB throws and sweeps stale records (> 7 days)', async () => {
    const state = seedYState(
      { extensions: [jotNodesExtension], schemaVersion: SCHEMA_VERSION, onWarn: null },
      () => {
        $getRoot().append($createParagraphNode().append($createTextNode('Tab only')));
      },
    );

    // When indexedDB.open throws, staging falls back to memory with durable: false.
    vi.stubGlobal('indexedDB', {
      open: () => {
        throw new Error('IDB denied');
      },
    });
    const memPath = await stageImport(state);
    const memId = memPath.slice('/n/'.length);
    expect(await loadPendingImport(memId)).toEqual({ state, durable: false });
    await clearPendingImport(memId);

    // With a working IDB, abandoned records older than STALE_IMPORT_MS (7 days) are swept.
    const { IDBFactory } = await import('fake-indexeddb');
    vi.stubGlobal('indexedDB', new IDBFactory());
    const t0 = 1_700_000_000_000;
    const oldPath = await stageImport(state, t0);
    const oldId = oldPath.slice('/n/'.length);
    const freshPath = await stageImport(state, t0 + STALE_IMPORT_MS);
    const freshId = freshPath.slice('/n/'.length);
    clearPendingImports();

    // Sweeping at t0 + STALE_IMPORT_MS + 1000 deletes the 7-day-old record and keeps the fresh one.
    expect(await sweepStaleImports(t0 + STALE_IMPORT_MS + 1000)).toBe(1);
    expect(await loadPendingImport(oldId, t0 + STALE_IMPORT_MS + 1000)).toBeNull();
    expect(await loadPendingImport(freshId, t0 + STALE_IMPORT_MS + 1000)).toEqual({
      state,
      durable: true,
    });

    // Loading a >7-day-old active record keeps it durable in IDB while sweeping unrelated stale ones.
    const activePath = await stageImport(state, t0);
    const activeId = activePath.slice('/n/'.length);
    const abandonedPath = await stageImport(state, t0);
    const abandonedId = abandonedPath.slice('/n/'.length);
    clearPendingImports();

    const later = t0 + STALE_IMPORT_MS + 5_000;
    expect(await loadPendingImport(activeId, later)).toEqual({ state, durable: true });
    // Simulate a second offline reload: activeId is STILL durable in IDB, abandonedId was swept!
    clearPendingImports();
    expect(await loadPendingImport(activeId, later)).toEqual({ state, durable: true });
    expect(await loadPendingImport(abandonedId, later)).toBeNull();
  });

  it('formats .jot filenames and validates File/Blob inputs', async () => {
    expect(jotFilename('Q4 Roadmap: Launch!')).toBe('q4-roadmap-launch.jot');
    expect(jotFilename('   ')).toBe('jot-note.jot');
    expect(jotFilename('!!!')).toBe('jot-note.jot');
    expect(toBase64Url(new Uint8Array([0xfb, 0xff, 0xfe]))).toBe('-__-');
    expect(fromBase64Url('-__-')).toEqual(new Uint8Array([0xfb, 0xff, 0xfe]));
    expect(fromBase64Url('abc=')).toBeNull();
    expect(fromBase64Url('a')).toBeNull();

    expect(await readJotFileInput(new Blob([]))).toMatchObject({ ok: false, code: 'empty' });
    const huge = new Blob([new Uint8Array(NOTE_MAX_BYTES + JOT_HEADER_BYTES + 1)]);
    expect(await readJotFileInput(huge)).toMatchObject({ ok: false, code: 'too-large' });
  });
});
