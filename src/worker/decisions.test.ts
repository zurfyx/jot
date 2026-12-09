import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { $addMarkID, SuggestedDeletionExtension, SuggestedInsertionExtension } from '@lexical/mark';
import { seedYState } from '@lexical/y/headless';
import * as Y from '@y/y';
import {
  $createParagraphNode,
  $createRangeSelection,
  $createTextNode,
  $getRoot,
  type TextNode,
} from 'lexical';
import * as encoding from 'lib0/encoding';
import { describe, expect, it } from 'vitest';

import { MAX_DECIDES_PER_MINUTE, MAX_DECISION_IDS, MAX_NOTE_DECISIONS } from '../shared/decisions';
import { generateNoteId } from '../shared/ids';
import { jotNodesExtension } from '../shared/nodes';
import {
  CLOSE_MALFORMED,
  DECIDE_DONE,
  DECIDE_PENDING,
  DECIDE_REFUSED,
  DECIDE_RETRY,
  DECISION_ALLOW,
  DECISION_DENY,
  DECISION_MISSING,
  DECISION_REFUSED,
  FENCE_STALE,
  MESSAGE_DECIDE,
  MESSAGE_DECIDED,
  VERDICT_ACCEPT,
  VERDICT_REJECT,
} from '../shared/protocol';
import { SCHEMA_VERSION } from '../shared/schema';
import { readDecisions, readLog } from './decisions';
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

function log(id: string) {
  return runInDurableObject(stubFor(id), (_room: NoteRoom, state) => readLog(state.storage.sql));
}

function graceOf(id: string, decisionGraceMs: number) {
  return runInDurableObject(stubFor(id), (room: NoteRoom) =>
    room.testSettings({ decisionGraceMs }),
  );
}

/**
 * A note whose text carries `ids` as suggestions, each a word of its own (the
 * first half insertions, the rest deletions), as jot's editor stores it.
 */
function noteWith(ids: readonly string[]): Uint8Array {
  return seedYState(
    { extensions: [jotNodesExtension], schemaVersion: SCHEMA_VERSION, onWarn: null },
    () => {
      const words = ids.map((id) => `${id} `).join('');
      const text = $createTextNode(words);
      $getRoot().append($createParagraphNode().append(text));
      let at = 0;
      ids.forEach((id, i) => {
        const node = $getRoot()
          .getAllTextNodes()
          .find((n) => n.getTextContent().includes(`${id} `)) as TextNode;
        const start = node.getTextContent().indexOf(`${id} `);
        const selection = $createRangeSelection();
        selection.anchor.set(node.getKey(), start, 'text');
        selection.focus.set(node.getKey(), start + id.length, 'text');
        $addMarkID(
          i % 2 === 0 ? SuggestedInsertionExtension : SuggestedDeletionExtension,
          id,
          selection,
        );
        at += id.length + 1;
      });
      void at;
    },
  );
}

/** Two clients on a note that carries `ids`. */
async function noteOf(ids: readonly string[]) {
  const id = generateNoteId();
  const ana = await TestClient.connect(id);
  Y.applyUpdate(ana.doc, noteWith(ids));
  const bea = await TestClient.connect(id);
  await bea.until(() => bea.doc.get('lexical-y').length > 0);
  return { id, ana, bea };
}

/** A raw MESSAGE_DECIDE frame, for malformed cases. */
function rawDecide(verdict: number, ids: string[], request = 1, seen = 0): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_DECIDE);
  encoding.writeVarUint(encoder, request);
  encoding.writeVarUint(encoder, verdict);
  encoding.writeVarUint(encoder, seen);
  encoding.writeVarUint(encoder, ids.length);
  for (const id of ids) {
    encoding.writeVarString(encoder, id);
  }
  return encoding.toUint8Array(encoder);
}

