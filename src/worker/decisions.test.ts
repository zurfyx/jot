import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as encoding from 'lib0/encoding';
import { describe, expect, it } from 'vitest';

import {
  MAX_DECISIONS_PER_MINUTE,
  MAX_DECISION_IDS,
  MAX_NOTE_DECISIONS,
} from '../shared/decisions';
import { generateNoteId } from '../shared/ids';
import {
  CLOSE_MALFORMED,
  DECIDED_ALLOWED,
  DECIDED_DENIED,
  DECIDED_REFUSED,
  DECIDED_SEQ,
  DECIDED_STALE,
  FENCE_STALE,
  MESSAGE_DECIDE,
  VERDICT_ACCEPT,
  VERDICT_REJECT,
} from '../shared/protocol';
import { decisionSeq, readDecisions } from './decisions';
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

function seqOf(id: string) {
  return runInDurableObject(stubFor(id), (_room: NoteRoom, state) =>
    decisionSeq(state.storage.sql),
  );
}

/** Two clients on a fresh note, each told the note's decision number. */
async function noteOf() {
  const id = generateNoteId();
  const ana = await TestClient.connect(id);
  const bea = await TestClient.connect(id);
  await ana.until(() => ana.decided.some((a) => a.status === DECIDED_SEQ));
  await bea.until(() => bea.decided.some((a) => a.status === DECIDED_SEQ));
  return { id, ana, bea };
}

/** A raw MESSAGE_DECIDE frame, for malformed cases. */
function rawDecide(verdict: number, ids: string[], update = new Uint8Array([0, 0])): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_DECIDE);
  encoding.writeVarUint(encoder, 1);
  encoding.writeVarUint(encoder, verdict);
  encoding.writeVarUint(encoder, 0);
  encoding.writeVarUint(encoder, ids.length);
  for (const id of ids) {
    encoding.writeVarString(encoder, id);
  }
  encoding.writeVarUint8Array(encoder, update);
  return encoding.toUint8Array(encoder);
}

