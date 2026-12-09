import * as decoding from 'lib0/decoding';
import { describe, expect, it } from 'vitest';

import {
  decisionSeqOf,
  encodeDecide,
  encodeDecided,
  isSuggestionId,
  MalformedDecision,
  MAX_DECISION_IDS,
  readDecide,
  readDecided,
} from './decisions';
import {
  DECIDE_DONE,
  DECIDE_PENDING,
  DECISION_ALLOW,
  DECISION_DENY,
  DECISION_MISSING,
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

describe('suggestion decisions on the wire (D39)', () => {
  it('round-trips a request, a query with no ids and an answer with pending decisions', () => {
    const request = {
      request: 42,
      verdict: VERDICT_REJECT,
      seen: 7,
      ids: ['sAbc', 's-1_2'],
    } as const;
    expect(readDecide(body(encodeDecide(request), MESSAGE_DECIDE))).toEqual(request);
    const query = { request: 3, verdict: VERDICT_ACCEPT, seen: 0, ids: [] as string[] } as const;
    expect(readDecide(body(encodeDecide(query), MESSAGE_DECIDE))).toEqual(query);
    const answer = {
      request: 42,
      status: DECIDE_DONE,
      seq: 8,
      results: [
        { id: 'sAbc', outcome: DECISION_ALLOW, verdict: VERDICT_REJECT },
        { id: 's-1_2', outcome: DECISION_DENY, verdict: VERDICT_ACCEPT },
        { id: 'sGone', outcome: DECISION_MISSING, verdict: VERDICT_REJECT },
      ],
      pending: [],
    } as const;
    expect(readDecided(body(encodeDecided(answer), MESSAGE_DECIDED))).toEqual(answer);
    const pending = {
      request: 0 as number,
      status: DECIDE_PENDING,
      seq: 0,
      results: [],
      pending: [
        { seq: 8, verdict: VERDICT_ACCEPT, ids: ['s1', 's2'] },
        { seq: 9, verdict: VERDICT_REJECT, ids: ['s3'] },
      ],
    } as const;
    expect(readDecided(body(encodeDecided(pending), MESSAGE_DECIDED))).toEqual(pending);
  });

  it('takes only ids jot mints: 1 to 64 URL-safe characters', () => {
    expect(isSuggestionId('s' + 'A'.repeat(22))).toBe(true);
    expect(isSuggestionId('x'.repeat(64))).toBe(true);
    for (const bad of ['', 'x'.repeat(65), 'a b', 'a/b', 'ü', 7, null]) {
      expect(isSuggestionId(bad)).toBe(false);
    }
  });

  it('reads a decision number defensively', () => {
    expect(decisionSeqOf(4)).toBe(4);
    for (const bad of [0, -1, 1.5, '4', null, undefined, Number.MAX_VALUE]) {
      expect(decisionSeqOf(bad)).toBe(0);
    }
  });

  it('refuses to encode an oversized or malformed request', () => {
    expect(() =>
      encodeDecide({
        request: 1,
        verdict: VERDICT_ACCEPT,
        seen: 0,
        ids: Array.from({ length: MAX_DECISION_IDS + 1 }, (_, i) => `s${i}`),
      }),
    ).toThrow();
    expect(() =>
      encodeDecide({ request: 1, verdict: VERDICT_ACCEPT, seen: 0, ids: ['a b'] }),
    ).toThrow();
  });

  it('reads a truncated request as malformed', () => {
    const frame = encodeDecide({ request: 1, verdict: VERDICT_ACCEPT, seen: 2, ids: ['s1'] });
    expect(() => readDecide(body(frame.slice(0, frame.length - 1), MESSAGE_DECIDE))).toThrow(
      MalformedDecision,
    );
  });
});
