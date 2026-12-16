import { buildEditorFromExtensions, getExtensionDependencyFromEditor } from '@lexical/extension';
import {
  $addMarkID,
  SuggestedDeletionExtension,
  SuggestedInsertionExtension,
  SuggestionExtension,
} from '@lexical/mark';
import { createYDoc, YCollabExtension } from '@lexical/y';
import { readYState, seedYState } from '@lexical/y/headless';
import type { WebsocketProvider } from '@y/websocket';
import * as Y from '@y/y';
import { $createTableCellNode, $createTableNode, $createTableRowNode } from '@lexical/table';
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
  encodeDecided,
  readDecide,
  type Verdict,
} from '../../../shared/decisions';
import { jotNodesExtension } from '../../../shared/nodes';
import {
  DECIDED_ALLOWED,
  DECIDED_COMMIT,
  DECIDED_DENIED,
  DECIDED_SEQ,
  DECIDED_STALE,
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
import { createSuggestions } from './controller';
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
 * every page syncs with through it, and the room's commit rule: a decision is
 * committed only when no id has the other verdict and its base is the note's
 * last decision; its update is then applied and relayed to every page, the
 * sender included, followed by the new number. A page's incoming content can
 * be held, as a slow link holds it.
 */
function relay() {
  const server = createYDoc();
  type Event =
    | { update: Uint8Array }
    | { seq: number }
    | { commit: Uint8Array; seq: number; held: readonly { id: string; verdict: Verdict }[] };
  const delivered: ((doc: Y.Doc, event: Event) => void)[] = [];
  const pages: {
    doc: Y.Doc;
    held: Event[] | null;
    deliver: (event: Event) => void;
  }[] = [];
  const decided = new Map<string, Verdict>();
  const committed: { seq: number; verdict: Verdict; ids: readonly string[] }[] = [];
  let seq = 0;
  const send = (event: Event, except?: Y.Doc) => {
    for (const page of pages) {
      if (page.doc === except) {
        continue;
      }
      if (page.held === null) {
        page.deliver(event);
      } else {
        page.held.push(event);
      }
    }
  };
  server.on('update', (update: Uint8Array, origin: unknown) => {
    // A committed decision goes out with its number, in one message.
    if (origin !== 'decision') {
      send({ update }, origin instanceof Y.Doc ? origin : undefined);
    }
  });
  const answer = (frame: Uint8Array): DecidedAnswer => {
    const decoder = decoding.createDecoder(frame);
    expect(decoding.readVarUint(decoder)).toBe(MESSAGE_DECIDE);
    const request = readDecide(decoder);
    const held = request.ids
      .filter((id) => decided.has(id) && decided.get(id) !== request.verdict)
      .map((id) => ({ id, verdict: decided.get(id)! }));
    if (held.length > 0) {
      return { request: request.request, status: DECIDED_DENIED, seq, held };
    }
    if (request.base !== seq) {
      return { request: request.request, status: DECIDED_STALE, seq, held: [] };
    }
    Y.applyUpdate(server, request.update, 'decision');
    for (const id of request.ids) {
      if (!decided.has(id)) {
        decided.set(id, request.verdict);
      }
    }
    seq++;
    committed.push({ seq, verdict: request.verdict, ids: request.ids });
    const commit = {
      commit: request.update,
      seq,
      held: request.ids.map((id) => ({ id, verdict: request.verdict })),
    };
    queueMicrotask(() => send(commit));
    return { request: request.request, status: DECIDED_ALLOWED, seq, held: [] };
  };
  return {
    server,
    decided,
    committed,
    /** Runs after each delivery to a page, in the same task. */
    onDelivered(listener: (doc: Y.Doc, event: Event) => void) {
      delivered.push(listener);
    },
    /** Joins a page's document to the relay, with the provider its controller talks to. */
    join(doc: Y.Doc, online = true) {
      const provider = {
        messageHandlers: [] as ((e: encoding.Encoder, d: decoding.Decoder) => void)[],
        wsconnected: online,
        synced: online,
        ws: {
          readyState: 1,
          send(frame: Uint8Array) {
            const reply = encodeDecided(answer(frame));
            queueMicrotask(() => hear(reply));
          },
        },
        on() {},
        off() {},
      };
      const hear = (frame: Uint8Array) => {
        const decoder = decoding.createDecoder(frame);
        expect(decoding.readVarUint(decoder)).toBe(MESSAGE_DECIDED);
        provider.messageHandlers[MESSAGE_DECIDED]?.(encoding.createEncoder(), decoder);
      };
      const page = {
        doc,
        held: null as Event[] | null,
        deliver: (event: Event) => {
          if ('update' in event) {
            Y.applyUpdate(doc, event.update, 'relay');
          } else if ('commit' in event) {
            if (online) {
              hear(
                encodeDecided({
                  request: 0,
                  status: DECIDED_COMMIT,
                  seq: event.seq,
                  held: event.held,
                  update: event.commit,
                }),
              );
            }
          } else if (online) {
            hear(encodeDecided({ request: 0, status: DECIDED_SEQ, seq: event.seq, held: [] }));
          }
          for (const listener of delivered) {
            listener(doc, event);
          }
        },
      };
      pages.push(page);
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(server), 'relay');
      doc.on('update', (update: Uint8Array, origin: unknown) => {
        if (origin !== 'relay') {
          Y.applyUpdate(server, update, doc);
        }
      });
      // After the sync, the note's decision number (once the controller listens).
      queueMicrotask(() => page.deliver({ seq }));
      return {
        provider: provider as unknown as WebsocketProvider,
        hold() {
          page.held = [];
        },
        release() {
          const held = page.held ?? [];
          page.held = null;
          for (const event of held) {
            page.deliver(event);
          }
        },
      };
    },
  };
}

