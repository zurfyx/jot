import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as encoding from 'lib0/encoding';
import { describe, expect, it } from 'vitest';

import { MAX_DECISION_IDS, MAX_NOTE_DECISIONS } from '../shared/decisions';
import { generateNoteId } from '../shared/ids';
import {
  CLOSE_MALFORMED,
  DECISION_ALLOW,
  DECISION_DENY,
  DECISION_REFUSED,
  FENCE_STALE,
  MESSAGE_DECIDE,
  VERDICT_ACCEPT,
  VERDICT_REJECT,
} from '../shared/protocol';
import { readDecisions } from './decisions';
import type { NoteRoom } from './room';
import { freshHandshake, TestClient } from './test-client';

function stubFor(id: string) {
  return env.NOTES.get(env.NOTES.idFromName(id));
}

function decisions(id: string) {
  return runInDurableObject(stubFor(id), (_room: NoteRoom, state) =>
    readDecisions(state.storage.sql),
  );
}

/** A raw MESSAGE_DECIDE frame, for malformed cases. */
function rawDecide(verdict: number, ids: string[], request = 1): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_DECIDE);
  encoding.writeVarUint(encoder, request);
  encoding.writeVarUint(encoder, verdict);
  encoding.writeVarUint(encoder, ids.length);
  for (const id of ids) {
    encoding.writeVarString(encoder, id);
  }
  return encoding.toUint8Array(encoder);
}

