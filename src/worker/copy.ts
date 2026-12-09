/**
 * The fresh-document fallback's copy (D34, design section 6): a note's
 * migrated state rebuilt as new Yjs items, with Yjs types only (no Lexical,
 * so the Worker stays Yjs-only). Every live item of every top-level type is
 * copied as it is, in order, under the new document's own client id:
 * strings, embeds, format items and nested types, and every live attribute.
 * Deleted items and tombstones are not copied, so the copy is the state
 * without its history. Every id changes: relative positions, blame
 * attribution and derived block ids do not carry over.
 *
 * A format item's key is copied as it is, but its value can name other items
 * by id: a paired run's end (a format, or a suggestion's NodeState under
 * D39) is an array of clock offsets back to the starts it closes, in its own
 * client (`[1]`: the item one clock before it), and a start that masks an
 * outer run of the same key is `[]` until its own end names it. Those
 * offsets are rewritten for the copy's ids; copied unchanged they would pair
 * an end with the wrong start and lose formatting or a suggestion mark under
 * a mask. An end whose start the copy does not hold (deleted, or after it)
 * refuses the copy: the note is then stuck rather than silently changed.
 */
import * as Y from '@y/y';

import { createYDoc } from './library';

type Container = Y.Node;

/** The copy's clock for each original item copied so far, by `client:clock`. */
type Copied = Map<string, number>;

export class UnpairedFormatError extends Error {}

function isOffsets(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.every((n) => typeof n === 'number' && Number.isInteger(n) && n > 0)
  );
}

/**
 * The item's content for the copy: as it is, except a paired run's end,
 * whose offsets are rewritten from the original's clocks to the copy's.
 */
function contentFor(it: Y.Item, clock: number, copied: Copied): Y.Item['content'] {
  const content = it.content;
  if (!(content instanceof Y.ContentFormat) || !isOffsets(content.value)) {
    return content.copy();
  }
  const offsets = content.value.map((offset) => {
    const start = copied.get(`${it.id.client}:${it.id.clock - offset}`);
    if (start === undefined) {
      throw new UnpairedFormatError(`${content.key} ends a start the copy does not hold`);
    }
    return clock - start;
  });
  return new Y.ContentFormat(content.key, offsets);
}

function copyContainer(tr: Y.Transaction, from: Container, to: Container, copied: Copied): void {
  const doc = tr.doc;
  const nextId = () => Y.createID(doc.clientID, doc.store.getClock(doc.clientID));
  let left: Y.Item | null = null;
  for (let it = from._start; it !== null; it = it.right) {
    if (it.deleted) {
      continue;
    }
    const id = nextId();
    const content = contentFor(it, id.clock, copied);
    copied.set(`${it.id.client}:${it.id.clock}`, id.clock);
    const item: Y.Item = new Y.Item(
      id,
      left,
      left === null ? null : left.lastId,
      null,
      null,
      to,
      null,
      content,
    );
    item.integrate(tr, 0);
    if (it.content instanceof Y.ContentType) {
      copyContainer(
        tr,
        it.content.type as Container,
        (content as Y.ContentType).type as Container,
        copied,
      );
    }
    left = item;
  }
  for (const [key, it] of from._map) {
    if (it.deleted) {
      continue;
    }
    const content = it.content.copy();
    const item = new Y.Item(nextId(), null, null, null, null, to, key, content);
    item.integrate(tr, 0);
    if (it.content instanceof Y.ContentType) {
      copyContainer(
        tr,
        it.content.type as Container,
        (content as Y.ContentType).type as Container,
        copied,
      );
    }
  }
}

/** A copy of `state` without its history: every live item, new ids. */
export function freshCopy(state: Uint8Array): Uint8Array {
  const from = createYDoc(state, { gc: true });
  const to = createYDoc(null, { gc: true });
  try {
    const copied: Copied = new Map();
    to.transact((tr) => {
      for (const [name, type] of from.share) {
        copyContainer(tr, type as Container, to.get(name), copied);
      }
    });
    return Y.encodeStateAsUpdate(to);
  } finally {
    from.destroy();
    to.destroy();
  }
}
