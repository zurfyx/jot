import { buildEditorFromExtensions, getExtensionDependencyFromEditor } from '@lexical/extension';
import {
  $addMarkID,
  SuggestedDeletionExtension,
  SuggestedInsertionExtension,
  SuggestionExtension,
} from '@lexical/mark';
import { createYDoc, YCollabExtension } from '@lexical/y';
import { readYState, seedYState } from '@lexical/y/headless';
import { attachYOfflineSession, openYOfflineStore } from '@lexical/y/offline';
import type { WebsocketProvider } from '@y/websocket';
import * as Y from '@y/y';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import {
  $createParagraphNode,
  $createRangeSelection,
  $createTextNode,
  $getRoot,
  configExtension,
  defineExtension,
  type LexicalEditor,
  type TextNode,
} from 'lexical';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { describe, expect, it } from 'vitest';

import {
  type DecidedAnswer,
  decisionSeqOf,
  type DecisionResult,
  encodeDecided,
  type LoggedDecision,
  readDecide,
  type Verdict,
} from '../../../shared/decisions';
import { jotNodesExtension } from '../../../shared/nodes';
import {
  DECIDE_DONE,
  DECIDE_PENDING,
  DECIDE_RETRY,
  DECISION_ALLOW,
  DECISION_DENY,
  DECISIONS_ROOT,
  MESSAGE_DECIDE,
  MESSAGE_DECIDED,
  SUGGESTIONS_ROOT,
  VERDICT_ACCEPT,
  VERDICT_REJECT,
} from '../../../shared/protocol';
import { SCHEMA_VERSION } from '../../../shared/schema';
import { writeEntry } from '../blame/registry';
import { jotEditorExtension } from '../extensions';
import { $targetBetween } from '../ai/markdown';
import { appliedDecision, applyDecision, createSuggestions } from './controller';
import { $acceptedTextOf, copyableText } from './readers';
import {
  newSuggestionId,
  parseRecord,
  readRecords,
  SUGGESTIONS_ORIGIN,
  writeRecords,
} from './records';

/**
 * A relay and its room, as the note's Durable Object is to pages
 * (src/worker/room.ts, decisions.ts, tested in workerd): a server document
 * every page syncs with through it (a page's incoming updates can be held, as
 * a slow link holds them), and the room's decision order: the first verdict
 * per id, the log of granted decisions, a decision granted only to a copy
 * that holds the last one, once the server's copy holds it too.
 */
