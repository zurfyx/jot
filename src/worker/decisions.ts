/**
 * NoteRoom's record of suggestion decisions (D39): the first verdict for each
 * suggestion id, in SQLite beside the note. The room imports no Lexical: it
 * never looks inside the note for the suggestion, it only orders decisions,
 * so two people deciding one suggestion differently can't both apply theirs
 * (which would delete both texts of a replacement).
 */
import { type DecisionResult, MAX_NOTE_DECISIONS, type Verdict } from '../shared/decisions';
import { DECISION_ALLOW, DECISION_DENY, DECISION_REFUSED } from '../shared/protocol';

export function ensureDecisionSchema(sql: SqlStorage): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS suggestion_decisions (
    id TEXT PRIMARY KEY,
    verdict INTEGER NOT NULL,
    decided_at INTEGER NOT NULL
  )`);
}

/**
 * Decides `ids` with `verdict`, in one transaction: an id decided before keeps
 * its first verdict, and the answer allows the same verdict again (applying it
 * twice changes nothing, and it lets anyone finish a decision whose client went
 * away before applying it) and denies the other; an id never decided records
 * `verdict` and is allowed, unless the note already keeps MAX_NOTE_DECISIONS.
 */
export function decide(
  storage: DurableObjectStorage,
  verdict: Verdict,
  ids: readonly string[],
  now: number,
): DecisionResult[] {
  const sql = storage.sql;
  ensureDecisionSchema(sql);
  return storage.transactionSync(() => {
    let count = sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM suggestion_decisions').one().n;
    const results: DecisionResult[] = [];
    for (const id of ids) {
      const row = sql
        .exec<{ verdict: number }>('SELECT verdict FROM suggestion_decisions WHERE id = ?', id)
        .toArray()[0];
      if (row !== undefined) {
        const held = row.verdict as Verdict;
        results.push({
          id,
          outcome: held === verdict ? DECISION_ALLOW : DECISION_DENY,
          verdict: held,
        });
        continue;
      }
      if (count >= MAX_NOTE_DECISIONS) {
        results.push({ id, outcome: DECISION_REFUSED, verdict });
        continue;
      }
      sql.exec(
        'INSERT INTO suggestion_decisions (id, verdict, decided_at) VALUES (?, ?, ?)',
        id,
        verdict,
        now,
      );
      count++;
      results.push({ id, outcome: DECISION_ALLOW, verdict });
    }
    return results;
  });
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