describe('suggestion decisions (D39)', () => {
  it('commits a decision: applies its update for everyone, records the verdict, and announces the number', async () => {
    const { id, ana, bea } = await noteOf();
    expect(ana.seq).toBe(0);
    const answer = await ana.decide(VERDICT_ACCEPT, ['s1'], { update: ana.updateFor('kept ') });
    expect(answer).toEqual({ request: answer.request, status: DECIDED_ALLOWED, seq: 1, held: [] });
    // The update reaches both, the number after it.
    for (const client of [ana, bea]) {
      await client.until(() => client.seq === 1);
      expect(client.text).toBe('kept ');
    }
    expect(await decisions(id)).toEqual([{ id: 's1', verdict: VERDICT_ACCEPT }]);
    expect(await seqOf(id)).toBe(1);
    ana.close();
    bea.close();
  });

  it('denies the other verdict, with the verdict held, and commits nothing', async () => {
    const { id, ana, bea } = await noteOf();
    await ana.decide(VERDICT_ACCEPT, ['s1']);
    await bea.until(() => bea.seq === 1);
    const textBefore = bea.text;
    const denied = await bea.decide(VERDICT_REJECT, ['s1', 's2'], { update: bea.updateFor('no ') });
    expect(denied).toMatchObject({
      status: DECIDED_DENIED,
      seq: 1,
      held: [{ id: 's1', verdict: VERDICT_ACCEPT }],
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(bea.text).toBe(textBefore);
    expect(await decisions(id)).toEqual([{ id: 's1', verdict: VERDICT_ACCEPT }]);
    ana.close();
    bea.close();
  });

  it('answers a decision computed on a stale copy with the number to catch up to, and commits it once based on it', async () => {
    const { id, ana, bea } = await noteOf();
    // Both compute on decision 0; Ana's commits first.
    const anaUpdate = ana.updateFor('a');
    const beaUpdate = bea.updateFor('b');
    expect((await ana.decide(VERDICT_ACCEPT, ['s1'], { base: 0, update: anaUpdate })).seq).toBe(1);
    const stale = await bea.decide(VERDICT_ACCEPT, ['s2'], { base: 0, update: beaUpdate });
    expect(stale).toMatchObject({ status: DECIDED_STALE, seq: 1 });
    expect(bea.text).toBe('a');
    // Caught up, Bea computes again on top of decision 1.
    await bea.until(() => bea.seq === 1);
    const granted = await bea.decide(VERDICT_ACCEPT, ['s2']);
    expect(granted).toMatchObject({ status: DECIDED_ALLOWED, seq: 2 });
    await ana.until(() => ana.seq === 2);
    expect(ana.text).toBe('xa');
    expect((await decisions(id)).map((d) => d.id)).toEqual(['s1', 's2']);
    ana.close();
    bea.close();
  });

  it('commits one of two decisions sent at once: the other is denied (one id) or stale (two ids)', async () => {
    const { ana, bea } = await noteOf();
    const [a, b] = await Promise.all([
      ana.decide(VERDICT_ACCEPT, ['race']),
      bea.decide(VERDICT_REJECT, ['race']),
    ]);
    expect([a.status, b.status].sort()).toEqual([DECIDED_ALLOWED, DECIDED_DENIED]);
    await ana.until(() => ana.seq === 1);
    await bea.until(() => bea.seq === 1);
    const [c, d] = await Promise.all([
      ana.decide(VERDICT_ACCEPT, ['one']),
      bea.decide(VERDICT_REJECT, ['two']),
    ]);
    expect([c.status, d.status].sort()).toEqual([DECIDED_ALLOWED, DECIDED_STALE]);
    ana.close();
    bea.close();
  });

  it('commits the same verdict again (a suggestion that came back), keeping the first record', async () => {
    const { id, ana } = await noteOf();
    await ana.decide(VERDICT_REJECT, ['sBack']);
    await ana.until(() => ana.seq === 1);
    expect((await ana.decide(VERDICT_REJECT, ['sBack'])).seq).toBe(2);
    expect(await decisions(id)).toEqual([{ id: 'sBack', verdict: VERDICT_REJECT }]);
    ana.close();
  });

  it('stores the effect, the verdict and the number together, and tells a page that connects after a reload', async () => {
    const { id, ana } = await noteOf();
    await ana.decide(VERDICT_ACCEPT, ['s3'], { update: ana.updateFor('stored') });
    ana.close();
    await ana.until(() => ana.closed !== null);
    await evictDurableObject(stubFor(id), { webSockets: 'close' }).catch(() => {});
    const bea = await TestClient.connect(id);
    await bea.until(() => bea.decided.some((a) => a.status === DECIDED_SEQ));
    expect(bea.text).toBe('stored');
    expect(bea.seq).toBe(1);
    bea.close();
  });

  it('decides on a hibernated socket after eviction', async () => {
    const { id, ana } = await noteOf();
    await evictDurableObject(stubFor(id));
    expect((await ana.decide(VERDICT_ACCEPT, ['s4'])).status).toBe(DECIDED_ALLOWED);
    ana.close();
  });

  it('forgets decisions with the note at expiry', async () => {
    const { id, ana, bea } = await noteOf();
    await ana.decide(VERDICT_ACCEPT, ['s5']);
    ana.close();
    bea.close();
    await bea.until(() => bea.closed !== null);
    await expect
      .poll(() =>
        runInDurableObject(stubFor(id), (_room: NoteRoom, state) => state.getWebSockets().length),
      )
      .toBe(0);
    expect(await runDurableObjectAlarm(stubFor(id))).toBe(true);
    expect(await decisions(id)).toEqual([]);
    expect(await seqOf(id)).toBe(0);
  });

  it('commits nothing for a socket the fence keeps out', async () => {
    const { id, ana } = await noteOf();
    const stale = await TestClient.connect(id, {
      handshake: freshHandshake({ generation: 'g1:elsewhere', material: true }),
      waitSync: false,
      prepare: (doc) => doc.get('text').insert(0, 'offline'),
    });
    await stale.until(() => stale.fences.length > 0);
    expect(stale.fences[0]!.verdict).toBe(FENCE_STALE);
    expect((await stale.decide(VERDICT_ACCEPT, ['s6'], { base: 0 })).status).toBe(DECIDED_REFUSED);
    expect(await decisions(id)).toEqual([]);
    expect((await ana.decide(VERDICT_REJECT, ['s6'])).status).toBe(DECIDED_ALLOWED);
    ana.close();
    stale.close();
  });

  it('limits commits per socket, never stale requests, and new ids per note', async () => {
    const { id, ana, bea } = await noteOf();
    // Stale requests cost nothing.
    for (let i = 0; i < MAX_DECISIONS_PER_MINUTE + 5; i++) {
      expect((await bea.decide(VERDICT_ACCEPT, ['x'], { base: 99 })).status).toBe(DECIDED_STALE);
    }
    for (let i = 0; i < MAX_DECISIONS_PER_MINUTE; i++) {
      const seq = ana.seq;
      expect((await ana.decide(VERDICT_ACCEPT, [`n${i}`])).status).toBe(DECIDED_ALLOWED);
      await ana.until(() => ana.seq === seq + 1);
    }
    expect((await ana.decide(VERDICT_ACCEPT, ['over'])).status).toBe(DECIDED_REFUSED);
    // Bea's own rate is untouched; the note's limit refuses new ids.
    await bea.until(() => bea.seq === MAX_DECISIONS_PER_MINUTE);
    await runInDurableObject(stubFor(id), (_room: NoteRoom, state) => {
      state.storage.sql.exec(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
         INSERT INTO suggestion_decisions (id, verdict, decided_at) SELECT 'f' || i, 0, 0 FROM n`,
        MAX_NOTE_DECISIONS - MAX_DECISIONS_PER_MINUTE,
      );
    });
    expect((await bea.decide(VERDICT_ACCEPT, ['new'])).status).toBe(DECIDED_REFUSED);
    // An id already decided the same way is no new id.
    expect((await bea.decide(VERDICT_ACCEPT, ['n0'])).status).toBe(DECIDED_ALLOWED);
    ana.close();
    bea.close();
  });

  it('closes a socket that sends a malformed decision, and keeps serving others', async () => {
    const id = generateNoteId();
    const cases = [
      rawDecide(7, ['s1']),
      rawDecide(VERDICT_ACCEPT, ['has space']),
      rawDecide(VERDICT_ACCEPT, ['x'.repeat(65)]),
      rawDecide(VERDICT_ACCEPT, ['dup', 'dup']),
      rawDecide(VERDICT_ACCEPT, []),
      rawDecide(
        VERDICT_ACCEPT,
        Array.from({ length: MAX_DECISION_IDS + 1 }, (_, i) => `i${i}`),
      ),
      rawDecide(VERDICT_ACCEPT, ['s1'], new Uint8Array()),
      rawDecide(VERDICT_ACCEPT, ['s1'], new Uint8Array([255, 255, 255])),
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
    expect((await other.decide(VERDICT_ACCEPT, ['ok'])).status).toBe(DECIDED_ALLOWED);
    other.close();
  });
});
