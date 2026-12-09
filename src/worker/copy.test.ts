import { editYState, readYState, seedYState } from '@lexical/y/headless';
import {
  $addMarkID,
  $removeMarkID,
  SuggestedDeletionExtension,
  SuggestedInsertionExtension,
} from '@lexical/mark';
import {
  $createParagraphNode,
  $createRangeSelection,
  $createTextNode,
  $getEditor,
  $getRoot,
  $isElementNode,
  $isTextNode,
  type LexicalNode,
  type RangeSelection,
  type TextNode,
} from 'lexical';
import { describe, expect, it } from 'vitest';

import { jotNodesExtension } from '../shared/nodes';
import { SCHEMA_VERSION } from '../shared/schema';
import * as Y from '@y/y';

import { freshCopy, UnpairedFormatError } from './copy';
import { createYDoc } from './library';

const JOT = { extensions: [jotNodesExtension], schemaVersion: SCHEMA_VERSION, onWarn: null };

function read(state: Uint8Array): unknown {
  return readYState(state, JOT, () => $getEditor().getEditorState().toJSON());
}

function edit(state: Uint8Array, $edit: () => void): Uint8Array {
  // The result's state is garbage collected, as the room stores a note.
  return editYState(state, JOT, $edit, { writer: null }).state;
}

/** The text nodes of the first paragraph, with their start offsets. */
function $texts(): { node: TextNode; start: number }[] {
  const block = $getRoot().getFirstChild();
  const out: { node: TextNode; start: number }[] = [];
  let at = 0;
  const walk = (node: LexicalNode | null) => {
    if ($isTextNode(node)) {
      out.push({ node, start: at });
      at += node.getTextContentSize();
    } else if ($isElementNode(node)) {
      for (const child of node.getChildren()) {
        walk(child);
      }
    }
  };
  walk(block);
  return out;
}

function $point(texts: { node: TextNode; start: number }[], offset: number) {
  for (const { node, start } of texts) {
    if (offset <= start + node.getTextContentSize()) {
      return { key: node.getKey(), offset: offset - start };
    }
  }
  const last = texts[texts.length - 1]!;
  return { key: last.node.getKey(), offset: last.node.getTextContentSize() };
}

function $range(from: number, to: number): RangeSelection {
  const texts = $texts();
  const selection = $createRangeSelection();
  const a = $point(texts, from);
  const b = $point(texts, to);
  selection.anchor.set(a.key, a.offset, 'text');
  selection.focus.set(b.key, b.offset, 'text');
  return selection;
}

function $length(): number {
  return $texts().reduce((n, t) => n + t.node.getTextContentSize(), 0);
}

function seed(text: string): Uint8Array {
  return seedYState(JOT, () => {
    $getRoot().append($createParagraphNode().append($createTextNode(text)));
  });
}

