import * as decoding from 'lib0/decoding';
import { describe, expect, it } from 'vitest';

import {
  encodeDecide,
  encodeDecided,
  isSuggestionId,
  MalformedDecision,
  MAX_DECISION_IDS,
  readDecide,
  readDecided,
} from './decisions';
import {
  DECIDED_ALLOWED,
  DECIDED_DENIED,
  DECIDED_SEQ,
  MESSAGE_DECIDE,
  MESSAGE_DECIDED,
  VERDICT_ACCEPT,
  VERDICT_REJECT,
} from './protocol';

function body(frame: Uint8Array, type: number): decoding.Decoder {
  const decoder = decoding.createDecoder(frame);
  expect(decoding.readVarUint(decoder)).toBe(type);
  return decoder;
}

const update = new Uint8Array([1, 2, 3]);

describe('suggestion decisions on the wire (D39)', () => {
  it('round-trips a request, an answer with held verdicts and an unasked number', () => {
    const request = {
      request: 42,
      verdict: VERDICT_REJECT,
      base: 7,
      ids: ['sAbc', 's-1_2'],
      update,
    } as const;
    expect(readDecide(body(encodeDecide(request), MESSAGE_DECIDE))).toEqual(request);
    const denied = {
      request: 42,
      status: DECIDED_DENIED,
      seq: 8,
      held: [{ id: 'sAbc', verdict: VERDICT_ACCEPT }],
    } as const;
    expect(readDecided(body(encodeDecided(denied), MESSAGE_DECIDED))).toEqual(denied);
    for (const answer of [
      { request: 3, status: DECIDED_ALLOWED, seq: 9, held: [] },
      { request: 0, status: DECIDED_SEQ, seq: 9, held: [] },
    ] as const) {
      expect(readDecided(body(encodeDecided(answer), MESSAGE_DECIDED))).toEqual(answer);
    }
  });

  it('takes only ids jot mints: 1 to 64 URL-safe characters', () => {
    expect(isSuggestionId('s' + 'A'.repeat(22))).toBe(true);
    expect(isSuggestionId('x'.repeat(64))).toBe(true);
    for (const bad of ['', 'x'.repeat(65), 'a b', 'a/b', 'ü', 7, null]) {
      expect(isSuggestionId(bad)).toBe(false);
    }
  });

  it('refuses to encode an empty, oversized or malformed request', () => {
    const base = { request: 1, verdict: VERDICT_ACCEPT, base: 0, update } as const;
    expect(() => encodeDecide({ ...base, ids: [] })).toThrow();
    expect(() =>
      encodeDecide({
        ...base,
        ids: Array.from({ length: MAX_DECISION_IDS + 1 }, (_, i) => `s${i}`),
      }),
    ).toThrow();
    expect(() => encodeDecide({ ...base, ids: ['a b'] })).toThrow();
    expect(() => encodeDecide({ ...base, ids: ['s1'], update: new Uint8Array() })).toThrow();
  });

  it('reads a truncated request as malformed', () => {
    const frame = encodeDecide({
      request: 1,
      verdict: VERDICT_ACCEPT,
      base: 2,
      ids: ['s1'],
      update,
    });
    expect(() => readDecide(body(frame.slice(0, frame.length - 1), MESSAGE_DECIDE))).toThrow(
      MalformedDecision,
    );
  });
});
