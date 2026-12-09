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

import { type DecisionResult, encodeDecided, readDecide } from '../../../shared/decisions';
import { jotNodesExtension } from '../../../shared/nodes';
import {
  DECISION_ALLOW,
  DECISION_DENY,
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
 * A room shared by the fake sockets below: the first verdict per id, as
 * NoteRoom records it (src/worker/decisions.ts, tested in workerd).
 */
function fakeRoom() {
  const decided = new Map<string, number>();
  return {
    decided,
    answer(frame: Uint8Array): Uint8Array {
      const decoder = decoding.createDecoder(frame);
      expect(decoding.readVarUint(decoder)).toBe(MESSAGE_DECIDE);
      const request = readDecide(decoder);
      const results: DecisionResult[] = request.ids.map((id) => {
        const held = decided.get(id);
        if (held === undefined) {
          decided.set(id, request.verdict);
          return { id, outcome: DECISION_ALLOW, verdict: request.verdict };
        }
        return {
          id,
          outcome: held === request.verdict ? DECISION_ALLOW : DECISION_DENY,
          verdict: held as typeof request.verdict,
        };
      });
      return encodeDecided({ request: request.request, results });
    },
  };
}

/** Enough of a WebsocketProvider for the decision channel, answered by `room`. */
function fakeProvider(room: ReturnType<typeof fakeRoom> | null) {
  const provider = {
    messageHandlers: [] as ((e: encoding.Encoder, d: decoding.Decoder) => void)[],
    wsconnected: room !== null,
    synced: room !== null,
    ws: {
      readyState: 1,
      send(frame: Uint8Array) {
        const answer = room!.answer(frame);
        queueMicrotask(() => {
          const decoder = decoding.createDecoder(answer);
          const type = decoding.readVarUint(decoder);
          expect(type).toBe(MESSAGE_DECIDED);
          provider.messageHandlers[type]!(encoding.createEncoder(), decoder);
        });
      },
    },
    on() {},
    off() {},
  };
  return provider as unknown as WebsocketProvider;
}

function page(room: ReturnType<typeof fakeRoom> | null, personId: string, doc = createYDoc()) {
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
    provider: fakeProvider(room),
    personId,
  });
  return { doc, editor, suggestions };
}

function $range(node: TextNode, from: number, to: number) {
  const selection = $createRangeSelection();
  selection.anchor.set(node.getKey(), from, 'text');
  selection.focus.set(node.getKey(), to, 'text');
  return selection;
}

/** "Ship in Q3Q4 2027." with "Q3" pending deletion and "Q4" pending insertion of `id`. */
function writeReplacement(editor: LexicalEditor, id: string) {
  editor.update(
    () => {
      const text = $createTextNode('Ship in Q3Q4 2027.');
      $getRoot().clear().append($createParagraphNode().append(text));
      $addMarkID(SuggestedDeletionExtension, id, $range(text, 8, 10));
      const inserted = $getRoot()
        .getAllTextNodes()
        .find((n) => n.getTextContent().startsWith('Q4'))!;
      $addMarkID(SuggestedInsertionExtension, id, $range(inserted, 0, 2));
    },
    { discrete: true },
  );
}

function plain(editor: LexicalEditor): string {
  return editor.getEditorState().read(() => $getRoot().getTextContent());
}

describe('suggestion records (D39)', () => {
  it('mints ids the room takes, and parses records defensively', () => {
    const id = newSuggestionId();
    expect(id).toMatch(/^s[A-Za-z0-9_-]{22}$/);
    expect(newSuggestionId()).not.toBe(id);
    expect(parseRecord({ p: 'ana', t: 1700000000 })).toEqual({ personId: 'ana', at: 1700000000 });
    expect(parseRecord({ p: 'x'.repeat(80), t: -4 })).toEqual({ personId: 'x'.repeat(32), at: 0 });
    for (const bad of [null, 'ana', [], { p: '' }, { p: 7 }, { t: 1 }]) {
      expect(parseRecord(bad)).toBeNull();
    }
  });

  it('writes each id once, under its own origin, and reads only well-formed ids', () => {
    const doc = createYDoc();
    const origins: unknown[] = [];
    doc.on('afterTransaction', (tr: Y.Transaction) => origins.push(tr.origin));
    writeRecords(doc, ['s1', 's2'], 'ana', 1_700_000_000_000);
    writeRecords(doc, ['s1'], 'bea', 1_800_000_000_000);
    doc.get(SUGGESTIONS_ROOT).setAttr('not an id', { p: 'eve', t: 1 });
    doc.get(SUGGESTIONS_ROOT).setAttr('s3', 'junk');
    // Bea's write of s1 wrote nothing: the first record stays.
    expect(origins).toEqual([SUGGESTIONS_ORIGIN, null, null]);
    expect([...readRecords(doc)]).toEqual([
      ['s1', { personId: 'ana', at: 1_700_000_000 }],
      ['s2', { personId: 'ana', at: 1_700_000_000 }],
    ]);
  });
});

