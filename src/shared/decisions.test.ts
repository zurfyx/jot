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
  DECISION_ALLOW,
  DECISION_DENY,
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
  it('round-trips a request and an answer', () => {
    const request = { request: 42, verdict: VERDICT_REJECT, ids: ['sAbc', 's-1_2'] } as const;
    expect(readDecide(body(encodeDecide(request), MESSAGE_DECIDE))).toEqual(request);
    const answer = {
      request: 42,
      results: [
        { id: 'sAbc', outcome: DECISION_ALLOW, verdict: VERDICT_REJECT },
        { id: 's-1_2', outcome: DECISION_DENY, verdict: VERDICT_ACCEPT },
      ],
    } as const;
    expect(readDecided(body(encodeDecided(answer), MESSAGE_DECIDED))).toEqual(answer);
  });

  it('takes only ids jot mints: 1 to 64 URL-safe characters', () => {
    expect(isSuggestionId('s' + 'A'.repeat(22))).toBe(true);
    expect(isSuggestionId('x'.repeat(64))).toBe(true);
    for (const bad of ['', 'x'.repeat(65), 'a b', 'a/b', 'ü', 7, null]) {
      expect(isSuggestionId(bad)).toBe(false);
    }
  });

  it('refuses to encode an empty, oversized or malformed request', () => {
    expect(() => encodeDecide({ request: 1, verdict: VERDICT_ACCEPT, ids: [] })).toThrow();
    expect(() =>
      encodeDecide({
        request: 1,
        verdict: VERDICT_ACCEPT,
        ids: Array.from({ length: MAX_DECISION_IDS + 1 }, (_, i) => `s${i}`),
      }),
    ).toThrow();
    expect(() => encodeDecide({ request: 1, verdict: VERDICT_ACCEPT, ids: ['a b'] })).toThrow();
  });

  it('reads a truncated request as malformed', () => {
    const frame = encodeDecide({ request: 1, verdict: VERDICT_ACCEPT, ids: ['s1'] });
    expect(() => readDecide(body(frame.slice(0, frame.length - 1), MESSAGE_DECIDE))).toThrow(
      MalformedDecision,
    );
  });
});
