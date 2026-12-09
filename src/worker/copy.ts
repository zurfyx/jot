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
 * A format item's key is copied as it is, but its value can name another item
 * by id: the end of a paired run (D42), on the names `@lexical/y` pairs (text
 * formats `f:`, wrappers `w:`, fields `p:`, NodeState `s:`, the type `t` and
 * segment `k` keys), names the run's opener in one of two forms, as the
 * binding's `storedTarget` reads them: `[d]`, the item `d` clocks before it in
 * its own client, or `[client, clock]`, an absolute id (an opener another
 * client wrote). `[]` opens a run that masks an outer one; it names nothing
 * and is copied as it is. Every end is rewritten to `[d]` in the copy's
 * clocks, naming the copy of its opener; copied unchanged, it would name
 * another item, or none, and a format or a suggestion mark would be lost.
 * An end whose opener the original does hold, but not as a live opener of the
 * same name before it in the same container (deleted, say), names no open run
 * there: the copy writes `[0]`, which names none either. An end naming an id
 * the original doesn't hold at all refuses the copy: the note is then stuck
 * rather than silently changed.
 */
import * as Y from '@y/y';

import { createYDoc } from './library';

type Container = Y.Node;

/** What the copy made of each original item copied so far, by `client:clock`. */
type Copied = Map<string, { clock: number; key: string | null; to: Container }>;

export class UnpairedFormatError extends Error {}

/**
 * The names whose runs `@lexical/y` pairs: `f:`, `p:`, `s:`, `w:` and the
 * one-letter `t` and `k` (its `isCoveredName`, layout 4).
 */
function isPairedName(key: string): boolean {
  if (key.length === 1) {
    return key === 't' || key === 'k';
  }
  return key.charAt(1) === ':' && 'fpsw'.includes(key.charAt(0));
}

const isCount = (x: unknown, min: number): x is number =>
  typeof x === 'number' && Number.isSafeInteger(x) && x >= min;

/** The id an end's value names, as `@lexical/y`'s storedTarget reads it; null when malformed. */
export function endTarget(end: Y.Item, value: unknown[]): { client: number; clock: number } | null {
  if (value.length === 1 && isCount(value[0], 1)) {
    const clock = end.id.clock - value[0];
    return clock >= 0 ? { client: end.id.client, clock } : null;
  }
  if (value.length === 2 && isCount(value[0], 0) && isCount(value[1], 0)) {
    return { client: value[0], clock: value[1] };
  }
  return null;
}

/** Whether the document holds a struct at the id (a live or deleted item, or a GC). */
function holds(doc: Y.Doc, client: number, clock: number): boolean {
  const structs = doc.store.clients.get(client);
  if (structs === undefined || structs.length === 0) {
    return false;
  }
  try {
    const struct = structs[Y.findIndexSS(structs, clock)]!;
    // A Skip is a gap the document doesn't hold.
    return (
      !(struct instanceof Y.Skip) &&
      struct.id.clock <= clock &&
      clock < struct.id.clock + struct.length
    );
  } catch {
    return false;
  }
}

/** An end value that names no run (malformed by `storedTarget`'s rules). */
const NAMES_NOTHING = [0];

/**
 * The item's content for the copy: as it is, except a paired run's end,
 * rewritten to name the copy of its opener (or nothing, where it named no
 * open run).
 */
function contentFor(
  it: Y.Item,
  clock: number,
  to: Container,
  copied: Copied,
  original: Y.Doc,
): Y.Item['content'] {
  const content = it.content;
  if (
    !(content instanceof Y.ContentFormat) ||
    !isPairedName(content.key) ||
    !Array.isArray(content.value) ||
    content.value.length === 0
  ) {
    return content.copy();
  }
  const value = content.value as unknown[];
  const target = endTarget(it, value);
  if (target === null) {
    // Malformed: names no run. A `[d]` that reached before its client's first
    // clock could name an item in the copy's clocks: write one that can't.
    return value.length === 1 && isCount(value[0], 1)
      ? new Y.ContentFormat(content.key, NAMES_NOTHING)
      : content.copy();
  }
  const opener = copied.get(`${target.client}:${target.clock}`);
  if (opener !== undefined && opener.key === content.key && opener.to === to) {
    return new Y.ContentFormat(content.key, [clock - opener.clock]);
  }
  if (holds(original, target.client, target.clock)) {
    // The original holds the item, but not as an open run of this name here.
    return new Y.ContentFormat(content.key, NAMES_NOTHING);
  }
  throw new UnpairedFormatError(
    `${content.key} ends a run whose opener ${target.client}:${target.clock} the note does not hold`,
  );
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
    const content = contentFor(it, id.clock, to, copied, from.doc!);
    copied.set(`${it.id.client}:${it.id.clock}`, {
      clock: id.clock,
      key: it.content instanceof Y.ContentFormat ? it.content.key : null,
      to,
    });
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