describe('the controller (D39)', () => {
  it('records the suggestions this page makes, and names their authors', async () => {
    const { doc, editor, suggestions } = page(fakeRoom(), 'ana-person');
    writeEntry(doc, 7, { personId: 'bea-person', name: 'Bea', color: 3, kind: 'person', seen: 1 });
    // Ana suggests through Suggesting mode: the id she mints gets her record.
    suggestions.setSuggesting(true);
    expect(
      getExtensionDependencyFromEditor(editor, SuggestionExtension).output.suggesting.peek(),
    ).toBe(true);
    const id = getExtensionDependencyFromEditor(
      editor,
      SuggestionExtension,
    ).output.createSuggestionID.peek()('ana-person');
    writeReplacement(editor, id);
    await Promise.resolve();
    await Promise.resolve();
    expect(readRecords(doc).get(id)?.personId).toBe('ana-person');
    expect(suggestions.pending.peek()).toEqual([id]);
    expect(suggestions.details(id)).toMatchObject({
      kind: 'replacement',
      deletedText: 'Q3',
      insertedText: 'Q4',
      author: 'You',
    });
    // Someone else's suggestion names them from the people registry.
    writeRecords(doc, ['sBea'], 'bea-person');
    writeReplacement(editor, 'sBea');
    await Promise.resolve();
    expect(suggestions.details('sBea')).toMatchObject({ author: 'Bea', color: 3 });
    suggestions.dispose();
  });

  it('applies a decision only once the room allows it, and nothing when it denies it', async () => {
    const room = fakeRoom();
    const ana = page(room, 'ana');
    const bea = page(room, 'bea');
    writeReplacement(ana.editor, 's1');
    writeReplacement(bea.editor, 's1');
    await ana.suggestions.decide(VERDICT_ACCEPT, ['s1']);
    expect(plain(ana.editor)).toBe('Ship in Q4 2027.');
    expect(ana.suggestions.notice.peek()?.text).toBe('Suggestion accepted.');
    // Bea hasn't seen Ana's decision yet and rejects: the room says no.
    await bea.suggestions.decide(VERDICT_REJECT, ['s1']);
    expect(plain(bea.editor)).toBe('Ship in Q3Q4 2027.');
    expect(bea.suggestions.notice.peek()?.text).toBe(
      'Someone already accepted this suggestion, so it was left as it is.',
    );
    // The same verdict again is allowed: it finishes a decision.
    await bea.suggestions.decide(VERDICT_ACCEPT, ['s1']);
    expect(plain(bea.editor)).toBe('Ship in Q4 2027.');
    ana.suggestions.dispose();
    bea.suggestions.dispose();
  });

  it("keeps a decision off this page's undo: undo never brings a decided suggestion back", async () => {
    const room = fakeRoom();
    const ana = page(room, 'ana');
    const history = getExtensionDependencyFromEditor(ana.editor, YCollabExtension).output.collab
      .history!;
    // The text, then the suggestion, then the decision, each past the undo
    // stack's capture time (500 ms; Yjs reads Date.now as it was at load, so
    // real time), so they are separate steps.
    const apart = () => new Promise((resolve) => setTimeout(resolve, 600));
    ana.editor.update(
      () => {
        $getRoot()
          .clear()
          .append($createParagraphNode().append($createTextNode('Ship in Q3Q4 2027.')));
      },
      { discrete: true },
    );
    await apart();
    ana.editor.update(
      () => {
        const text = $getRoot().getAllTextNodes()[0]!;
        $addMarkID(SuggestedDeletionExtension, 's1', $range(text, 8, 10));
        const inserted = $getRoot()
          .getAllTextNodes()
          .find((n) => n.getTextContent().startsWith('Q4'))!;
        $addMarkID(SuggestedInsertionExtension, 's1', $range(inserted, 0, 2));
      },
      { discrete: true },
    );
    expect(ana.suggestions.pending.peek()).toEqual(['s1']);
    await apart();
    await ana.suggestions.decide(VERDICT_REJECT, ['s1']);
    expect(plain(ana.editor)).toBe('Ship in Q3 2027.');
    // Undo takes back the page's own last step (making the suggestion), not
    // the decision: the suggestion stays decided, and nothing is pending again.
    history.undo();
    expect(ana.suggestions.pending.peek()).toEqual([]);
    expect(plain(ana.editor)).toBe('Ship in Q3 2027.');
    // The room still holds the verdict; nothing on the page asks to reverse it.
    expect(room.decided.get('s1')).toBe(VERDICT_REJECT);
    ana.suggestions.dispose();
  });

  it("a decided suggestion that comes back (an offline replica's copy) is finished with the room's verdict", async () => {
    const room = fakeRoom();
    const ana = page(room, 'ana');
    writeReplacement(ana.editor, 's1');
    await ana.suggestions.decide(VERDICT_ACCEPT, ['s1']);
    // The same id arrives again, as from a replica that kept it.
    writeReplacement(ana.editor, 's1');
    await ana.suggestions.decide(VERDICT_REJECT, ['s1']);
    expect(plain(ana.editor)).toBe('Ship in Q3Q4 2027.');
    await ana.suggestions.decide(VERDICT_ACCEPT, ['s1']);
    expect(plain(ana.editor)).toBe('Ship in Q4 2027.');
    ana.suggestions.dispose();
  });

  it('decides nothing without a connection, and says so', async () => {
    const offline = page(null, 'ana');
    writeReplacement(offline.editor, 's1');
    await offline.suggestions.decide(VERDICT_ACCEPT, ['s1']);
    expect(plain(offline.editor)).toBe('Ship in Q3Q4 2027.');
    expect(offline.suggestions.notice.peek()?.text).toMatch(/needs a connection/);
    offline.suggestions.dispose();
  });

  it('Accept all decides every suggestion together', async () => {
    const { editor, suggestions } = page(fakeRoom(), 'ana');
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
      },
      { discrete: true },
    );
    expect([...suggestions.pending.peek()].sort()).toEqual(['sa', 'sb']);
    await suggestions.decideAll(VERDICT_ACCEPT);
    expect(plain(editor)).toBe('two three');
    expect(suggestions.pending.peek()).toEqual([]);
    suggestions.dispose();
  });
});

describe('readers outside the editor (D39)', () => {
  it('read the accepted view for a title, the preview for a copy, never both texts', () => {
    const { editor, suggestions } = page(fakeRoom(), 'ana');
    writeReplacement(editor, 's1');
    const title = editor.getEditorState().read(() => $acceptedTextOf($getRoot().getFirstChild()));
    expect(title).toBe('Ship in Q3 2027.');
    expect(copyableText(editor)).toBe('Ship in Q4 2027.');
    suggestions.dispose();
  });

  it('keep jot AI off blocks that hold suggestions', () => {
    const { editor, suggestions } = page(fakeRoom(), 'ana');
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
    // This release reads it.
    expect(
      readYState(
        state,
        { extensions: [jotNodesExtension], schemaVersion: SCHEMA_VERSION, onWarn: null },
        () => $getRoot().getTextContent(),
      ),
    ).toBe('Ship in Q4');
    // The release before suggestions (schema 1) refuses to read it as editable.
    expect(() =>
      readYState(state, { extensions: [jotNodesExtension], schemaVersion: 1, onWarn: null }, () =>
        $getRoot().getTextContent(),
      ),
    ).toThrow();
  });
});
