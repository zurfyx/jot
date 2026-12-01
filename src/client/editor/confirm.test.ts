import * as Y from '@y/y';
import { describe, expect, it } from 'vitest';

import { excludeServerState, unconfirmedDocument, unconfirmedSince } from './confirm';

describe('excludeServerState', () => {
  it('confirms inserts the server already has, and keeps the rest', () => {
    const doc = new Y.Doc();
    const text = doc.get('lexical-y');
    text.insert(0, 'on the server');
    const server = Y.decodeStateVector(Y.encodeStateVector(doc));
    const before = unconfirmedDocument(doc);
    expect(excludeServerState([before], server)).toEqual([]);

    text.insert(0, 'written offline ');
    const after = unconfirmedDocument(doc);
    const left = excludeServerState([after], server);
    expect(left).toHaveLength(1);
    expect(left[0]!.ids.inserts.isEmpty()).toBe(false);
  });

  it('keeps deletes, which a state vector does not describe', () => {
    const doc = new Y.Doc();
    const text = doc.get('lexical-y');
    text.insert(0, 'abc');
    const server = Y.decodeStateVector(Y.encodeStateVector(doc));
    text.delete(0, 1);
    const left = excludeServerState([unconfirmedDocument(doc)], server);
    expect(left).toHaveLength(1);
    expect(left[0]!.ids.inserts.isEmpty()).toBe(true);
    expect(left[0]!.ids.deletes.isEmpty()).toBe(false);
  });
});

describe('unconfirmedSince (D38)', () => {
  it('holds what a restored document has beyond its base, deletions included, and nothing of the base', () => {
    const doc = new Y.Doc();
    const text = doc.get('lexical-y');
    text.insert(0, 'base text');
    text.delete(0, 1);
    const base = Y.encodeStateAsUpdate(doc);
    expect(unconfirmedSince(base, base)).toBeNull();

    text.insert(0, 'offline ');
    text.delete(10, 2);
    const since = unconfirmedSince(Y.encodeStateAsUpdate(doc), base)!;
    expect(since.ids.inserts.isEmpty()).toBe(false);
    expect(since.ids.deletes.isEmpty()).toBe(false);
    // The server's state vector at the base confirms none of it; an echo of the
    // edits (what the relay sends back) confirms all of it.
    const server = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(base));
    expect(excludeServerState([since], server)).toHaveLength(1);
    const echo = Y.diffUpdate(Y.encodeStateAsUpdate(doc), Y.encodeStateVectorFromUpdate(base));
    const received = Y.createContentIdsFromUpdate(echo);
    since.ids = Y.excludeContentIds(since.ids, received);
    expect(since.ids.inserts.isEmpty() && since.ids.deletes.isEmpty()).toBe(true);
  });

  it('is the whole document without a base', () => {
    const doc = new Y.Doc();
    doc.get('lexical-y').insert(0, 'never synced');
    expect(unconfirmedSince(Y.encodeStateAsUpdate(doc), null)!.ids.inserts.isEmpty()).toBe(false);
  });
});