/** A small deterministic PRNG (mulberry32), so a failing seed reproduces. */
function prng(seedValue: number) {
  let a = seedValue;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The suggestion ids of every leaf in a read, in order: what a copy must keep. */
function marks(json: unknown): string[] {
  const out: string[] = [];
  const walk = (node: Record<string, unknown>) => {
    if (node.type === 'text') {
      const state = (node.$ ?? {}) as Record<string, string[]>;
      out.push(
        `${String(node.text)}|d:${(state.suggestedDeletionIds ?? []).join(',')}|i:${(state.suggestedInsertionIds ?? []).join(',')}`,
      );
    }
    for (const child of (node.children ?? []) as Record<string, unknown>[]) {
      walk(child);
    }
  };
  walk((json as { root: Record<string, unknown> }).root);
  return out;
}

describe('the fresh copy keeps suggestion marks (D39)', () => {
  it('keeps a replacement, a deletion over an insertion and overlapping deletions', () => {
    let state = seed('Ship in Q3Q4 2027, brand new plan.');
    // A replacement: "Q3" pending deletion, "Q4" pending insertion, one id.
    state = edit(state, () => {
      $addMarkID(SuggestedDeletionExtension, 'sRep', $range(8, 10));
      $addMarkID(SuggestedInsertionExtension, 'sRep', $range(10, 12));
    });
    // Ana's insertion "brand new", Bea's deletion over "and n" inside it.
    state = edit(state, () => {
      $addMarkID(SuggestedInsertionExtension, 'sAna', $range(19, 28));
    });
    state = edit(state, () => {
      $addMarkID(SuggestedDeletionExtension, 'sBea', $range(21, 26));
    });
    // Two deletions overlapping on "plan": s1 over "new pl", s2 over "plan."
    state = edit(state, () => {
      $addMarkID(SuggestedDeletionExtension, 's1', $range(25, 31));
    });
    state = edit(state, () => {
      $addMarkID(SuggestedDeletionExtension, 's2', $range(29, 34));
    });
    // Bold across a deletion's edge.
    state = edit(state, () => {
      $range(6, 9).formatText('bold');
    });
    const before = read(state);
    expect(marks(before).some((m) => m.includes('d:sBea') && m.includes('i:sAna'))).toBe(true);
    const copy = freshCopy(state);
    expect(read(copy)).toEqual(before);
  });

  it.each(Array.from({ length: 120 }, (_, i) => i + 1))(
    'keeps every mark through random suggestion edits and their history (seed %i)',
    (seedValue) => {
      const random = prng(seedValue);
      const pick = (n: number) => Math.floor(random() * n);
      let state = seed('The quick brown fox jumps over the lazy dog, twice.');
      const ids = ['a', 'b', 'c', 'd'];
      for (let step = 0; step < 14; step++) {
        const op = pick(7);
        state = edit(state, () => {
          const length = $length();
          if (length < 2) {
            $range(0, length).insertText('refill the line');
            return;
          }
          const from = pick(length - 1);
          const to = Math.min(length, from + 1 + pick(8));
          const flavor = random() < 0.5 ? SuggestedDeletionExtension : SuggestedInsertionExtension;
          const id = ids[pick(ids.length)]!;
          switch (op) {
            case 0:
            case 1:
            case 2:
              $addMarkID(flavor, id, $range(from, to));
              break;
            case 3:
              $removeMarkID(flavor, id);
              break;
            case 4:
              $range(from, from).insertText('xy');
              break;
            case 5:
              $range(from, to).removeText();
              break;
            default:
              $range(from, to).formatText(random() < 0.5 ? 'bold' : 'italic');
          }
        });
      }
      const before = read(state);
      expect(marks(read(freshCopy(state)))).toEqual(marks(before));
      expect(read(freshCopy(state))).toEqual(before);
    },
  );

  it('rewrites a masked run so its end still closes the mask (seeds 6 and 36 before the fix)', () => {
    // A deletion `c` over "row…", masked around "xyxy" by an end of `[]` and
    // reopened by `[4]`: copied unchanged, `[4]` named the wrong start in the
    // copy's clocks and "n fo" lost its `c` mark. The random cases above
    // reproduce it (seed 6 for a suggestion, 36 for italic).
    const doc = createYDoc(null, { gc: true });
    const root = doc.get('lexical-y');
    const add = (
      left: Y.Item | null,
      content: Y.Item['content'],
      client: number,
      clock: number,
    ) => {
      let item: Y.Item | null = null;
      doc.transact((tr) => {
        item = new Y.Item(
          Y.createID(client, clock),
          left,
          left === null ? null : left.lastId,
          null,
          null,
          root,
          null,
          content,
        );
        item.integrate(tr, 0);
      });
      return item!;
    };
    // "ab" k[ "cd" mask[ "ef" ]mask "gh" ]k, the starts and ends by three clients.
    let left = add(null, new Y.ContentString('ab'), 1, 0);
    left = add(left, new Y.ContentFormat('k', true), 2, 0);
    left = add(left, new Y.ContentString('cd'), 1, 2);
    left = add(left, new Y.ContentFormat('k', []), 3, 0);
    left = add(left, new Y.ContentString('ef'), 1, 4);
    left = add(left, new Y.ContentFormat('k', [1]), 3, 1);
    left = add(left, new Y.ContentString('gh'), 1, 6);
    add(left, new Y.ContentFormat('k', [1]), 2, 1);
    const state = Y.encodeStateAsUpdate(doc);
    doc.destroy();
    const copy = createYDoc(freshCopy(state), { gc: true });
    const values: unknown[] = [];
    const clocks: number[] = [];
    for (let it = copy.get('lexical-y')._start; it !== null; it = it.right) {
      if (it.content instanceof Y.ContentFormat) {
        values.push(it.content.value);
        clocks.push(it.id.clock);
      }
    }
    copy.destroy();
    // Each end names its own start in the copy's clocks.
    expect(values[0]).toBe(true);
    expect(values[1]).toEqual([]);
    expect(values[2]).toEqual([clocks[2]! - clocks[1]!]);
    expect(values[3]).toEqual([clocks[3]! - clocks[0]!]);
  });

  /** A container with items placed by hand: `[client, clock, content]` in order. */
  function handBuilt(items: [number, number, Y.Item['content']][]): Uint8Array {
    const doc = createYDoc(null, { gc: true });
    const root = doc.get('lexical-y');
    let left: Y.Item | null = null;
    for (const [client, clock, content] of items) {
      doc.transact((tr) => {
        const item: Y.Item = new Y.Item(
          Y.createID(client, clock),
          left,
          left === null ? null : left.lastId,
          null,
          null,
          root,
          null,
          content,
        );
        item.integrate(tr, 0);
        left = item;
      });
    }
    const state = Y.encodeStateAsUpdate(doc);
    doc.destroy();
    return state;
  }

  /** The copy's format items: [key, value, clock], in order. */
  function formatsOf(state: Uint8Array): [string, unknown, number][] {
    const doc = createYDoc(state, { gc: true });
    const out: [string, unknown, number][] = [];
    for (let it = doc.get('lexical-y')._start; it !== null; it = it.right) {
      if (!it.deleted && it.content instanceof Y.ContentFormat) {
        out.push([it.content.key, it.content.value, it.id.clock]);
      }
    }
    doc.destroy();
    return out;
  }

  it.each([
    ['an opener at clock 3 of another client', 3],
    ['an opener at clock 0 of another client', 0],
  ])('rewrites a [client, clock] end naming %s to [d] in the copy (D42)', (_name, clock) => {
    // Italic opened by client 7, ended by client 9 as [7, clock]: no suggestion
    // in the note at all.
    const items: [number, number, Y.Item['content']][] = [];
    for (let c = 0; c < clock; c++) {
      items.push([7, c, new Y.ContentString('x')]);
    }
    items.push([7, clock, new Y.ContentFormat('f:italic', true)]);
    items.push([8, 0, new Y.ContentString('slanted')]);
    items.push([9, 0, new Y.ContentFormat('f:italic', [7, clock])]);
    const copy = freshCopy(handBuilt(items));
    const formats = formatsOf(copy);
    expect(formats.map(([key, value]) => [key, value])).toEqual([
      ['f:italic', true],
      ['f:italic', [formats[1]![2] - formats[0]![2]]],
    ]);
  });

  it('rewrites a same-client [d] end, and keeps a [] mask and names nothing it does not pair', () => {
    const copy = freshCopy(
      handBuilt([
        [1, 0, new Y.ContentFormat('s:suggestedDeletionIds\u001fs1', true)],
        [1, 1, new Y.ContentString('ab')],
        [1, 3, new Y.ContentFormat('s:suggestedDeletionIds\u001fs1', [3])],
        [2, 0, new Y.ContentFormat('x:raw', [5, 5])],
      ]),
    );
    const formats = formatsOf(copy);
    expect(formats[1]![1]).toEqual([formats[1]![2] - formats[0]![2]]);
    // A name the binding doesn't pair is copied as it is.
    expect(formats[2]![1]).toEqual([5, 5]);
  });

  it('writes an end whose opener is deleted in the original as naming nothing', () => {
    const doc = createYDoc(
      handBuilt([
        [1, 0, new Y.ContentFormat('f:bold', true)],
        [1, 1, new Y.ContentString('ab')],
        [2, 0, new Y.ContentFormat('f:bold', [1, 0])],
      ]),
      { gc: false },
    );
    // Delete the opener (keep it in the store, as a deleted item).
    doc.transact((tr) => {
      doc.get('lexical-y')._start!.delete(tr);
    });
    const formats = formatsOf(freshCopy(Y.encodeStateAsUpdate(doc)));
    expect(formats).toEqual([['f:bold', [0], formats[0]![2]]]);
    doc.destroy();
  });

  it('refuses a copy whose run end names an id the note does not hold', () => {
    expect(() =>
      freshCopy(
        handBuilt([
          [1, 0, new Y.ContentString('abc')],
          [5, 0, new Y.ContentFormat('f:italic', [6, 2])],
        ]),
      ),
    ).toThrow(UnpairedFormatError);
  });
});
