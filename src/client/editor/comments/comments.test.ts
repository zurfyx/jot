import {
  buildEditorFromExtensions,
  getExtensionDependencyFromEditor,
  type Signal,
  signal,
} from '@lexical/extension';
import {
  $addMarkID,
  $getNodeMarkIDs,
  MarkStateExtension,
  SuggestedDeletionExtension,
  SuggestedInsertionExtension,
} from '@lexical/mark';
import { RichTextExtension } from '@lexical/rich-text';
import { createYDoc, YCollabExtension } from '@lexical/y';
import { readYState } from '@lexical/y/headless';
import * as Y from '@y/y';
import {
  $createParagraphNode,
  $createRangeSelection,
  $createTextNode,
  $getRoot,
  $setSelection,
  configExtension,
  defineExtension,
  type LexicalEditor,
  type TextNode,
} from 'lexical';
import { beforeEach, describe, expect, it } from 'vitest';

import { type CapState, NOTE_MAX_BYTES } from '../../../shared/limits';
import { jotNodesExtension } from '../../../shared/nodes';
import { COMMENTS_ROOT } from '../../../shared/protocol';
import { SCHEMA_VERSION } from '../../../shared/schema';
import { $blocksToMarkdown } from '../ai/markdown';
import {
  docClientClock,
  ownClientClocks,
  recordOwnClientClock,
  resetPageClientClocks,
  writeEntry,
} from '../blame/registry';
import { jotEditorExtension } from '../extensions';
import { $acceptedTextOf, copyableText } from '../suggestions/readers';
import { placeSelectionChip } from './Comments';
import { createComments } from './controller';
import {
  COMMENTS_ORIGIN,
  hasCommentRoom,
  isCommentId,
  MAX_BODY_CHARS,
  MAX_QUOTE_CHARS,
  newCommentId,
  parseReply,
  readComments,
  recoverOfflineComments,
  writeReaction,
  writeReply,
  writeResolved,
  writeThread,
} from './store';

function selectText(editor: LexicalEditor, needle: string) {
  editor.update(
    () => {
      for (const block of $getRoot().getChildren()) {
        if (!('getAllTextNodes' in block) || typeof block.getAllTextNodes !== 'function') {
          continue;
        }
        const nodes = block.getAllTextNodes() as TextNode[];
        const full = nodes.map((n) => n.getTextContent()).join('');
        const start = full.indexOf(needle);
        if (start < 0) {
          continue;
        }
        const end = start + needle.length;
        let pos = 0;
        let anchor: { key: string; offset: number } | null = null;
        let focus: { key: string; offset: number } | null = null;
        for (const node of nodes) {
          const len = node.getTextContentSize();
          if (anchor === null && start >= pos && start <= pos + len) {
            anchor = { key: node.getKey(), offset: start - pos };
          }
          if (focus === null && end >= pos && end <= pos + len) {
            focus = { key: node.getKey(), offset: end - pos };
          }
          pos += len;
        }
        if (anchor !== null && focus !== null) {
          const selection = $createRangeSelection();
          selection.anchor.set(anchor.key, anchor.offset, 'text');
          selection.focus.set(focus.key, focus.offset, 'text');
          $setSelection(selection);
          return;
        }
      }
      throw new Error(`text not found: ${needle}`);
    },
    { discrete: true },
  );
}

function writeParagraphs(editor: LexicalEditor, lines: string[]) {
  editor.update(
    () => {
      const root = $getRoot().clear();
      for (const line of lines) {
        root.append($createParagraphNode().append($createTextNode(line)));
      }
    },
    { discrete: true },
  );
}

function createRoom() {
  const peers: Y.Doc[] = [];
  return {
    join(doc: Y.Doc) {
      for (const other of peers) {
        Y.applyUpdate(doc, Y.encodeStateAsUpdate(other), 'sync');
      }
      peers.push(doc);
      doc.on('update', (update: Uint8Array, origin: unknown) => {
        if (origin === 'sync') {
          return;
        }
        for (const other of peers) {
          if (other !== doc) {
            Y.applyUpdate(other, update, 'sync');
          }
        }
      });
    },
  };
}

