import * as Y from '@y/y';
import { describe, expect, it } from 'vitest';

import { holdsUpdate } from './updates';

function pair() {
  const a = new Y.Doc();
  a.get('t').insert(0, 'hello');
  const b = new Y.Doc();
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  return { a, b };
}

describe('holdsUpdate', () => {
  it('is true for what the document holds, and for a copy behind it', () => {
    const { a, b } = pair();
    const behind = Y.encodeStateAsUpdate(b);
    a.get('t').insert(5, ' there');
    a.get('t').delete(0, 2);
    expect(holdsUpdate(a, Y.encodeStateAsUpdate(a))).toBe(true);
    expect(holdsUpdate(a, behind)).toBe(true);
  });

  it('is false for an insertion or a deletion it lacks', () => {
    const { a, b } = pair();
    b.get('t').insert(5, '!');
    expect(holdsUpdate(a, Y.encodeStateAsUpdate(b))).toBe(false);
    const { a: c, b: d } = pair();
    d.get('t').delete(0, 1);
    expect(holdsUpdate(c, Y.encodeStateAsUpdate(d))).toBe(false);
  });

  it('throws for bytes that are no update', () => {
    expect(() => holdsUpdate(new Y.Doc(), new Uint8Array([9, 9, 9]))).toThrow();
  });
});