type Relay = ReturnType<typeof relay>;

/** A note page on the relay: its document, editor (with the binding) and controller. */
function page(room: Relay, personId: string, { online = true } = {}) {
  const doc = createYDoc();
  const link = room.join(doc, online);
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
    provider: link.provider,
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
      const text = $getRoot()
        .getAllTextNodes()
        .find((n) => n.getTextContent().includes('Q3Q4'))!;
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

/** Lets queued relay deliveries run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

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

  it('applies a decision only once the room commits it, on every page, and deletes its record', async () => {
    const room = relay();
    const ana = page(room, 'ana');
    const bea = page(room, 'bea');
    writeReplacement(ana.editor, 's1');
    writeRecords(ana.doc, ['s1'], 'ana');
    expect(plain(bea.editor)).toBe('Ship in Q3Q4 2027.');
    await bea.suggestions.decide(VERDICT_ACCEPT, ['s1']);
    await settle();
    for (const p of [ana, bea]) {
      expect(plain(p.editor)).toBe('Ship in Q4 2027.');
      expect(readRecords(p.doc).has('s1')).toBe(false);
    }
    expect(room.committed).toEqual([{ seq: 1, verdict: VERDICT_ACCEPT, ids: ['s1'] }]);
    expect(bea.suggestions.notice.peek()?.text).toBe('Suggestion accepted.');
    ana.suggestions.dispose();
    bea.suggestions.dispose();
  });

  it("a decision that lands clears every page's undo and redo: the author's undo never takes accepted text", async () => {
    const room = relay();
    const ana = page(room, 'ana');
    const bea = page(room, 'bea');
    write(bea.editor, 'Ship in Q3Q4 2027.');
    await apart();
    // Ana's own steps: an unrelated paragraph, then her suggestion.
    ana.editor.update(
      () => {
        $getRoot().append($createParagraphNode().append($createTextNode('Book a room.')));
      },
      { discrete: true },
    );
    await apart();
    markReplacement(ana.editor, 's1');
    expect(ana.history.canUndo).toBe(true);
    await bea.suggestions.decide(VERDICT_ACCEPT, ['s1']);
    await settle();
    // Bea's decision landed on Ana's page: nothing before it can be undone
    // there (the unrelated paragraph included, the cost D39 accepts).
    expect(ana.history.canUndo).toBe(false);
    expect(bea.history.canUndo).toBe(false);
    ana.history.undo();
    expect(plain(ana.editor)).toBe('Ship in Q4 2027.\n\nBook a room.');
    // Later edits are undoable as usual.
    await apart();
    ana.editor.update(
      () => {
        $getRoot().append($createParagraphNode().append($createTextNode('Later.')));
      },
      { discrete: true },
    );
    expect(ana.history.canUndo).toBe(true);
    ana.history.undo();
    expect(plain(ana.editor)).toBe('Ship in Q4 2027.\n\nBook a room.');
    ana.suggestions.dispose();
    bea.suggestions.dispose();
  });

  it('applies a committed decision and clears the history in the same callback: no undo between them', async () => {
    const room = relay();
    const ana = page(room, 'ana');
    const bea = page(room, 'bea');
    write(bea.editor, 'Ship in Q3Q4 2027.');
    await apart();
    markReplacement(ana.editor, 's1');
    expect(ana.history.canUndo).toBe(true);
    const seen: { text: string; canUndo: boolean }[] = [];
    room.onDelivered((doc, event) => {
      if (doc === ana.doc && 'commit' in event) {
        seen.push({
          text: doc.get('lexical-y').toString().includes('Q3') ? 'both' : 'accepted',
          canUndo: ana.history.canUndo,
        });
      }
    });
    await bea.suggestions.decide(VERDICT_ACCEPT, ['s1']);
    await settle();
    // The moment Ana's page had the accepted text, it had no undo left.
    expect(seen).toEqual([{ text: 'accepted', canUndo: false }]);
    ana.history.undo();
    expect(plain(ana.editor)).toBe('Ship in Q4 2027.');
    ana.suggestions.dispose();
    bea.suggestions.dispose();
  });

  it("keeps accepted text inside a table the author made, after the author's undo", async () => {
    const room = relay();
    const ana = page(room, 'ana');
    const bea = page(room, 'bea');
    ana.editor.update(
      () => {
        const cell = $createTableCellNode().append(
          $createParagraphNode().append($createTextNode('Ship in Q3Q4 2027.')),
        );
        $getRoot()
          .clear()
          .append($createParagraphNode().append($createTextNode('Plan')))
          .append($createTableNode().append($createTableRowNode().append(cell)));
      },
      { discrete: true },
    );
    await apart();
    markReplacement(ana.editor, 's1');
    await bea.suggestions.decide(VERDICT_ACCEPT, ['s1']);
    await settle();
    for (let i = 0; i < 3; i++) {
      ana.history.undo();
    }
    for (const p of [ana, bea]) {
      expect(plain(p.editor)).toContain('Ship in Q4 2027.');
      expect(p.editor.getEditorState().read(() => $getRoot().getChildrenSize())).toBe(2);
    }
    ana.suggestions.dispose();
    bea.suggestions.dispose();
  });

  it("keeps an accepted suggestion with another nested in it, after the author's undo", async () => {
    const room = relay();
    const ana = page(room, 'ana');
    const bea = page(room, 'bea');
    write(bea.editor, 'a plan');
    await apart();
    // Ana inserts "brand new " (s1); Bea suggests deleting "new" inside it (s2).
    ana.editor.update(
      () => {
        const text = $getRoot().getAllTextNodes()[0]!;
        text.setTextContent('a brand new plan');
        $addMarkID(SuggestedInsertionExtension, 's1', $range(text, 2, 12));
      },
      { discrete: true },
    );
    await apart();
    bea.editor.update(
      () => {
        const node = $getRoot()
          .getAllTextNodes()
          .find((n) => n.getTextContent().includes('new'))!;
        const at = node.getTextContent().indexOf('new');
        $addMarkID(SuggestedDeletionExtension, 's2', $range(node, at, at + 3));
      },
      { discrete: true },
    );
    await ana.suggestions.decide(VERDICT_ACCEPT, ['s1']);
    await settle();
    for (let i = 0; i < 3; i++) {
      ana.history.undo();
    }
    for (const p of [ana, bea]) {
      expect(plain(p.editor)).toBe('a brand new plan');
      expect(p.suggestions.pending.peek()).toEqual(['s2']);
    }
    ana.suggestions.dispose();
    bea.suggestions.dispose();
  });

  it("keeps the author's record when she deletes her own suggestion and undoes that", async () => {
    const room = relay();
    const ana = page(room, 'ana');
    write(ana.editor, 'Ship in Q3Q4 2027.');
    await apart();
    ana.suggestions.setSuggesting(true);
    const mode = getExtensionDependencyFromEditor(ana.editor, SuggestionExtension).output;
    const id = mode.createSuggestionID.peek()('ana');
    markReplacement(ana.editor, id);
    await settle();
    expect(readRecords(ana.doc).get(id)?.personId).toBe('ana');
    await apart();
    write(ana.editor, 'Gone.');
    await settle();
    ana.history.undo();
    await settle();
    expect(ana.suggestions.pending.peek()).toEqual([id]);
    expect(readRecords(ana.doc).get(id)?.personId).toBe('ana');
    ana.suggestions.dispose();
  });

  it('commits overlapping decisions in room order: the later one is computed again on top of the first', async () => {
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
    // One after the other, in both orders (the controls).
    for (const [first, second, expected] of [
      ['s1', 's2', 'a  plan'],
      ['s2', 's1', 'a new plan'],
    ] as const) {
      const solo = page(relay(), 'solo');
      overlapping(solo.editor);
      await settle();
      await solo.suggestions.decide(VERDICT_ACCEPT, [first]);
      await solo.suggestions.decide(VERDICT_ACCEPT, [second]);
      expect(plain(solo.editor)).toBe(expected);
      solo.suggestions.dispose();
    }

    // Two pages, Bea seeing nothing of Ana's decision until her link is back.
    const room = relay();
    const ana = page(room, 'ana');
    const bea = page(room, 'bea');
    overlapping(ana.editor);
    await settle();
    expect(plain(bea.editor)).toBe('a new plan');
    bea.link.hold();
    await ana.suggestions.decide(VERDICT_ACCEPT, ['s1']);
    const late = bea.suggestions.decide(VERDICT_ACCEPT, ['s2']);
    // Bea's decision was computed on decision 0: stale until she holds decision 1.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(room.committed.map((c) => c.seq)).toEqual([1]);
    expect(plain(bea.editor)).toBe('a new plan');
    bea.link.release();
    await late;
    await settle();
    expect(room.committed.map((c) => [c.seq, c.ids])).toEqual([
      [1, ['s1']],
      [2, ['s2']],
    ]);
    for (const p of [ana, bea]) {
      expect(plain(p.editor)).toBe('a  plan');
    }
    ana.suggestions.dispose();
    bea.suggestions.dispose();
  });

  it('a denial names who won; the rest of a batch is committed', async () => {
    const room = relay();
    const ana = page(room, 'ana');
    const bea = page(room, 'bea');
    write(ana.editor, 'one two');
    ana.editor.update(
      () => {
        const text = $getRoot().getAllTextNodes()[0]!;
        $addMarkID(SuggestedDeletionExtension, 'sa', $range(text, 0, 3));
      },
      { discrete: true },
    );
    ana.editor.update(
      () => {
        const text = $textNodeStarting(' two');
        $addMarkID(SuggestedDeletionExtension, 'sb', $range(text, 1, 4));
      },
      { discrete: true },
    );
    await settle();
    // The room already holds "reject" for sa (decided on a copy Bea hasn't seen).
    room.decided.set('sa', VERDICT_REJECT);
    await bea.suggestions.decide(VERDICT_ACCEPT, ['sa', 'sb']);
    await settle();
    expect(room.committed.map((c) => c.ids)).toEqual([['sb']]);
    expect(plain(bea.editor)).toBe('one ');
    expect(bea.suggestions.notice.peek()?.text).toBe(
      '1 suggestion was already decided the other way and left as it is.',
    );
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

  it('orders pending suggestions in document order, focuses a suggestion, and logs real room-committed decisions on both pages (D44)', async () => {
    const room = relay();
    const ana = page(room, 'ana');
    const bea = page(room, 'bea');
    writeEntry(ana.doc, ana.doc.clientID, {
      personId: 'ana',
      name: 'Ana',
      color: 1,
      kind: 'person',
      seen: 1,
    });
    // Two paragraphs: mark the SECOND paragraph first, then the FIRST paragraph.
    ana.editor.update(
      () => {
        $getRoot()
          .clear()
          .append($createParagraphNode().append($createTextNode('First Q1Q2')))
          .append($createParagraphNode().append($createTextNode('Second Q3Q4')));
      },
      { discrete: true },
    );
    ana.editor.update(
      () => {
        const second = $textNodeStarting('Second Q3Q4');
        const at = second.getTextContent().indexOf('Q3Q4');
        $addMarkID(SuggestedDeletionExtension, 'sSecond', $range(second, at, at + 2));
        $addMarkID(SuggestedInsertionExtension, 'sSecond', $range($textNodeStarting('Q4'), 0, 2));
      },
      { discrete: true },
    );
    ana.editor.update(
      () => {
        const first = $textNodeStarting('First Q1Q2');
        const at = first.getTextContent().indexOf('Q1Q2');
        $addMarkID(SuggestedDeletionExtension, 'sFirst', $range(first, at, at + 2));
        $addMarkID(SuggestedInsertionExtension, 'sFirst', $range($textNodeStarting('Q2'), 0, 2));
      },
      { discrete: true },
    );
    writeRecords(ana.doc, ['sSecond', 'sFirst'], 'ana');
    await settle();

    // Document order puts sFirst before sSecond, regardless of creation order.
    expect(bea.suggestions.orderedPending().map((d) => d.id)).toEqual(['sFirst', 'sSecond']);
    expect(bea.suggestions.decided.peek()).toEqual([]);
    expect(ana.suggestions.decided.peek()).toEqual([]);

    // focus(id) moves the selection into the chosen suggestion.
    expect(bea.suggestions.focus('sSecond')).toBe(true);
    expect(bea.suggestions.focus('sMissing')).toBe(false);

    // Bea accepts sFirst (#1), then Ana rejects sSecond (#2).
    await bea.suggestions.decide(VERDICT_ACCEPT, ['sFirst']);
    await settle();
    expect(bea.suggestions.decided.peek()).toHaveLength(1);
    expect(bea.suggestions.decided.peek()[0]).toMatchObject({
      seq: 1,
      verdict: 'accepted',
      by: 'You',
    });
    expect(bea.suggestions.decided.peek()[0]!.items[0]).toMatchObject({
      id: 'sFirst',
      author: 'Ana',
      deletedText: 'Q1',
      insertedText: 'Q2',
    });
    // Ana received the room commit (#1) and inferred the real verdict without duplicates.
    expect(ana.suggestions.decided.peek()).toHaveLength(1);
    expect(ana.suggestions.decided.peek()[0]).toMatchObject({
      seq: 1,
      verdict: 'accepted',
      by: null,
    });

    await ana.suggestions.decide(VERDICT_REJECT, ['sSecond']);
    await settle();
    expect(ana.suggestions.decided.peek().map((d) => [d.seq, d.verdict, d.by])).toEqual([
      [2, 'rejected', 'You'],
      [1, 'accepted', null],
    ]);
    expect(bea.suggestions.decided.peek().map((d) => [d.seq, d.verdict, d.by])).toEqual([
      [2, 'rejected', null],
      [1, 'accepted', 'You'],
    ]);
    ana.suggestions.dispose();
    bea.suggestions.dispose();
  });

  it('reports exact remote verdicts for overlapping insert+delete and repeated substrings (D44)', async () => {
    const net = relay();
    const ana = page(net, 'ana');
    const bea = page(net, 'bea');

    // Repro 1: Ana suggests inserting "draft", Bea deletes that insertion under
    // sDel, then Bea accepts sDel. Both pages must record "accepted" at #1.
    ana.editor.update(
      () => {
        $getRoot()
          .clear()
          .append($createParagraphNode().append($createTextNode('Keep draft here.')));
        const text = $textNodeStarting('Keep draft here.');
        const at = text.getTextContent().indexOf('draft');
        $addMarkID(SuggestedInsertionExtension, 'sIns', $range(text, at, at + 5));
        $addMarkID(SuggestedDeletionExtension, 'sDel', $range($textNodeStarting('draft'), 0, 5));
      },
      { discrete: true },
    );
    writeRecords(ana.doc, ['sIns', 'sDel'], 'ana');
    await settle();

    await bea.suggestions.decide(VERDICT_ACCEPT, ['sDel']);
    await settle();
    expect(bea.suggestions.decided.peek()[0]).toMatchObject({
      seq: 1,
      verdict: 'accepted',
      by: 'You',
    });
    expect(ana.suggestions.decided.peek()[0]).toMatchObject({
      seq: 1,
      verdict: 'accepted',
      by: null,
    });
    expect(ana.suggestions.decided.peek()[0]!.items.map((item) => item.id)).toEqual(['sDel']);

    // Repro 2: repeated substring "Say onnononno now." with "on" -> "no"
    // replacements: both accepting (#2) and rejecting (#3) must report the
    // exact room verdict to the remote peer.
    ana.editor.update(
      () => {
        $getRoot()
          .clear()
          .append($createParagraphNode().append($createTextNode('Say onnononno now.')));
        // Mark the second "onno" (indices 9..11 = "on", 11..13 = "no") as sRep1
        // and the first "onno" (indices 4..6 = "on", 6..8 = "no") as sRep2.
        const text = $textNodeStarting('Say onnononno now.');
        $addMarkID(SuggestedDeletionExtension, 'sRep1', $range(text, 9, 11));
        $addMarkID(
          SuggestedInsertionExtension,
          'sRep1',
          $range($textNodeStarting('no now.'), 0, 2),
        );
        const head = $textNodeStarting('Say onnon');
        $addMarkID(SuggestedDeletionExtension, 'sRep2', $range(head, 4, 6));
        $addMarkID(SuggestedInsertionExtension, 'sRep2', $range($textNodeStarting('non'), 0, 2));
      },
      { discrete: true },
    );
    writeRecords(ana.doc, ['sRep1', 'sRep2'], 'ana');
    await settle();

    await bea.suggestions.decide(VERDICT_ACCEPT, ['sRep1']);
    await settle();
    expect(bea.suggestions.decided.peek()[0]).toMatchObject({
      seq: 2,
      verdict: 'accepted',
      by: 'You',
    });
    expect(ana.suggestions.decided.peek()[0]).toMatchObject({
      seq: 2,
      verdict: 'accepted',
      by: null,
    });

    await bea.suggestions.decide(VERDICT_REJECT, ['sRep2']);
    await settle();
    expect(bea.suggestions.decided.peek()[0]).toMatchObject({
      seq: 3,
      verdict: 'rejected',
      by: 'You',
    });
    expect(ana.suggestions.decided.peek()[0]).toMatchObject({
      seq: 3,
      verdict: 'rejected',
      by: null,
    });

    ana.suggestions.dispose();
    bea.suggestions.dispose();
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
