import { buildEditorFromExtensions } from '@lexical/extension';
import { YCollabExtension } from '@lexical/y';
import { createYDoc, readYState, seedYState } from '@lexical/y/headless';
import * as Y from '@y/y';
import {
  $createParagraphNode,
  $createRangeSelection,
  $createTextNode,
  $getEditor,
  $getRoot,
  $isParagraphNode,
  $setSelection,
  configExtension,
  defineExtension,
} from 'lexical';
import { describe, expect, it } from 'vitest';

import { jotNodesExtension } from '../../../shared/nodes';
import { SCHEMA_VERSION } from '../../../shared/schema';
import { readComments, recoverOfflineComments, writeThread } from './store';

const JOT = { extensions: [jotNodesExtension], schemaVersion: SCHEMA_VERSION, onWarn: null };

/** A small deterministic PRNG (mulberry32), so a failing seed reproduces. */
function prng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sync(from: Y.Doc, to: Y.Doc) {
  Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)));
}

const SEED = seedYState(JOT, () => {
  $getRoot().append($createParagraphNode().append($createTextNode('The quick brown fox jumps.')));
});

/** A note two writers format, type in and cut from apart, syncing now and then. */
function twoWriterNote(seed: number): Uint8Array {
  const random = prng(seed);
  const pick = (n: number) => Math.floor(random() * n);
  const writers = [1, 2].map((clientID) => {
    const doc = createYDoc(SEED);
    doc.clientID = clientID;
    const editor = buildEditorFromExtensions(
      defineExtension({
        name: `test/writer-${clientID}`,
        dependencies: [
          jotNodesExtension,
          configExtension(YCollabExtension, {
            doc,
            onYStatus: null,
            schemaVersion: SCHEMA_VERSION,
            synced: true,
          }),
        ],
      }),
    );
    return { doc, editor };
  });
  const [a, b] = writers as [(typeof writers)[0], (typeof writers)[0]];
  for (let step = 0; step < 12; step++) {
    const { editor } = writers[pick(2)]!;
    editor.update(
      () => {
        const block = $getRoot().getFirstChildOrThrow();
        if (!$isParagraphNode(block)) {
          throw new Error('expected a paragraph');
        }
        const texts = block.getAllTextNodes();
        const length = block.getTextContentSize();
        const from = pick(length);
        const to = Math.min(length, from + 1 + pick(8));
        const selection = $createRangeSelection();
        const set = (point: typeof selection.anchor, offset: number) => {
          let start = 0;
          for (const node of texts) {
            const size = node.getTextContentSize();
            if (offset <= start + size) {
              point.set(node.getKey(), offset - start, 'text');
              return;
            }
            start += size;
          }
        };
        set(selection.anchor, from);
        set(selection.focus, to);
        $setSelection(selection);
        const op = pick(6);
        if (op === 0) {
          selection.insertText('xy');
        } else if (op === 1 && to - from < length) {
          selection.removeText();
        } else {
          selection.formatText(op % 2 === 0 ? 'bold' : 'italic');
        }
        $setSelection(null);
      },
      { discrete: true },
    );
    if (pick(4) === 0) {
      sync(a.doc, b.doc);
      sync(b.doc, a.doc);
    }
  }
  sync(a.doc, b.doc);
  const state = Y.encodeStateAsUpdate(b.doc);
  for (const { doc, editor } of writers) {
    editor.dispose();
    doc.destroy();
  }
  return state;
}

/** The note's live format items, in order: `client:clock key`. */
function formatItems(doc: Y.Doc): string[] {
  const out: string[] = [];
  for (const structs of doc.store.clients.values()) {
    for (const item of structs) {
      if (item instanceof Y.Item && !item.deleted && item.content instanceof Y.ContentFormat) {
        out.push(`${item.id.client}:${item.id.clock} ${item.content.key}`);
      }
    }
  }
  return out.sort();
}

function read(doc: Y.Doc): unknown {
  return readYState(Y.encodeStateAsUpdate(doc), JOT, () => $getEditor().getEditorState().toJSON());
}

describe('offline comment recovery leaves the text alone (D45)', () => {
  // With plain `Y.Doc`s for the copies it writes through, Yjs's format cleanup
  // deleted format items in 9 of these notes, and the text of 1 (seed 104)
  // read differently.
  it.each(Array.from({ length: 120 }, (_, i) => i + 1))(
    'keeps every format item of a note two writers formatted (seed %i)',
    (seed) => {
      const offline = createYDoc();
      writeThread(offline, { id: 'cOffline', personId: 'person-bea', quote: 'fox', body: 'Why?' });
      const capture = { state: Y.encodeStateAsUpdate(offline), base: null };
      const note = createYDoc(twoWriterNote(seed));
      const items = formatItems(note);
      const text = read(note);
      // No `localPerson`: the comment is another person's, so it goes in through a copy.
      recoverOfflineComments(capture, note);
      expect(readComments(note).has('cOffline')).toBe(true);
      expect(read(note)).toEqual(text);
      expect(formatItems(note)).toEqual(items);
      offline.destroy();
      note.destroy();
    },
  );
});