function createPeer(
  room: ReturnType<typeof createRoom>,
  personId: string,
  name: string,
  color: number,
  options: {
    bytes?: Signal<number>;
    cap?: Signal<CapState>;
  } = {},
) {
  const doc = createYDoc();
  room.join(doc);
  const editor = buildEditorFromExtensions(
    defineExtension({
      name: `test/comments-${personId}`,
      dependencies: [
        jotEditorExtension,
        configExtension(YCollabExtension, {
          doc,
          onYStatus: null,
          schemaVersion: SCHEMA_VERSION,
          synced: true,
        }),
      ],
    }),
  );
  const comments = createComments({
    editor,
    doc,
    bytes: options.bytes,
    cap: options.cap,
    personId,
    user: () => ({ name, color }),
    shortcuts: false,
  });
  const history = getExtensionDependencyFromEditor(editor, YCollabExtension).output.collab.history!;
  const marks = getExtensionDependencyFromEditor(editor, MarkStateExtension).output;
  return { doc, editor, comments, history, marks };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const apart = () => new Promise((resolve) => setTimeout(resolve, 600));

describe('comment store parsing, bounds and validation (D45)', () => {
  it('mints c-prefixed 22-char base64url ids distinct from suggestions', () => {
    const id = newCommentId();
    expect(id).toMatch(/^c[A-Za-z0-9_-]{22}$/);
    expect(newCommentId()).not.toBe(id);
    expect(isCommentId(id)).toBe(true);
    expect(isCommentId('sAAAAAAAAAAAAAAAAAAAAAA')).toBe(false);
    expect(isCommentId('c bad id')).toBe(false);
    expect(isCommentId('c/slash')).toBe(false);
    expect(isCommentId('')).toBe(false);
  });

  it('validates every field defensively, rejects malformed records, and reads future timestamps as unknown', () => {
    const doc = createYDoc();
    const now = 1_700_000_000_000;
    const nowSec = Math.floor(now / 1000);
    const id = newCommentId();

    expect(
      writeThread(doc, {
        id,
        personId: 'ana',
        quote: '  Hello   world  ',
        body: 'First comment',
        replyId: 'r1',
        now,
      }),
    ).toBe(true);
    // Writing the same thread id again is a no-op.
    expect(writeThread(doc, { id, personId: 'bea', quote: 'Other', body: 'Overwrite', now })).toBe(
      false,
    );

    // Inject malformed entries and future timestamps directly into the Yjs root.
    const root = doc.get(COMMENTS_ROOT);
    root.setAttr('not-c-prefix', new Y.Node());
    root.setAttr('cBadPrimitive', 'garbage');
    const missingAuthor = new Y.Node();
    root.setAttr('cMissingAuthor', missingAuthor);
    missingAuthor.setAttr('t', nowSec);

    const futureThread = new Y.Node();
    root.setAttr('cFutureThread1234567890', futureThread);
    futureThread.setAttr('p', 'eve');
    futureThread.setAttr('t', nowSec + 3600);
    futureThread.setAttr('q', 'x'.repeat(MAX_QUOTE_CHARS + 50));
    futureThread.setAttr('r', nowSec + 7200);
    futureThread.setAttr('rb', 'eve');
    const futureReplies = new Y.Node();
    futureThread.setAttr('replies', futureReplies);
    futureReplies.push([
      null,
      'junk',
      { id: 'rBad', p: '', t: nowSec, b: 'nope' },
      { id: 'rEmpty', p: 'eve', t: nowSec, b: '   ' },
      { id: 'rOk', p: 'eve', t: nowSec + 9999, b: 'y'.repeat(MAX_BODY_CHARS + 100) },
      { id: 'rOk', p: 'eve', t: nowSec, b: 'duplicate id ignored' },
    ]);
    const futureRx = new Y.Node();
    futureThread.setAttr('reactions', futureRx);
    futureRx.setAttr('eve', 1);
    futureRx.setAttr('badValue', 2);
    futureRx.setAttr('', 1);

    const parsed = readComments(doc, now);
    expect([...parsed.keys()].sort()).toEqual([id, 'cFutureThread1234567890'].sort());

    const clean = parsed.get(id)!;
    expect(clean).toMatchObject({
      id,
      personId: 'ana',
      at: nowSec,
      quote: 'Hello world',
      resolved: false,
      resolvedAt: 0,
      resolvedBy: null,
      client: doc.clientID,
    });
    expect(clean.replies).toEqual([
      {
        id: 'r1',
        personId: 'ana',
        at: nowSec,
        body: 'First comment',
        client: doc.clientID,
        clock: expect.any(Number),
      },
    ]);

    const future = parsed.get('cFutureThread1234567890')!;
    expect(future.at).toBe(0);
    expect(future.quote).toHaveLength(MAX_QUOTE_CHARS);
    expect(future.resolved).toBe(true);
    expect(future.resolvedAt).toBe(0);
    expect(future.resolvedBy).toBe('eve');
    expect(future.replies).toHaveLength(1);
    expect(future.replies[0]).toMatchObject({
      id: 'rOk',
      personId: 'eve',
      at: 0,
      body: 'y'.repeat(MAX_BODY_CHARS),
    });
    expect(future.reactions).toEqual([
      { personId: 'eve', client: doc.clientID, clock: expect.any(Number) },
    ]);

    expect(parseReply(null)).toBeNull();
    expect(parseReply({ id: 'r1', p: 'a', t: -5, b: 'ok' }, 9, now)).toMatchObject({
      at: 0,
      client: 9,
    });
  });

  it('uses COMMENTS_ORIGIN for all writes and keeps +1 strictly idempotent', () => {
    const doc = createYDoc();
    const origins: unknown[] = [];
    doc.on('afterTransaction', (tr: Y.Transaction) => origins.push(tr.origin));

    const id = newCommentId();
    writeThread(doc, { id, personId: 'ana', quote: 'Ship', body: 'Looks good' });
    writeReply(doc, { threadId: id, personId: 'ana', body: 'Added details' });
    writeReaction(doc, { threadId: id, personId: 'ana', active: true });
    // Calling active: true a second time is strictly idempotent (no duplicate entry or write).
    const countAfterFirst = origins.length;
    writeReaction(doc, { threadId: id, personId: 'ana', active: true });
    expect(origins.length).toBe(countAfterFirst);
    expect(readComments(doc).get(id)?.reactions).toHaveLength(1);

    // Tapping again removes it.
    writeReaction(doc, { threadId: id, personId: 'ana', active: false });
    expect(readComments(doc).get(id)?.reactions).toEqual([]);

    // Resolve and reopen.
    writeResolved(doc, { threadId: id, resolved: true, personId: 'ana' });
    expect(readComments(doc).get(id)?.resolved).toBe(true);
    writeResolved(doc, { threadId: id, resolved: false, personId: 'ana' });
    expect(readComments(doc).get(id)?.resolved).toBe(false);
    expect(readComments(doc).get(id)?.resolvedBy).toBeNull();

    expect(origins.every((origin) => origin === COMMENTS_ORIGIN)).toBe(true);
  });

  it('checks D05 cap room before writing', () => {
    expect(hasCommentRoom(10_000, 'short comment')).toBe(true);
    expect(hasCommentRoom(NOTE_MAX_BYTES - 100, 'short comment')).toBe(false);
    expect(hasCommentRoom(NOTE_MAX_BYTES, '')).toBe(false);
  });
});

describe('comments controller, unforgeable You, undo isolation, orphans and sync (D45)', () => {
  beforeEach(() => {
    try {
      localStorage.clear();
    } catch {
      // Node env without localStorage
    }
    resetPageClientClocks();
  });

  it('syncs overlapping anchors, replies, +1, resolve/reopen across peers with unforgeable You', async () => {
    const room = createRoom();
    const ana = createPeer(room, 'ana-id', 'Ana', 1);
    const bea = createPeer(room, 'bea-id', 'Bea', 3);

    writeParagraphs(ana.editor, ['Plan', 'Ship in Q3 2027 soon.']);
    await settle();

    // Ana comments on "Ship in Q3".
    selectText(ana.editor, 'Ship in Q3');
    expect(ana.comments.startDraft()).toBe(true);
    const c1 = ana.comments.create('Confirm date?');
    expect(c1).toMatch(/^c[A-Za-z0-9_-]{22}$/);

    // Bea comments on overlapping span "Q3 2027".
    await settle();
    selectText(bea.editor, 'Q3 2027');
    expect(bea.comments.startDraft()).toBe(true);
    const c2 = bea.comments.create('Should be Q4.');
    expect(c2).toMatch(/^c[A-Za-z0-9_-]{22}$/);
    await settle();

    // The overlapping "Q3" text node carries BOTH comment ids without reparenting.
    const q3Ids = ana.editor.getEditorState().read(() => {
      const q3 = $getRoot()
        .getAllTextNodes()
        .find((node) => node.getTextContent() === 'Q3');
      return q3 === undefined ? [] : $getNodeMarkIDs(q3);
    });
    expect(q3Ids).toEqual([c1!, c2!].sort());

    // Bea sees Ana's thread authored by "Ana", and her own authored by "You".
    expect(bea.comments.openCount.peek()).toBe(2);
    const beaT1 = bea.comments.threads.peek().find((t) => t.id === c1)!;
    const beaT2 = bea.comments.threads.peek().find((t) => t.id === c2)!;
    expect(beaT1.author).toBe('Ana');
    expect(beaT2.author).toBe('You');

    // Forgery test: a third peer claims Ana's personId on a thread, reply and +1.
    const eve = createYDoc();
    room.join(eve);
    const forgedId = newCommentId();
    writeThread(eve, { id: forgedId, personId: 'ana-id', quote: 'Plan', body: 'Forged thread' });
    writeReply(eve, { threadId: c1!, personId: 'ana-id', body: 'Forged reply' });
    writeReaction(eve, { threadId: c1!, personId: 'ana-id', active: true });
    await settle();

    const anaForged = ana.comments.threads.peek().find((t) => t.id === forgedId)!;
    expect(anaForged.author).toBe('Someone');
    expect(anaForged.replies[0]!.mine).toBe(false);

    const anaT1 = ana.comments.threads.peek().find((t) => t.id === c1)!;
    expect(anaT1.replies[1]!.author).toBe('Someone');
    expect(anaT1.replies[1]!.mine).toBe(false);
    // Forged +1 claiming ana-id is NOT Ana's own +1.
    expect(anaT1.plusOneMine).toBe(false);

    // Ana clicks +1 herself (overwrites under her clientID -> now hers), then toggles off.
    expect(ana.comments.togglePlusOne(c1!)).toBe(true);
    expect(ana.comments.threads.peek().find((t) => t.id === c1)!.plusOneMine).toBe(true);
    // Calling setPlusOne(true) again stays idempotent at count 1.
    expect(ana.comments.setPlusOne(c1!, true)).toBe(true);
    expect(ana.comments.threads.peek().find((t) => t.id === c1)!.plusOneCount).toBe(1);
    expect(ana.comments.togglePlusOne(c1!)).toBe(true);
    expect(ana.comments.threads.peek().find((t) => t.id === c1)!.plusOneCount).toBe(0);

    // Bea resolves c1 -> isMarkIDShown hides c1 on both sides while keeping markIds on leaves.
    expect(bea.comments.setResolved(c1!, true)).toBe(true);
    await settle();
    expect(ana.marks.isMarkIDShown.peek()(c1!)).toBe(false);
    expect(ana.marks.isMarkIDShown.peek()(c2!)).toBe(true);
    expect(ana.comments.openCount.peek()).toBe(2); // c2 + forgedId remain open
    expect(ana.marks.markIDNodeKeys.peek().has(c1!)).toBe(true);

    // Reopening restores the highlight cleanly.
    expect(ana.comments.setResolved(c1!, false)).toBe(true);
    await settle();
    expect(bea.marks.isMarkIDShown.peek()(c1!)).toBe(true);
    expect(bea.comments.openCount.peek()).toBe(3);

    ana.comments.dispose();
    bea.comments.dispose();
    ana.editor.dispose();
    bea.editor.dispose();
  });

  it('isolates comment anchors and thread mutations from text UndoManager', async () => {
    const room = createRoom();
    const ana = createPeer(room, 'ana-id', 'Ana', 1);

    writeParagraphs(ana.editor, ['First line']);
    await apart();
    ana.editor.update(
      () => {
        $getRoot().append($createParagraphNode().append($createTextNode('Second line')));
      },
      { discrete: true },
    );
    await apart();

    // Creating a comment, replying, reacting, and resolving do NOT add to text undo stack.
    selectText(ana.editor, 'First line');
    expect(ana.comments.startDraft()).toBe(true);
    const id = ana.comments.create('Keep this title')!;
    expect(ana.comments.reply(id, 'Follow-up')).toBe(true);
    expect(ana.comments.togglePlusOne(id)).toBe(true);
    expect(ana.comments.setResolved(id, true)).toBe(true);
    expect(ana.comments.setResolved(id, false)).toBe(true);

    // Undoing once undoes "Second line", NOT the comment anchor or thread!
    ana.history.undo();
    await settle();
    expect(ana.editor.getEditorState().read(() => $getRoot().getTextContent())).toBe('First line');
    expect(ana.marks.markIDNodeKeys.peek().has(id)).toBe(true);
    expect(ana.comments.threads.peek().find((t) => t.id === id)?.replies).toHaveLength(2);
    expect(ana.comments.threads.peek().find((t) => t.id === id)?.plusOneCount).toBe(1);

    ana.comments.dispose();
    ana.editor.dispose();
  });

  it('keeps orphaned threads visible, replyable and resolvable, and leaves exports and v2 readers clean', async () => {
    const room = createRoom();
    const ana = createPeer(room, 'ana-id', 'Ana', 1);
    writeParagraphs(ana.editor, ['Keep this', 'Delete this soon']);
    await apart();

    selectText(ana.editor, 'Delete this');
    expect(ana.comments.startDraft()).toBe(true);
    const id = ana.comments.create('Check wording')!;
    await settle();

    // Markdown export, accepted view, copyableText and readYState stay completely clean.
    const state = Y.encodeStateAsUpdate(ana.doc);
    expect(
      readYState(
        state,
        { extensions: [jotNodesExtension], schemaVersion: SCHEMA_VERSION, onWarn: null },
        () => $getRoot().getTextContent(),
      ),
    ).toBe('Keep this\n\nDelete this soon');
    expect(ana.editor.getEditorState().read(() => $acceptedTextOf($getRoot().getLastChild()))).toBe(
      'Delete this soon',
    );
    expect(
      ana.editor.getEditorState().read(() => $blocksToMarkdown($getRoot().getChildren() as never)),
    ).toBe('Keep this\n\nDelete this soon');
    expect(copyableText(ana.editor)).toBe('');

    // Schema v2 backward compatibility: an editor WITHOUT MarkStateExtension reads and edits
    // the note cleanly without warnings and preserves `markIds` via layout 4's unknown sets.
    const v2Doc = createYDoc(state);
    const warnings: unknown[] = [];
    const v2Editor = buildEditorFromExtensions(
      defineExtension({
        name: 'test/v2-no-mark-state',
        onWarn: (warning) => warnings.push(warning),
        dependencies: [
          RichTextExtension,
          configExtension(YCollabExtension, {
            doc: v2Doc,
            schemaVersion: SCHEMA_VERSION,
            synced: true,
            onYStatus: null,
          }),
        ],
      }),
    );
    expect(v2Editor.getEditorState().read(() => $getRoot().getTextContent())).toBe(
      'Keep this\n\nDelete this soon',
    );
    v2Editor.update(
      () => {
        $getRoot().append($createParagraphNode().append($createTextNode('From v2 tab')));
      },
      { discrete: true },
    );
    expect(warnings).toEqual([]);
    const preserved = readYState(
      Y.encodeStateAsUpdate(v2Doc),
      { extensions: [jotNodesExtension], schemaVersion: SCHEMA_VERSION, onWarn: null },
      () =>
        $getRoot()
          .getAllTextNodes()
          .some((node) => $getNodeMarkIDs(node).includes(id)),
    );
    expect(preserved).toBe(true);
    v2Editor.dispose();
    v2Doc.destroy();

    // Deleting the commented paragraph orphans the thread without losing its quote or actions.
    await apart();
    ana.editor.update(
      () => {
        $getRoot().getLastChild()?.remove();
      },
      { discrete: true },
    );
    await settle();
    const orphaned = ana.comments.threads.peek().find((t) => t.id === id)!;
    expect(orphaned.orphaned).toBe(true);
    expect(orphaned.quote).toBe('Delete this');
    expect(ana.comments.jumpToAnchor(id)).toBe(false);
    expect(ana.comments.reply(id, 'Still works')).toBe(true);
    expect(ana.comments.setResolved(id, true)).toBe(true);

    // Undoing restores the paragraph and un-orphans the anchor cleanly.
    ana.history.undo();
    await settle();
    expect(ana.comments.threads.peek().find((t) => t.id === id)!.orphaned).toBe(false);

    ana.comments.dispose();
    ana.editor.dispose();
  });

  it('orders threads in document order and refuses writes when read-only or full', async () => {
    const room = createRoom();
    const bytes = signal(1000);
    const cap = signal<CapState>('ok');
    const ana = createPeer(room, 'ana-id', 'Ana', 1, { bytes, cap });
    writeEntry(ana.doc, ana.doc.clientID, {
      personId: 'ana-id',
      name: 'Ana',
      color: 1,
      kind: 'person',
      seen: 1,
    });

    writeParagraphs(ana.editor, ['Alpha line', 'Beta line']);
    await settle();

    // Comment on paragraph 2 first, then paragraph 1 -> document order puts Alpha before Beta.
    selectText(ana.editor, 'Beta');
    ana.comments.startDraft();
    const second = ana.comments.create('On beta')!;
    selectText(ana.editor, 'Alpha');
    ana.comments.startDraft();
    const first = ana.comments.create('On alpha')!;
    expect(ana.comments.threads.peek().map((t) => t.id)).toEqual([first, second]);

    // Near cap: refuses new writes cleanly.
    bytes.value = NOTE_MAX_BYTES - 10;
    expect(ana.comments.reply(first, 'Too big')).toBe(false);
    expect(ana.comments.notice.peek()?.text).toBe('This note is full.');

    bytes.value = 1000;
    cap.value = 'full';
    expect(ana.comments.togglePlusOne(first)).toBe(false);
    expect(ana.comments.setResolved(first, true)).toBe(false);

    // Read-only editor: refuses writes cleanly.
    cap.value = 'ok';
    ana.editor.setEditable(false);
    expect(ana.comments.startDraft()).toBe(false);
    expect(ana.comments.reply(first, 'Read only')).toBe(false);
    expect(ana.comments.notice.peek()?.text).toBe('This note is read only.');

    ana.comments.dispose();
    ana.editor.dispose();
  });

  it('reserves "You" against remote peers named "You" and rejects higher-clock items reusing a retired client id', async () => {
    // Tab 1 (Ana) creates a real comment under retiredClientId, then closes.
    const room1 = createRoom();
    const ana1 = createPeer(room1, 'person-ana', 'Ana', 1);
    const retiredClientId = ana1.doc.clientID;
    writeParagraphs(ana1.editor, ['Ship in Q3']);
    await settle();
    selectText(ana1.editor, 'Ship');
    ana1.comments.startDraft();
    const realId = ana1.comments.create('Real comment from Tab 1')!;
    const retiredBound = docClientClock(ana1.doc);
    expect(retiredBound).toBeGreaterThan(0);
    recordOwnClientClock(retiredClientId, retiredBound);
    const snapshotAfterTab1 = Y.encodeStateAsUpdate(ana1.doc);
    ana1.comments.dispose();
    ana1.editor.dispose();

    // Tab 2 (Ana after reload, new clientID) opens the note.
    const room2 = createRoom();
    const ana2 = createPeer(room2, 'person-ana', 'Ana', 1);
    Y.applyUpdate(ana2.doc, snapshotAfterTab1);
    await settle();
    expect(ana2.comments.threads.peek().find((t) => t.id === realId)?.author).toBe('You');

    // Remote peer literally named "You" writes a thread, reply, +1 and resolve -> must render as "Someone".
    const spooferDoc = createYDoc(snapshotAfterTab1);
    writeEntry(spooferDoc, spooferDoc.clientID, {
      personId: 'person-spoofer',
      name: 'You',
      color: 4,
      kind: 'person',
      seen: Math.floor(Date.now() / 1000),
    });
    const spoofedThreadId = newCommentId();
    writeThread(spooferDoc, {
      id: spoofedThreadId,
      personId: 'person-spoofer',
      quote: 'Ship',
      body: 'Pretending to be You',
    });
    writeReaction(spooferDoc, {
      threadId: spoofedThreadId,
      personId: 'person-spoofer',
      active: true,
    });
    writeResolved(spooferDoc, {
      threadId: spoofedThreadId,
      resolved: true,
      personId: 'person-spoofer',
    });
    Y.applyUpdate(ana2.doc, Y.encodeStateAsUpdate(spooferDoc));

    // Attacker reuses Ana's retired clientID at higher clocks (>= retiredBound) claiming Ana's personId.
    const attackerDoc = createYDoc(snapshotAfterTab1);
    attackerDoc.clientID = retiredClientId;
    const forgedId = newCommentId();
    writeThread(attackerDoc, {
      id: forgedId,
      personId: 'person-ana',
      quote: 'Ship',
      body: 'Forged thread under retired clientID',
    });
    writeReply(attackerDoc, {
      threadId: realId,
      personId: 'person-ana',
      body: 'Forged reply under retired clientID',
    });
    writeReaction(attackerDoc, {
      threadId: realId,
      personId: 'person-ana',
      active: true,
    });
    writeResolved(attackerDoc, {
      threadId: forgedId,
      resolved: true,
      personId: 'person-ana',
    });
    Y.applyUpdate(ana2.doc, Y.encodeStateAsUpdate(attackerDoc));
    await settle();

    // 1. Peer literally named "You" never renders as "You".
    const spoofed = ana2.comments.threads.peek().find((t) => t.id === spoofedThreadId)!;
    expect(spoofed.author).toBe('Someone');
    expect(spoofed.replies[0]!.author).toBe('Someone');
    expect(spoofed.replies[0]!.mine).toBe(false);
    expect(spoofed.resolvedBy).toBe('Someone');
    expect(spoofed.plusOneMine).toBe(false);
    expect(spoofed.plusOneNames).toEqual(['Someone']);

    // 2. Real Tab 1 thread stays "You", while higher-clock forged reply/+1/thread/resolve under retired clientID fail "You".
    const real = ana2.comments.threads.peek().find((t) => t.id === realId)!;
    expect(real.author).toBe('You');
    expect(real.replies[0]!.author).toBe('You');
    expect(real.replies[0]!.mine).toBe(true);
    expect(real.replies[1]!.body).toBe('Forged reply under retired clientID');
    expect(real.replies[1]!.author).toBe('Someone');
    expect(real.replies[1]!.mine).toBe(false);
    expect(real.plusOneMine).toBe(false);

    const forged = ana2.comments.threads.peek().find((t) => t.id === forgedId)!;
    expect(forged.author).toBe('Someone');
    expect(forged.replies[0]!.author).toBe('Someone');
    expect(forged.replies[0]!.mine).toBe(false);
    expect(forged.resolvedBy).toBe('Someone');

    ana2.comments.dispose();
    ana2.editor.dispose();
  });

  it('captures the accepted-view quote (omitting pending deletions) when commenting over a Suggesting replacement', async () => {
    const room = createRoom();
    const ana = createPeer(room, 'person-ana', 'Ana', 1);
    ana.editor.update(
      () => {
        const prefix = $createTextNode('Ship in ');
        const del = $createTextNode('Q3');
        const ins = $createTextNode('Q4');
        const suffix = $createTextNode(' soon');
        $getRoot()
          .clear()
          .append($createParagraphNode().append(prefix, del, ins, suffix));
        $addMarkID(SuggestedDeletionExtension, 'sDel123', del.select(0, 2));
        $addMarkID(SuggestedInsertionExtension, 'sIns123', ins.select(0, 2));
      },
      { discrete: true },
    );
    await settle();

    // Select across the entire replacement ("Ship in Q3Q4 soon").
    ana.editor.update(
      () => {
        const p = $getRoot().getFirstChild()!;
        const range = $createRangeSelection();
        range.anchor.set(p.getKey(), 0, 'element');
        range.focus.set(p.getKey(), 4, 'element');
        $setSelection(range);
      },
      { discrete: true },
    );
    expect(ana.comments.startDraft()).toBe(true);
    expect(ana.comments.draft.peek()?.quote).toBe('Ship in Q4 soon');

    ana.comments.dispose();
    ana.editor.dispose();
  });

  it('stages exact encoded size on a scratch doc when recovering 20+ short replies straddling the cap', () => {
    const baseDoc = createYDoc();
    const tid = newCommentId();
    writeThread(baseDoc, {
      id: tid,
      personId: 'person-ana',
      quote: 'hello',
      body: 'first',
    });
    const baseBytes = Y.encodeStateAsUpdate(baseDoc);

    // Offline capture adds 25 short replies whose per-reply Yjs metadata dwarfs their text bytes.
    const capDoc = createYDoc(baseBytes);
    for (let i = 0; i < 25; i++) {
      writeReply(capDoc, {
        threadId: tid,
        personId: 'person-ana',
        body: `ok ${i}`,
      });
    }
    const capture = { state: Y.encodeStateAsUpdate(capDoc), base: baseBytes };

    // Measure exact size when allowed to succeed (same clientID + ownClocks so varuint byte length is deterministic).
    const ownClocks = new Map([[capDoc.clientID, docClientClock(capDoc)]]);
    const probeDoc = createYDoc(baseBytes);
    const fixedClient = probeDoc.clientID;
    const probeRes = recoverOfflineComments(capture, probeDoc, {
      localPerson: 'person-ana',
      ownClocks,
      maxBytes: 1_000_000,
    });
    expect(probeRes.hadUnrecovered).toBe(false);
    expect(probeRes.recovered).toBe(25);
    const exactSize = Y.encodeStateAsUpdate(probeDoc).byteLength;
    expect(readComments(probeDoc).get(tid)!.replies).toHaveLength(26);

    // One byte below `exactSize`: must write NOTHING to targetDoc and report `hadUnrecovered: true`.
    const tightDoc = createYDoc(baseBytes);
    tightDoc.clientID = fixedClient;
    const beforeSize = Y.encodeStateAsUpdate(tightDoc).byteLength;
    const tightRes = recoverOfflineComments(capture, tightDoc, {
      localPerson: 'person-ana',
      ownClocks,
      maxBytes: exactSize - 1,
    });
    expect(tightRes).toEqual({ recovered: 0, hadUnrecovered: true, wroteLocal: false });
    expect(readComments(tightDoc).get(tid)!.replies).toHaveLength(1);
    expect(Y.encodeStateAsUpdate(tightDoc).byteLength).toBe(beforeSize);

    // At `exactSize`: recovers all 25 replies without exceeding `exactSize`.
    const fitRes = recoverOfflineComments(capture, tightDoc, {
      localPerson: 'person-ana',
      ownClocks,
      maxBytes: exactSize,
    });
    expect(fitRes.hadUnrecovered).toBe(false);
    expect(fitRes.recovered).toBe(25);
    expect(Y.encodeStateAsUpdate(tightDoc).byteLength).toBeLessThanOrEqual(exactSize);
    expect(readComments(tightDoc).get(tid)!.replies).toHaveLength(26);

    baseDoc.destroy();
    capDoc.destroy();
    probeDoc.destroy();
    tightDoc.destroy();
  });

  it('never launders foreign items carrying local personId into "You" during offline comment recovery', async () => {
    const localPerson = 'person-ana';
    // Capture doc contains Ana's legitimate offline thread/reply/+1 AND a foreign peer's forged thread/reply/+1 carrying Ana's personId.
    const capDoc = createYDoc();
    const anaOldClient = capDoc.clientID;
    const ownThreadId = newCommentId();
    writeThread(capDoc, {
      id: ownThreadId,
      personId: localPerson,
      quote: 'Ana quote',
      body: 'Legitimate local comment',
    });
    writeReaction(capDoc, { threadId: ownThreadId, personId: localPerson, active: true });
    recordOwnClientClock(anaOldClient, docClientClock(capDoc));

    // Foreign peer writes a forged thread, a forged reply on Ana's thread, and a forged +1 under an unrecorded clientID.
    const foreignDoc = createYDoc(Y.encodeStateAsUpdate(capDoc));
    const forgedThreadId = newCommentId();
    writeThread(foreignDoc, {
      id: forgedThreadId,
      personId: localPerson,
      quote: 'Forged quote',
      body: 'Foreign thread claiming Ana personId',
    });
    writeReaction(foreignDoc, { threadId: forgedThreadId, personId: localPerson, active: true });
    writeReply(foreignDoc, {
      threadId: ownThreadId,
      personId: localPerson,
      body: 'Foreign reply claiming Ana personId',
    });
    Y.applyUpdate(capDoc, Y.encodeStateAsUpdate(foreignDoc));

    const capture = { state: Y.encodeStateAsUpdate(capDoc), base: null };

    // Recover into a fresh generation doc owned by Ana.
    const room = createRoom();
    const ana = createPeer(room, localPerson, 'Ana', 1);
    const outcome = recoverOfflineComments(capture, ana.doc, {
      localPerson,
      ownClocks: ownClientClocks(),
    });
    expect(outcome.hadUnrecovered).toBe(false);
    expect(outcome.wroteLocal).toBe(true);
    recordOwnClientClock(ana.doc.clientID, docClientClock(ana.doc));
    await settle();

    // Legitimate local thread & +1 stay "You" / pressed, while the foreign reply on it stays "Someone".
    const own = ana.comments.threads.peek().find((t) => t.id === ownThreadId)!;
    expect(own.author).toBe('You');
    expect(own.replies[0]!.author).toBe('You');
    expect(own.replies[0]!.mine).toBe(true);
    expect(own.plusOneMine).toBe(true);
    const foreignReply = own.replies.find((r) => r.body === 'Foreign reply claiming Ana personId')!;
    expect(foreignReply.author).toBe('Someone');
    expect(foreignReply.mine).toBe(false);

    // Foreign thread & +1 claiming local personId stay "Someone" and +1 UNPRESSED.
    const forged = ana.comments.threads.peek().find((t) => t.id === forgedThreadId)!;
    expect(forged.author).toBe('Someone');
    expect(forged.replies[0]!.author).toBe('Someone');
    expect(forged.replies[0]!.mine).toBe(false);
    expect(forged.plusOneMine).toBe(false);

    ana.comments.dispose();
    ana.editor.dispose();
    capDoc.destroy();
    foreignDoc.destroy();
  });

  it('merges in-memory clock bounds when localStorage.getItem succeeds but setItem throws QuotaExceededError', async () => {
    const originalStorage = globalThis.localStorage;
    const backing = new Map<string, string>([['jot:client-clocks', '{}']]);
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => backing.get(key) ?? null,
        setItem: () => {
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        },
        removeItem: (key: string) => backing.delete(key),
        clear: () => backing.clear(),
      },
    });
    try {
      const room = createRoom();
      const ana = createPeer(room, 'person-ana', 'Ana', 1);
      writeParagraphs(ana.editor, ['Quota fallback test']);
      await settle();

      selectText(ana.editor, 'Quota');
      expect(ana.comments.startDraft()).toBe(true);
      const id = ana.comments.create('Written under storage quota error')!;
      await settle();

      const thread = ana.comments.threads.peek().find((t) => t.id === id)!;
      expect(thread.author).toBe('You');
      expect(thread.replies[0]!.author).toBe('You');
      expect(thread.replies[0]!.mine).toBe(true);

      // +1 toggles ON as mine, and a second click toggles OFF cleanly.
      expect(ana.comments.togglePlusOne(id)).toBe(true);
      await settle();
      expect(ana.comments.threads.peek().find((t) => t.id === id)?.plusOneMine).toBe(true);
      expect(ana.comments.threads.peek().find((t) => t.id === id)?.plusOneCount).toBe(1);

      expect(ana.comments.togglePlusOne(id)).toBe(true);
      await settle();
      expect(ana.comments.threads.peek().find((t) => t.id === id)?.plusOneMine).toBe(false);
      expect(ana.comments.threads.peek().find((t) => t.id === id)?.plusOneCount).toBe(0);

      ana.comments.dispose();
      ana.editor.dispose();
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: originalStorage,
      });
      resetPageClientClocks();
    }
  });

  it('places the floating Comment chip below the selection and flips above near the dock', () => {
    const base = placeSelectionChip({
      selection: { top: 200, bottom: 224, left: 400, right: 500, width: 100 },
      chipWidth: 140,
      chipHeight: 38,
      viewportWidth: 1080,
      viewportHeight: 900,
      dockTop: 830,
    });
    // Placed cleanly below the selection by default.
    expect(base.top).toBe(224 + 8);

    // Near the dock, flips above the selection so the dock is never covered.
    const nearDock = placeSelectionChip({
      selection: { top: 790, bottom: 814, left: 400, right: 500, width: 100 },
      chipWidth: 140,
      chipHeight: 38,
      viewportWidth: 1080,
      viewportHeight: 900,
      dockTop: 830,
    });
    expect(nearDock.top).toBe(790 - 38 - 8);

    // Clamps horizontally inside the available width (accounting for the desktop side panel).
    const clamped = placeSelectionChip({
      selection: { top: 200, bottom: 224, left: 1020, right: 1070, width: 50 },
      chipWidth: 140,
      chipHeight: 38,
      viewportWidth: 1080,
      viewportHeight: 900,
      dockTop: 830,
    });
    expect(clamped.left).toBe(1080 - 140 - 8);
  });
});