function relay({ graceMs = 60_000 } = {}) {
  const server = createYDoc();
  const pages: { doc: Y.Doc; held: Uint8Array[] | null }[] = [];
  const decided = new Map<string, Verdict>();
  const log: (LoggedDecision & { at: number })[] = [];
  server.on('update', (update: Uint8Array, origin: unknown) => {
    for (const page of pages) {
      if (page.doc === origin) {
        continue;
      }
      if (page.held === null) {
        Y.applyUpdate(page.doc, update, 'relay');
      } else {
        page.held.push(update);
      }
    }
  });
  const answer = (frame: Uint8Array): DecidedAnswer => {
    const decoder = decoding.createDecoder(frame);
    expect(decoding.readVarUint(decoder)).toBe(MESSAGE_DECIDE);
    const request = readDecide(decoder);
    const base = { request: request.request, seq: 0, results: [], pending: [] };
    const applied = decisionSeqOf(server.get(DECISIONS_ROOT).getAttr('seq'));
    const last = log.at(-1);
    const lastSeq = last?.seq ?? 0;
    if (applied < lastSeq) {
      return Date.now() - last!.at < graceMs
        ? { ...base, status: DECIDE_RETRY }
        : {
            ...base,
            status: DECIDE_PENDING,
            pending: log
              .filter((e) => e.seq > applied)
              .map(({ seq, verdict, ids }) => ({ seq, verdict, ids })),
          };
    }
    if (request.seen < lastSeq) {
      return { ...base, status: DECIDE_RETRY };
    }
    const results: DecisionResult[] = [];
    const allowed: string[] = [];
    for (const id of request.ids) {
      const held = decided.get(id);
      if (held === undefined || held === request.verdict) {
        decided.set(id, request.verdict);
        allowed.push(id);
        results.push({ id, outcome: DECISION_ALLOW, verdict: request.verdict });
      } else {
        results.push({ id, outcome: DECISION_DENY, verdict: held });
      }
    }
    let seq = 0;
    if (allowed.length > 0) {
      seq = lastSeq + 1;
      log.push({ seq, verdict: request.verdict, ids: allowed, at: Date.now() });
    }
    return { ...base, status: DECIDE_DONE, seq, results };
  };
  return {
    server,
    decided,
    log,
    /** Joins a page's document to the relay. */
    join(doc: Y.Doc) {
      const page = { doc, held: null as Uint8Array[] | null };
      pages.push(page);
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(server), 'relay');
      doc.on('update', (update: Uint8Array, origin: unknown) => {
        if (origin !== 'relay') {
          Y.applyUpdate(server, update, doc);
        }
      });
      return {
        hold() {
          page.held = [];
        },
        release() {
          const held = page.held ?? [];
          page.held = null;
          for (const update of held) {
            Y.applyUpdate(doc, update, 'relay');
          }
        },
      };
    },
    /** Enough of a WebsocketProvider for the decision channel, answered by this room. */
    provider(online = true) {
      const provider = {
        messageHandlers: [] as ((e: encoding.Encoder, d: decoding.Decoder) => void)[],
        wsconnected: online,
        synced: online,
        ws: {
          readyState: 1,
          send(frame: Uint8Array) {
            const reply = encodeDecided(answer(frame));
            queueMicrotask(() => {
              const decoder = decoding.createDecoder(reply);
              expect(decoding.readVarUint(decoder)).toBe(MESSAGE_DECIDED);
              provider.messageHandlers[MESSAGE_DECIDED]!(encoding.createEncoder(), decoder);
            });
          },
        },
        on() {},
        off() {},
      };
      return provider as unknown as WebsocketProvider;
    },
  };
}

type Relay = ReturnType<typeof relay>;