describe('suggestion decisions (D39)', () => {
  it('allows the first verdict, denies the other one, and records it', async () => {
    const id = generateNoteId();
    const ana = await TestClient.connect(id);
    const bea = await TestClient.connect(id);
    const first = await ana.decide(VERDICT_ACCEPT, ['s1']);
    expect(first.results).toEqual([{ id: 's1', outcome: DECISION_ALLOW, verdict: VERDICT_ACCEPT }]);
    const second = await bea.decide(VERDICT_REJECT, ['s1']);
    expect(second.results).toEqual([{ id: 's1', outcome: DECISION_DENY, verdict: VERDICT_ACCEPT }]);
    expect(await decisions(id)).toEqual([{ id: 's1', verdict: VERDICT_ACCEPT }]);
    // Only the sender hears its answer.
    expect(ana.decided).toHaveLength(1);
    expect(bea.decided).toHaveLength(1);
    ana.close();
    bea.close();
  });

  it('orders two decisions sent at once: exactly one verdict wins', async () => {
    const id = generateNoteId();
    const ana = await TestClient.connect(id);
    const bea = await TestClient.connect(id);
    const [a, b] = await Promise.all([
      ana.decide(VERDICT_ACCEPT, ['race']),
      bea.decide(VERDICT_REJECT, ['race']),
    ]);
    const outcomes = [a.results[0]!, b.results[0]!];
    expect(outcomes.filter((r) => r.outcome === DECISION_ALLOW)).toHaveLength(1);
    expect(outcomes.filter((r) => r.outcome === DECISION_DENY)).toHaveLength(1);
    // Both are told the same winning verdict, the one stored.
    expect(a.results[0]!.verdict).toBe(b.results[0]!.verdict);
    expect(await decisions(id)).toEqual([{ id: 'race', verdict: a.results[0]!.verdict }]);
    ana.close();
    bea.close();
  });

  it('allows the same verdict again, so a decision whose client left can be finished', async () => {
    const id = generateNoteId();
    const ana = await TestClient.connect(id);
    await ana.decide(VERDICT_REJECT, ['s2']);
    ana.close();
    const bea = await TestClient.connect(id);
    const again = await bea.decide(VERDICT_REJECT, ['s2']);
    expect(again.results[0]).toEqual({
      id: 's2',
      outcome: DECISION_ALLOW,
      verdict: VERDICT_REJECT,
    });
    expect(await decisions(id)).toEqual([{ id: 's2', verdict: VERDICT_REJECT }]);
    bea.close();
  });

  it('keeps a verdict final: no message reopens it, and a suggestion that comes back is finished with it (the undo rule)', async () => {
    const id = generateNoteId();
    const ana = await TestClient.connect(id);
    await ana.decide(VERDICT_ACCEPT, ['sBack']);
    // Whatever a page's undo or a stale replica brings back, the room answers
    // with the first verdict: the same one finishes it, the other is denied.
    const bea = await TestClient.connect(id);
    expect((await bea.decide(VERDICT_REJECT, ['sBack'])).results[0]).toEqual({
      id: 'sBack',
      outcome: DECISION_DENY,
      verdict: VERDICT_ACCEPT,
    });
    expect((await bea.decide(VERDICT_ACCEPT, ['sBack'])).results[0]!.outcome).toBe(DECISION_ALLOW);
    expect(await decisions(id)).toEqual([{ id: 'sBack', verdict: VERDICT_ACCEPT }]);
    ana.close();
    bea.close();
  });

  it('decides a batch per id, in one answer', async () => {
    const id = generateNoteId();
    const ana = await TestClient.connect(id);
    await ana.decide(VERDICT_REJECT, ['b']);
    const all = await ana.decide(VERDICT_ACCEPT, ['a', 'b', 'c']);
    expect(all.results).toEqual([
      { id: 'a', outcome: DECISION_ALLOW, verdict: VERDICT_ACCEPT },
      { id: 'b', outcome: DECISION_DENY, verdict: VERDICT_REJECT },
      { id: 'c', outcome: DECISION_ALLOW, verdict: VERDICT_ACCEPT },
    ]);
    ana.close();
  });

  it('keeps decisions across eviction, and forgets them with the note at expiry', async () => {
    const id = generateNoteId();
    const ana = await TestClient.connect(id);
    ana.type(0, 'kept');
    await ana.decide(VERDICT_ACCEPT, ['s3']);
    await evictDurableObject(stubFor(id));
    ana.close();
    const bea = await TestClient.connect(id);
    expect((await bea.decide(VERDICT_REJECT, ['s3'])).results[0]!.outcome).toBe(DECISION_DENY);
    bea.close();
    await bea.until(() => bea.closed !== null);
    await expect
      .poll(() =>
        runInDurableObject(stubFor(id), (_room: NoteRoom, state) => state.getWebSockets().length),
      )
      .toBe(0);
    expect(await runDurableObjectAlarm(stubFor(id))).toBe(true);
    expect(await decisions(id)).toEqual([]);
  });

  it('decides nothing for a socket the fence keeps out', async () => {
    const id = generateNoteId();
    const ana = await TestClient.connect(id);
    ana.type(0, 'note');
    const stale = await TestClient.connect(id, {
      handshake: freshHandshake({ generation: 'g1:elsewhere', material: true }),
      waitSync: false,
      prepare: (doc) => doc.get('text').insert(0, 'offline'),
    });
    await stale.until(() => stale.fences.length > 0);
    expect(stale.fences[0]!.verdict).toBe(FENCE_STALE);
    const answer = await stale.decide(VERDICT_ACCEPT, ['s4']);
    expect(answer.results).toEqual([
      { id: 's4', outcome: DECISION_REFUSED, verdict: VERDICT_ACCEPT },
    ]);
    expect(await decisions(id)).toEqual([]);
    // The id is still open to an admitted client.
    expect((await ana.decide(VERDICT_REJECT, ['s4'])).results[0]!.outcome).toBe(DECISION_ALLOW);
    ana.close();
    stale.close();
  });

  it('refuses new ids past the per-note limit, and still answers decided ones', async () => {
    const id = generateNoteId();
    const ana = await TestClient.connect(id);
    await ana.decide(VERDICT_ACCEPT, ['old']);
    await runInDurableObject(stubFor(id), (_room: NoteRoom, state) => {
      const sql = state.storage.sql;
      sql.exec(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
         INSERT INTO suggestion_decisions (id, verdict, decided_at) SELECT 'f' || i, 0, 0 FROM n`,
        MAX_NOTE_DECISIONS - 1,
      );
    });
    const answer = await ana.decide(VERDICT_ACCEPT, ['old', 'new']);
    expect(answer.results).toEqual([
      { id: 'old', outcome: DECISION_ALLOW, verdict: VERDICT_ACCEPT },
      { id: 'new', outcome: DECISION_REFUSED, verdict: VERDICT_ACCEPT },
    ]);
    ana.close();
  });

  it('closes a socket that sends a malformed decision, and keeps serving others', async () => {
    const id = generateNoteId();
    const cases = [
      rawDecide(7, ['s1']),
      rawDecide(VERDICT_ACCEPT, []),
      rawDecide(VERDICT_ACCEPT, ['has space']),
      rawDecide(VERDICT_ACCEPT, ['x'.repeat(65)]),
      rawDecide(VERDICT_ACCEPT, ['dup', 'dup']),
      rawDecide(
        VERDICT_ACCEPT,
        Array.from({ length: MAX_DECISION_IDS + 1 }, (_, i) => `i${i}`),
      ),
      new Uint8Array([MESSAGE_DECIDE, 1]),
    ];
    const other = await TestClient.connect(id);
    for (const frame of cases) {
      const bad = await TestClient.connect(id);
      bad.send(frame);
      await bad.until(() => bad.closed !== null);
      expect(bad.closed!.code).toBe(CLOSE_MALFORMED);
    }
    expect(await decisions(id)).toEqual([]);
    expect((await other.decide(VERDICT_ACCEPT, ['s1'])).results[0]!.outcome).toBe(DECISION_ALLOW);
    other.close();
  });
});
