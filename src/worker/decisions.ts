/**
 * NoteRoom's record of suggestion decisions (D39), in SQLite beside the note:
 * the verdict for each decided suggestion id and the note's decision number.
 * The room commits a decision a page computed: it imports no Lexical and never
 * reads the update's meaning; it reads only which suggestion ids the note's
 * Yjs items carry, to record verdicts for those alone.
 */
import * as Y from '@y/y';

import {
  type DecidedAnswer,
  type DecideRequest,
  type HeldVerdict,
  MAX_NOTE_DECISIONS,
  type Verdict,
} from '../shared/decisions';
import {
  DECIDED_ALLOWED,
  DECIDED_DENIED,
  DECIDED_REFUSED,
  DECIDED_STALE,
} from '../shared/protocol';

export function ensureDecisionSchema(sql: SqlStorage): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS suggestion_decisions (
    id TEXT PRIMARY KEY,
    verdict INTEGER NOT NULL,
    decided_at INTEGER NOT NULL
  )`);
  sql.exec(`CREATE TABLE IF NOT EXISTS decision_seq (
    id INTEGER PRIMARY KEY CHECK (id = 0),
    seq INTEGER NOT NULL
  )`);
}

/** The number of the note's last committed decision (0: none). */
export function decisionSeq(sql: SqlStorage): number {
  ensureDecisionSchema(sql);
  return (
    sql.exec<{ seq: number }>('SELECT seq FROM decision_seq WHERE id = 0').toArray()[0]?.seq ?? 0
  );
}

/**
 * The NodeState keys `@lexical/y` stores a suggestion id under on text (a
 * member of the set-valued `suggestedInsertionIds` or `suggestedDeletionIds`:
 * the state's key, U+001F, the id; layout 4).
 */
const SUGGESTION_KEYS = ['s:suggestedInsertionIds\u001f', 's:suggestedDeletionIds\u001f'];

/** Every suggestion id a live item of the note's text carries. */
export function suggestionIdsIn(doc: Y.Doc, root = 'lexical-y'): Set<string> {
  const ids = new Set<string>();
  const walk = (node: Y.Node) => {
    for (let it = node._start; it !== null; it = it.right) {
      if (it.deleted) {
        continue;
      }
      if (it.content instanceof Y.ContentFormat) {
        const key = it.content.key;
        for (const prefix of SUGGESTION_KEYS) {
          if (key.startsWith(prefix) && key.charAt(prefix.length) !== '\u001f') {
            ids.add(key.slice(prefix.length));
          }
        }
      } else if (it.content instanceof Y.ContentType) {
        walk(it.content.type as Y.Node);
      }
    }
  };
  walk(doc.get(root));
  return ids;
}

/**
 * What the room answers before it would commit: denied, stale, refused, or
 * null (go ahead). Only ids the note carries as suggestions count toward the
 * note's limit (and get recorded).
 */
export function check(
  sql: SqlStorage,
  request: DecideRequest,
  carried: ReadonlySet<string>,
): DecidedAnswer | null {
  const seq = decisionSeq(sql);
  const answer = (status: DecidedAnswer['status'], held: HeldVerdict[] = []): DecidedAnswer => ({
    request: request.request,
    status,
    seq,
    held,
  });
  const held: HeldVerdict[] = [];
  let fresh = 0;
  for (const id of request.ids) {
    const row = sql
      .exec<{ verdict: number }>('SELECT verdict FROM suggestion_decisions WHERE id = ?', id)
      .toArray()[0];
    if (row === undefined) {
      if (carried.has(id)) {
        fresh++;
      }
    } else if (row.verdict !== request.verdict) {
      held.push({ id, verdict: row.verdict as Verdict });
    }
  }
  if (held.length > 0) {
    return answer(DECIDED_DENIED, held);
  }
  if (request.base !== seq) {
    return answer(DECIDED_STALE);
  }
  const count = sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM suggestion_decisions').one().n;
  if (count + fresh > MAX_NOTE_DECISIONS) {
    return answer(DECIDED_REFUSED);
  }
  return null;
}

/**
 * Records a checked decision's verdicts, for the ids the note carries as
 * suggestions, and takes the next number; call it in the transaction that
 * stores the update's effect. The same verdict again (a suggestion that came
 * back) keeps its first record.
 */
export function record(
  sql: SqlStorage,
  request: DecideRequest,
  carried: ReadonlySet<string>,
  now: number,
): number {
  for (const id of request.ids.filter((id) => carried.has(id))) {
    sql.exec(
      'INSERT INTO suggestion_decisions (id, verdict, decided_at) VALUES (?, ?, ?) ON CONFLICT (id) DO NOTHING',
      id,
      request.verdict,
      now,
    );
  }
  const seq = decisionSeq(sql) + 1;
  sql.exec(
    'INSERT INTO decision_seq (id, seq) VALUES (0, ?) ON CONFLICT (id) DO UPDATE SET seq = excluded.seq',
    seq,
  );
  return seq;
}

export function allowedAnswer(request: DecideRequest, seq: number): DecidedAnswer {
  return { request: request.request, status: DECIDED_ALLOWED, seq, held: [] };
}

export function staleAnswer(request: DecideRequest, seq: number): DecidedAnswer {
  return { request: request.request, status: DECIDED_STALE, seq, held: [] };
}

export function refusedAnswer(request: DecideRequest, seq: number): DecidedAnswer {
  return { request: request.request, status: DECIDED_REFUSED, seq, held: [] };
}

/** Every recorded decision, for tests. */
export function readDecisions(sql: SqlStorage): { id: string; verdict: number }[] {
  ensureDecisionSchema(sql);
  return sql
    .exec<{ id: string; verdict: number }>(
      'SELECT id, verdict FROM suggestion_decisions ORDER BY id',
    )
    .toArray();
}