/** A note page on the relay: its document, editor (with the binding) and controller. */
function page(room: Relay, personId: string, { online = true } = {}) {
  const doc = createYDoc();
  const link = room.join(doc);
  const editor = buildEditorFromExtensions(
    defineExtension({
      name: 'test/suggestions',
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
  const suggestions = createSuggestions({
    noteId: 'AAAAAAAAAAAAAAAAAAAAAA',
    editor,
    doc,
    provider: room.provider(online),
    personId,
  });
  const history = getExtensionDependencyFromEditor(editor, YCollabExtension).output.collab.history!;
  return { doc, editor, suggestions, link, history };
}

function $range(node: TextNode, from: number, to: number) {
  const selection = $createRangeSelection();
  selection.anchor.set(node.getKey(), from, 'text');
  selection.focus.set(node.getKey(), to, 'text');
  return selection;
}

function $textNodeStarting(prefix: string): TextNode {
  return $getRoot()
    .getAllTextNodes()
    .find((n) => n.getTextContent().startsWith(prefix))!;
}

function write(editor: LexicalEditor, text: string) {
  editor.update(
    () => {
      $getRoot()
        .clear()
        .append($createParagraphNode().append($createTextNode(text)));
    },
    { discrete: true },
  );
}

/** Marks "Q3" pending deletion and "Q4" pending insertion of `id`, in "Ship in Q3Q4 2027.". */
function markReplacement(editor: LexicalEditor, id: string) {
  editor.update(
    () => {
      const text = $getRoot().getAllTextNodes()[0]!;
      const at = text.getTextContent().indexOf('Q3Q4');
      $addMarkID(SuggestedDeletionExtension, id, $range(text, at, at + 2));
      $addMarkID(SuggestedInsertionExtension, id, $range($textNodeStarting('Q4'), 0, 2));
    },
    { discrete: true },
  );
}

function writeReplacement(editor: LexicalEditor, id: string) {
  write(editor, 'Ship in Q3Q4 2027.');
  markReplacement(editor, id);
}

function plain(editor: LexicalEditor): string {
  return editor.getEditorState().read(() => $getRoot().getTextContent());
}

/** Past the undo stack's capture time, so two edits are two steps. */
const apart = () => new Promise((resolve) => setTimeout(resolve, 600));

describe('suggestion records (D39)', () => {
  it('mints ids the room takes, and parses records defensively', () => {
    const id = newSuggestionId();
    expect(id).toMatch(/^s[A-Za-z0-9_-]{22}$/);
    expect(newSuggestionId()).not.toBe(id);
    const now = 1_700_000_000_000;
    expect(parseRecord({ p: 'ana', t: 1_600_000_000 }, 7, now)).toEqual({
      personId: 'ana',
      at: 1_600_000_000,
      client: 7,
    });
    expect(parseRecord({ p: 'x'.repeat(80), t: -4 }, 7, now)).toMatchObject({
      personId: 'x'.repeat(32),
      at: 0,
    });
    // A time from the future is anyone's to claim: unknown.
    expect(parseRecord({ p: 'eve', t: 1_800_000_000 }, 7, now)?.at).toBe(0);
    for (const bad of [null, 'ana', [], { p: '' }, { p: 7 }, { t: 1 }]) {
      expect(parseRecord(bad)).toBeNull();
    }
  });

  it('writes each id once, under its own origin, with the writer client id, and reads only well-formed ids', () => {
    const doc = createYDoc();
    const origins: unknown[] = [];
    doc.on('afterTransaction', (tr: Y.Transaction) => origins.push(tr.origin));
    writeRecords(doc, ['s1', 's2'], 'ana', 1_700_000_000_000);
    writeRecords(doc, ['s1'], 'bea', 1_700_000_100_000);
    doc.get(SUGGESTIONS_ROOT).setAttr('not an id', { p: 'eve', t: 1 });
    doc.get(SUGGESTIONS_ROOT).setAttr('s3', 'junk');
    expect(origins).toEqual([SUGGESTIONS_ORIGIN, null, null]);
    expect([...readRecords(doc, 1_700_000_200_000)]).toEqual([
      ['s1', { personId: 'ana', at: 1_700_000_000, client: doc.clientID }],
      ['s2', { personId: 'ana', at: 1_700_000_000, client: doc.clientID }],
    ]);
  });
});

describe('the controller (D39)', () => {
  it('records the suggestions this page makes, names their authors, and never takes a copied person id for "you"', async () => {
    const room = relay();
    const ana = page(room, 'ana-person');
    writeEntry(ana.doc, 7, {
      personId: 'bea-person',
      name: 'Bea',
      color: 3,
      kind: 'person',
      seen: 1,
    });
    ana.suggestions.setSuggesting(true);
    const mode = getExtensionDependencyFromEditor(ana.editor, SuggestionExtension).output;
    expect(mode.suggesting.peek()).toBe(true);
    const id = mode.createSuggestionID.peek()('ana-person');
    writeReplacement(ana.editor, id);
    await Promise.resolve();
    await Promise.resolve();
    expect(readRecords(ana.doc).get(id)?.personId).toBe('ana-person');
    expect(ana.suggestions.pending.peek()).toEqual([id]);
    expect(ana.suggestions.details(id)).toMatchObject({
      kind: 'replacement',
      deletedText: 'Q3',
      insertedText: 'Q4',
      author: 'You',
    });
    // Someone else's suggestion names them from the people registry.
    const other = createYDoc();
    room.join(other);
    writeRecords(other, ['sBea'], 'bea-person');
    // A stranger's record claiming Ana's person id: someone, not "You", and not hers.
    writeRecords(other, ['sEve'], 'ana-person');
    writeReplacement(ana.editor, 'sBea');
    await Promise.resolve();
    expect(ana.suggestions.details('sBea')).toMatchObject({ author: 'Bea', color: 3 });
    expect(mode.isOwnSuggestion.peek()!('sEve', 'ana-person')).toBe(false);
    write(ana.editor, 'Ship in Q3Q4 2027.');
    markReplacement(ana.editor, 'sEve');
    await Promise.resolve();
    expect(ana.suggestions.details('sEve')?.author).toBe('Someone');
    ana.suggestions.dispose();
  });

  it('applies a decision only once the room grants it, with its number, and deletes its record', async () => {
    const room = relay();
    const ana = page(room, 'ana');
    const bea = page(room, 'bea');
    writeReplacement(ana.editor, 's1');
    writeRecords(ana.doc, ['s1'], 'ana');
    expect(plain(bea.editor)).toBe('Ship in Q3Q4 2027.');
    await bea.suggestions.decide(VERDICT_ACCEPT, ['s1']);
    for (const p of [ana, bea]) {
      expect(plain(p.editor)).toBe('Ship in Q4 2027.');
      expect(appliedDecision(p.doc)).toBe(1);
      expect(readRecords(p.doc).has('s1')).toBe(false);
    }
    expect(bea.suggestions.notice.peek()?.text).toBe('Suggestion accepted.');
    ana.suggestions.dispose();
    bea.suggestions.dispose();
  });

  it("keeps a decision final on the author's undo: undoing the accepted replacement never deletes both texts", async () => {
    const room = relay();
    const ana = page(room, 'ana');
    const bea = page(room, 'bea');
    write(ana.editor, 'Ship in Q3Q4 2027.');
    await apart();
    // Ana's own step: an unrelated word, then (a step apart) her suggestion.
    ana.editor.update(
      () => {
        $getRoot().append($createParagraphNode().append($createTextNode('Book a room.')));
      },
      { discrete: true },
    );
    await apart();
    markReplacement(ana.editor, 's1');
    await apart();
    expect(ana.history.canUndo).toBe(true);
    await bea.suggestions.decide(VERDICT_ACCEPT, ['s1']);
    expect(plain(ana.editor)).toContain('Ship in Q4 2027.');
    // Ana's undo takes back her own steps, never the accepted text.
    while (ana.history.canUndo) {
      ana.history.undo();
      expect(plain(ana.editor)).toContain('Q4');
      expect(plain(ana.editor)).not.toContain('Q3');
      expect(ana.suggestions.pending.peek()).toEqual([]);
    }
    // Her unrelated word went with her own undo, as before.
    expect(plain(ana.editor)).not.toContain('Book a room.');
    expect(plain(bea.editor)).toBe(plain(ana.editor));
    ana.suggestions.dispose();
    bea.suggestions.dispose();
  });

  it("keeps a decision final on the decider's undo too, and a reject leaves the author's undo harmless", async () => {
    const room = relay();
    const ana = page(room, 'ana');
    const bea = page(room, 'bea');
    write(ana.editor, 'Ship in Q3Q4 2027.');
    await apart();
    markReplacement(ana.editor, 's1');
    await apart();
    await ana.suggestions.decide(VERDICT_REJECT, ['s1']);
    expect(plain(bea.editor)).toBe('Ship in Q3 2027.');
    ana.history.undo();
    expect(plain(ana.editor)).toBe('Ship in Q3 2027.');
    expect(ana.suggestions.pending.peek()).toEqual([]);
    ana.suggestions.dispose();
    bea.suggestions.dispose();
  });

  it('applies overlapping decisions in room order: an insertion and a deletion over one word', async () => {
    // "new" is Ana's pending insertion s1, and Bea's pending deletion s2 over it.
    const overlapping = (editor: LexicalEditor) => {
      editor.update(
        () => {
          const text = $createTextNode('a new plan');
          $getRoot().clear().append($createParagraphNode().append(text));
          $addMarkID(SuggestedInsertionExtension, 's1', $range(text, 2, 5));
        },
        { discrete: true },
      );
      editor.update(
        () => {
          $addMarkID(SuggestedDeletionExtension, 's2', $range($textNodeStarting('new'), 0, 3));
        },
        { discrete: true },
      );
    };
    // In order (the control): accepting s1, then s2, removes the word.
    const control = relay();
    const solo = page(control, 'solo');
    overlapping(solo.editor);
    await solo.suggestions.decide(VERDICT_ACCEPT, ['s1']);
    await solo.suggestions.decide(VERDICT_ACCEPT, ['s2']);
    expect(plain(solo.editor)).toBe('a  plan');
    solo.suggestions.dispose();
    // The other order is a sequential outcome too: accepting the deletion of a
    // pending insertion first leaves the text to the insertion's verdict.
    const reverse = page(relay(), 'solo');
    overlapping(reverse.editor);
    await reverse.suggestions.decide(VERDICT_ACCEPT, ['s2']);
    await reverse.suggestions.decide(VERDICT_ACCEPT, ['s1']);
    expect(plain(reverse.editor)).toBe('a new plan');
    reverse.suggestions.dispose();

    // Two pages, Bea seeing nothing of Ana's decision until her link is back.
    const room = relay();
    const ana = page(room, 'ana');
    const bea = page(room, 'bea');
    overlapping(ana.editor);
    expect(plain(bea.editor)).toBe('a new plan');
    bea.link.hold();
    await ana.suggestions.decide(VERDICT_ACCEPT, ['s1']);
    const late = bea.suggestions.decide(VERDICT_ACCEPT, ['s2']);
    // The room makes Bea wait for decision 1; then she decides on top of it.
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(room.log.map((e) => e.seq)).toEqual([1]);
    bea.link.release();
    await late;
    expect(room.log.map((e) => [e.seq, e.ids])).toEqual([
      [1, ['s1']],
      [2, ['s2']],
    ]);
    for (const p of [ana, bea]) {
      expect(plain(p.editor)).toBe('a  plan');
    }
    ana.suggestions.dispose();
    bea.suggestions.dispose();
  });

  it('finishes a granted decision whose page went: the next page applies it, then decides on top', async () => {
    const room = relay({ graceMs: 0 });
    const ana = page(room, 'ana');
    const bea = page(room, 'bea');
    write(ana.editor, 'Ship in Q3Q4 2027. one two');
    markReplacement(ana.editor, 's1');
    ana.editor.update(
      () => {
        const text = $textNodeStarting(' 2027.');
        const at = text.getTextContent().indexOf('two');
        $addMarkID(SuggestedDeletionExtension, 's2', $range(text, at, at + 3));
      },
      { discrete: true },
    );
    // Decision 1 granted to a page that never wrote it.
    room.decided.set('s1', VERDICT_REJECT);
    room.log.push({ seq: 1, verdict: VERDICT_REJECT, ids: ['s1'], at: 0 });
    await bea.suggestions.decide(VERDICT_ACCEPT, ['s2']);
    for (const p of [ana, bea]) {
      expect(plain(p.editor)).toBe('Ship in Q3 2027. one ');
      expect(appliedDecision(p.doc)).toBe(2);
    }
    ana.suggestions.dispose();
    bea.suggestions.dispose();
  });

  it('decides nothing without a connection, and says so', async () => {
    const room = relay();
    const offline = page(room, 'ana', { online: false });
    writeReplacement(offline.editor, 's1');
    await offline.suggestions.decide(VERDICT_ACCEPT, ['s1']);
    expect(plain(offline.editor)).toBe('Ship in Q3Q4 2027.');
    expect(offline.suggestions.notice.peek()?.text).toMatch(/needs a connection/);
    offline.suggestions.dispose();
  });

  it('Accept all decides every suggestion together, and skips ids jot does not mint', async () => {
    const room = relay();
    const { editor, suggestions } = page(room, 'ana');
    editor.update(
      () => {
        const text = $createTextNode('one two three');
        $getRoot().clear().append($createParagraphNode().append(text));
        $addMarkID(SuggestedDeletionExtension, 'sa', $range(text, 0, 4));
      },
      { discrete: true },
    );
    editor.update(
      () => {
        const last = $getRoot().getAllTextNodes().at(-1)!;
        const size = last.getTextContentSize();
        $addMarkID(SuggestedInsertionExtension, 'sb', $range(last, size - 5, size));
        $addMarkID(SuggestedInsertionExtension, 'raw/id', $range(last, 0, 1));
      },
      { discrete: true },
    );
    expect([...suggestions.pending.peek()].sort()).toEqual(['raw/id', 'sa', 'sb']);
    await suggestions.decideAll(VERDICT_ACCEPT);
    expect(plain(editor)).toBe('two three');
    expect(suggestions.pending.peek()).toEqual(['raw/id']);
    expect(suggestions.notice.peek()?.text).toBe('2 suggestions accepted.');
    suggestions.dispose();
  });

  it("stores a decision on the device: the offline session counts it as this page's edit (D38)", async () => {
    const room = relay();
    const ana = page(room, 'ana');
    writeReplacement(ana.editor, 's1');
    const opened = await openYOfflineStore({
      idb: { indexedDB: new IDBFactory(), IDBKeyRange },
      locks: {
        request: (_name: string, callback: (lock: unknown) => Promise<unknown>) => callback({}),
        query: () => Promise.resolve({ held: [] }),
      } as never,
    });
    if (!opened.ok) {
      throw new Error(opened.error.message);
    }
    const collab = getExtensionDependencyFromEditor(ana.editor, YCollabExtension).output.collab;
    const session = attachYOfflineSession({
      binding: collab,
      key: 'AAAAAAAAAAAAAAAAAAAAAA',
      epoch: 'g1',
      loaded: null,
      offline: { stage: 'replay', store: opened.value, persist: 'unsynced' },
      stopSync: () => {},
      onError: () => {},
    });
    const verdict = await session.serverEpoch('g1');
    if (verdict.kind === 'same') {
      verdict.markSynced();
    }
    await session.flush();
    expect(session.hasUnsyncedEdits).toBe(false);
    // A decision applied as a plain collaborator's update would not be kept.
    applyDecision(ana.doc, VERDICT_ACCEPT, ['s1'], 1, 'someone');
    expect(session.hasUnsyncedEdits).toBe(false);
    writeReplacement(ana.editor, 's2');
    if (verdict.kind === 'same') {
      verdict.markSynced();
    }
    await session.flush();
    await ana.suggestions.decide(VERDICT_REJECT, ['s2']);
    expect(session.hasUnsyncedEdits).toBe(true);
    session.dispose();
    ana.suggestions.dispose();
  });
});

describe('readers outside the editor (D39)', () => {
  it('read the accepted view for a title, the preview for a copy, never both texts', () => {
    const { editor, suggestions } = page(relay(), 'ana');
    writeReplacement(editor, 's1');
    const title = editor.getEditorState().read(() => $acceptedTextOf($getRoot().getFirstChild()));
    expect(title).toBe('Ship in Q3 2027.');
    expect(copyableText(editor)).toBe('Ship in Q4 2027.');
    suggestions.dispose();
  });

  it('keep jot AI off blocks that hold suggestions', () => {
    const { editor, suggestions } = page(relay(), 'ana');
    writeReplacement(editor, 's1');
    const problem = editor.getEditorState().read(() => {
      const block = $getRoot().getFirstChild()!;
      const selection = $createRangeSelection();
      selection.anchor.set(block.getKey(), 0, 'element');
      selection.focus.set(block.getKey(), 0, 'element');
      return $targetBetween(selection.anchor, selection.focus)?.problem;
    });
    expect(problem).toBe('suggestions');
    suggestions.dispose();
  });
});

describe('older tabs (D40)', () => {
  it('a release at schema version 1 reads a note this release wrote only as read only', () => {
    const state = seedYState(
      { extensions: [jotNodesExtension], schemaVersion: SCHEMA_VERSION, onWarn: null },
      () => {
        $getRoot().append($createParagraphNode().append($createTextNode('Ship in Q4')));
      },
    );
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(2);
    expect(
      readYState(
        state,
        { extensions: [jotNodesExtension], schemaVersion: SCHEMA_VERSION, onWarn: null },
        () => $getRoot().getTextContent(),
      ),
    ).toBe('Ship in Q4');
    expect(() =>
      readYState(state, { extensions: [jotNodesExtension], schemaVersion: 1, onWarn: null }, () =>
        $getRoot().getTextContent(),
      ),
    ).toThrow();
  });
});