describe('suggestion decisions (D39)', () => {
  it('allows the first verdict under the next number, denies the other one, and records it', async () => {
    const { id, ana, bea } = await noteOf(['s1']);
    const first = await ana.decide(VERDICT_ACCEPT, ['s1']);
    expect(first).toMatchObject({ status: DECIDE_DONE, seq: 1 });
    expect(first.results).toEqual([{ id: 's1', outcome: DECISION_ALLOW, verdict: VERDICT_ACCEPT }]);
    // Ana writes the decision with its number (as a page does).
    ana.markApplied(1);
    await bea.until(() => bea.seq === 1);
    const second = await bea.decide(VERDICT_REJECT, ['s1']);
    expect(second.status).toBe(DECIDE_DONE);
    expect(second.seq).toBe(0);
    expect(second.results).toEqual([{ id: 's1', outcome: DECISION_DENY, verdict: VERDICT_ACCEPT }]);
    expect(await decisions(id)).toEqual([{ id: 's1', verdict: VERDICT_ACCEPT }]);
    expect(await log(id)).toEqual([{ seq: 1, verdict: VERDICT_ACCEPT, ids: ['s1'] }]);
    // Only the sender hears its answer.
    expect(ana.decided).toHaveLength(1);
    expect(bea.decided).toHaveLength(1);
    ana.close();
    bea.close();
  });

  it('orders decisions: a copy that misses the last decision is told to ask again, then decides on top of it', async () => {
    // Overlapping suggestions: whatever they are, the second is granted only
    // to a copy that holds the first, so it is computed on top of it.
    const { id, ana, bea } = await noteOf(['s1', 's2']);
    expect((await ana.decide(VERDICT_ACCEPT, ['s1'])).seq).toBe(1);
    // Bea's copy doesn't hold decision 1, nor does the room's yet.
    const early = await bea.decide(VERDICT_ACCEPT, ['s2']);
    expect(early.status).toBe(DECIDE_RETRY);
    expect(await decisions(id)).toEqual([{ id: 's1', verdict: VERDICT_ACCEPT }]);
    ana.markApplied(1);
    // The room holds it; Bea, presenting the copy she had, still waits.
    await ana.until(() => true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await bea.decide(VERDICT_ACCEPT, ['s2'], 0)).status).toBe(DECIDE_RETRY);
    await bea.until(() => bea.seq === 1);
    const granted = await bea.decide(VERDICT_ACCEPT, ['s2']);
    expect(granted).toMatchObject({ status: DECIDE_DONE, seq: 2 });
    expect(await log(id)).toEqual([
      { seq: 1, verdict: VERDICT_ACCEPT, ids: ['s1'] },
      { seq: 2, verdict: VERDICT_ACCEPT, ids: ['s2'] },
    ]);
    ana.close();
    bea.close();
  });

  it('orders two decisions sent at once: one is granted, the other asks again', async () => {
    const { ana, bea } = await noteOf(['race']);
    const [a, b] = await Promise.all([
      ana.decide(VERDICT_ACCEPT, ['race']),
      bea.decide(VERDICT_REJECT, ['race']),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual([DECIDE_DONE, DECIDE_RETRY]);
    ana.close();
    bea.close();
  });

  it('hands a granted decision nobody wrote to whoever asks after the grace time, and on connect', async () => {
    const { id, ana, bea } = await noteOf(['s1', 's2']);
    await graceOf(id, 0);
    expect((await ana.decide(VERDICT_REJECT, ['s1'])).seq).toBe(1);
    // Ana's page goes before writing it.
    ana.close();
    const answer = await bea.decide(VERDICT_ACCEPT, ['s2']);
    expect(answer.status).toBe(DECIDE_PENDING);
    expect(answer.pending).toEqual([{ seq: 1, verdict: VERDICT_REJECT, ids: ['s1'] }]);
    // A page connecting now is told too, unasked.
    const cleo = await TestClient.connect(id);
    await cleo.until(() => cleo.decided.length > 0);
    expect(cleo.decided[0]).toMatchObject({ request: 0, status: DECIDE_PENDING });
    expect(cleo.decided[0]!.pending).toEqual([{ seq: 1, verdict: VERDICT_REJECT, ids: ['s1'] }]);
    // Bea applies it, then decides on top.
    bea.markApplied(1);
    await bea.until(() => bea.seq === 1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect((await bea.decide(VERDICT_ACCEPT, ['s2'])).seq).toBe(2);
    bea.close();
    cleo.close();
  });

  it('keeps a verdict final: the same verdict finishes a suggestion that comes back, the other is denied', async () => {
    const { id, ana, bea } = await noteOf(['sBack']);
    await ana.decide(VERDICT_ACCEPT, ['sBack']);
    ana.markApplied(1);
    await bea.until(() => bea.seq === 1);
    expect((await bea.decide(VERDICT_REJECT, ['sBack'])).results[0]).toEqual({
      id: 'sBack',
      outcome: DECISION_DENY,
      verdict: VERDICT_ACCEPT,
    });
    const again = await bea.decide(VERDICT_ACCEPT, ['sBack']);
    expect(again).toMatchObject({ status: DECIDE_DONE, seq: 2 });
    expect(again.results[0]!.outcome).toBe(DECISION_ALLOW);
    expect(await decisions(id)).toEqual([{ id: 'sBack', verdict: VERDICT_ACCEPT }]);
    ana.close();
    bea.close();
  });

  it('decides a batch per id; an id the note does not carry is missing and costs nothing', async () => {
    const { id, ana } = await noteOf(['a', 'b', 'c']);
    await ana.decide(VERDICT_REJECT, ['b']);
    ana.markApplied(1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const all = await ana.decide(VERDICT_ACCEPT, ['a', 'b', 'c', 'nope']);
    expect(all.results).toEqual([
      { id: 'a', outcome: DECISION_ALLOW, verdict: VERDICT_ACCEPT },
      { id: 'b', outcome: DECISION_DENY, verdict: VERDICT_REJECT },
      { id: 'c', outcome: DECISION_ALLOW, verdict: VERDICT_ACCEPT },
      { id: 'nope', outcome: DECISION_MISSING, verdict: VERDICT_ACCEPT },
    ]);
    expect((await decisions(id)).map((d) => d.id)).toEqual(['a', 'b', 'c']);
    ana.close();
  });

  it('answers a query with no ids, and decides on a hibernated socket after eviction', async () => {
    const { id, ana } = await noteOf(['s3']);
    expect((await ana.decide(VERDICT_ACCEPT, [])).status).toBe(DECIDE_DONE);
    await evictDurableObject(stubFor(id));
    // The same socket, never reconnected.
    expect((await ana.decide(VERDICT_ACCEPT, ['s3'])).seq).toBe(1);
    ana.markApplied(1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await evictDurableObject(stubFor(id));
    const bea = await TestClient.connect(id);
    expect((await bea.decide(VERDICT_REJECT, ['s3'])).results[0]!.outcome).toBe(DECISION_DENY);
    ana.close();
    bea.close();
  });

  it('forgets decisions with the note at expiry', async () => {
    const { id, ana, bea } = await noteOf(['s4']);
    await ana.decide(VERDICT_ACCEPT, ['s4']);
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
    expect(await log(id)).toEqual([]);
  });

  it('decides nothing for a socket the fence keeps out', async () => {
    const { id, ana } = await noteOf(['s5']);
    const stale = await TestClient.connect(id, {
      handshake: freshHandshake({ generation: 'g1:elsewhere', material: true }),
      waitSync: false,
      prepare: (doc) => doc.get('text').insert(0, 'offline'),
    });
    await stale.until(() => stale.fences.length > 0);
    expect(stale.fences[0]!.verdict).toBe(FENCE_STALE);
    const answer = await stale.decide(VERDICT_ACCEPT, ['s5'], 0);
    expect(answer.status).toBe(DECIDE_REFUSED);
    expect(answer.results).toEqual([
      { id: 's5', outcome: DECISION_REFUSED, verdict: VERDICT_ACCEPT },
    ]);
    expect(await decisions(id)).toEqual([]);
    expect((await ana.decide(VERDICT_REJECT, ['s5'])).results[0]!.outcome).toBe(DECISION_ALLOW);
    ana.close();
    stale.close();
  });

  it('refuses a socket past its rate, and new ids past the per-note limit', async () => {
    const { id, ana, bea } = await noteOf(['old', 'new']);
    for (let i = 0; i < MAX_DECIDES_PER_MINUTE; i++) {
      expect((await bea.decide(VERDICT_ACCEPT, [])).status).toBe(DECIDE_DONE);
    }
    expect((await bea.decide(VERDICT_ACCEPT, ['old'])).status).toBe(DECIDE_REFUSED);
    await ana.decide(VERDICT_ACCEPT, ['old']);
    ana.markApplied(1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await runInDurableObject(stubFor(id), (_room: NoteRoom, state) => {
      state.storage.sql.exec(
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
    bea.close();
  });

  it('closes a socket that sends a malformed decision, and keeps serving others', async () => {
    const id = generateNoteId();
    const cases = [
      rawDecide(7, ['s1']),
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
    expect((await other.decide(VERDICT_ACCEPT, [])).status).toBe(DECIDE_DONE);
    expect(MESSAGE_DECIDED).toBe(67);
    other.close();
  });
});
