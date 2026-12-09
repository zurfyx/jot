/**
 * NoteRoom's record of suggestion decisions (D39), in SQLite beside the note:
 * the first verdict for each suggestion id, and the log of granted decisions
 * by sequence number. The room imports no Lexical: it reads only the Yjs
 * items of the note (which suggestion ids its text carries, and the number of
 * the last decision applied to it), and orders decisions, so that every one
 * is computed by a page on a copy that holds every earlier one.
 */
import * as Y from '@y/y';

import {
  DECISION_GRACE_MS,
  type DecidedAnswer,
  type DecideRequest,
  decisionSeqOf,
  DECISIONS_SEQ_KEY,
  type DecisionResult,
  type LoggedDecision,
  MAX_NOTE_DECISIONS,
  MAX_PENDING_SENT,
  type Verdict,
} from '../shared/decisions';
import {
  DECIDE_DONE,
  DECIDE_PENDING,
  DECIDE_REFUSED,
  DECIDE_RETRY,
  DECISION_ALLOW,
  DECISION_DENY,
  DECISION_MISSING,
  DECISION_REFUSED,
  DECISIONS_ROOT,
} from '../shared/protocol';

export function ensureDecisionSchema(sql: SqlStorage): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS suggestion_decisions (
    id TEXT PRIMARY KEY,
    verdict INTEGER NOT NULL,
    decided_at INTEGER NOT NULL
  )`);
  sql.exec(`CREATE TABLE IF NOT EXISTS decision_log (
    seq INTEGER PRIMARY KEY,
    verdict INTEGER NOT NULL,
    ids TEXT NOT NULL,
    granted_at INTEGER NOT NULL
  )`);
}

/** The number of the last decision the note's document holds. */
export function appliedSeq(doc: Y.Doc): number {
  return decisionSeqOf(doc.get(DECISIONS_ROOT).getAttr(DECISIONS_SEQ_KEY));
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

function lastSeq(sql: SqlStorage): { seq: number; grantedAt: number } {
  const row = sql
    .exec<{ seq: number; granted_at: number }>(
      'SELECT seq, granted_at FROM decision_log ORDER BY seq DESC LIMIT 1',
    )
    .toArray()[0];
  return row === undefined ? { seq: 0, grantedAt: 0 } : { seq: row.seq, grantedAt: row.granted_at };
}

/** The granted decisions after `seq`, oldest first (at most MAX_PENDING_SENT). */
export function loggedAfter(sql: SqlStorage, seq: number): LoggedDecision[] {
  return sql
    .exec<{ seq: number; verdict: number; ids: string }>(
      'SELECT seq, verdict, ids FROM decision_log WHERE seq > ? ORDER BY seq LIMIT ?',
      seq,
      MAX_PENDING_SENT,
    )
    .toArray()
    .map((row) => ({
      seq: row.seq,
      verdict: row.verdict as Verdict,
      ids: JSON.parse(row.ids) as string[],
    }));
}

/**
 * Granted decisions the note still misses, once the newest is older than the
 * grace time (its page may have gone): for anyone to apply. Empty otherwise.
 */
export function overdue(
  sql: SqlStorage,
  doc: Y.Doc,
  now: number,
  graceMs = DECISION_GRACE_MS,
): LoggedDecision[] {
  ensureDecisionSchema(sql);
  const applied = appliedSeq(doc);
  const last = lastSeq(sql);
  if (applied >= last.seq || now - last.grantedAt < graceMs) {
    return [];
  }
  return loggedAfter(sql, applied);
}

/**
 * Decides one request against the note's state, in one transaction:
 *
 * - The note's document misses a granted decision: within the grace time the
 *   page it went to is still writing it (ask again); after it, the answer is
 *   the pending decisions, for this page to apply first.
 * - The page's copy misses the last decision (`seen` behind): ask again once
 *   it has arrived.
 * - Otherwise each id the note carries is decided: an id never decided records
 *   `verdict`, one decided the same way is allowed again (it finishes a
 *   suggestion that came back), the other verdict is denied; an id the note
 *   doesn't carry is missing and costs nothing. The ids allowed are logged
 *   under the next number, which the page records with the decision's effect.
 */
export function decide(
  storage: DurableObjectStorage,
  doc: Y.Doc,
  request: DecideRequest,
  now: number,
  graceMs = DECISION_GRACE_MS,
): DecidedAnswer {
  const sql = storage.sql;
  ensureDecisionSchema(sql);
  const base = { request: request.request, seq: 0, results: [], pending: [] };
  const applied = appliedSeq(doc);
  const last = lastSeq(sql);
  if (applied < last.seq) {
    if (now - last.grantedAt < graceMs) {
      return { ...base, status: DECIDE_RETRY };
    }
    return { ...base, status: DECIDE_PENDING, pending: loggedAfter(sql, applied) };
  }
  if (request.seen < last.seq) {
    return { ...base, status: DECIDE_RETRY };
  }
  if (request.ids.length === 0) {
    return { ...base, status: DECIDE_DONE };
  }
  const present = suggestionIdsIn(doc);
  return storage.transactionSync(() => {
    let count = sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM suggestion_decisions').one().n;
    const results: DecisionResult[] = [];
    const allowed: string[] = [];
    for (const id of request.ids) {
      const row = sql
        .exec<{ verdict: number }>('SELECT verdict FROM suggestion_decisions WHERE id = ?', id)
        .toArray()[0];
      if (!present.has(id)) {
        // Gone from the note: decided (its verdict says how) or removed.
        results.push({
          id,
          outcome: DECISION_MISSING,
          verdict: row === undefined ? request.verdict : (row.verdict as Verdict),
        });
        continue;
      }
      if (row !== undefined) {
        const held = row.verdict as Verdict;
        if (held === request.verdict) {
          allowed.push(id);
          results.push({ id, outcome: DECISION_ALLOW, verdict: held });
        } else {
          results.push({ id, outcome: DECISION_DENY, verdict: held });
        }
        continue;
      }
      if (count >= MAX_NOTE_DECISIONS) {
        results.push({ id, outcome: DECISION_REFUSED, verdict: request.verdict });
        continue;
      }
      sql.exec(
        'INSERT INTO suggestion_decisions (id, verdict, decided_at) VALUES (?, ?, ?)',
        id,
        request.verdict,
        now,
      );
      count++;
      allowed.push(id);
      results.push({ id, outcome: DECISION_ALLOW, verdict: request.verdict });
    }
    let seq = 0;
    if (allowed.length > 0) {
      seq = last.seq + 1;
      sql.exec(
        'INSERT INTO decision_log (seq, verdict, ids, granted_at) VALUES (?, ?, ?, ?)',
        seq,
        request.verdict,
        JSON.stringify(allowed),
        now,
      );
    }
    return { ...base, status: DECIDE_DONE, seq, results };
  });
}

/** Nothing decided, every id refused: a socket the fence keeps out, a stuck note, a flood. */
export function refusedAnswer(request: DecideRequest): DecidedAnswer {
  return {
    request: request.request,
    status: DECIDE_REFUSED,
    seq: 0,
    results: request.ids.map((id) => ({
      id,
      outcome: DECISION_REFUSED,
      verdict: request.verdict,
    })),
    pending: [],
  };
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

/** The decision log, for tests. */
export function readLog(sql: SqlStorage): LoggedDecision[] {
  ensureDecisionSchema(sql);
  return loggedAfter(sql, 0);
}
