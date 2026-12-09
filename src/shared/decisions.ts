/**
 * Suggestion decisions ordered by the note's room (D39): the wire forms of
 * MESSAGE_DECIDE and MESSAGE_DECIDED, the root that carries the sequence of
 * applied decisions, and the limits. Shared by the client and the Durable
 * Object; no Lexical and no Yjs here, so the room never imports Lexical.
 *
 * Every decision the room grants gets the next sequence number. A decision's
 * write into the note records that number in the `jot-decisions` root
 * (DECISIONS_ROOT, key `seq`), in the same Yjs transaction as its effect, so
 * the room and every page can tell which decisions a copy of the note holds.
 * The room grants decision n + 1 only to a page whose copy holds decision n
 * (`seen`), once the room's own copy holds it too: every decision is computed
 * on a state that holds every earlier one, so decisions apply in room order.
 */
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';

import {
  DECISION_ALLOW,
  DECISION_DENY,
  DECISION_MISSING,
  DECISION_REFUSED,
  DECIDE_DONE,
  DECIDE_PENDING,
  DECIDE_REFUSED,
  DECIDE_RETRY,
  MESSAGE_DECIDE,
  MESSAGE_DECIDED,
  VERDICT_ACCEPT,
  VERDICT_REJECT,
} from './protocol';

export type Verdict = typeof VERDICT_ACCEPT | typeof VERDICT_REJECT;
export type DecisionOutcome =
  typeof DECISION_ALLOW | typeof DECISION_DENY | typeof DECISION_REFUSED | typeof DECISION_MISSING;
export type DecideStatus =
  typeof DECIDE_DONE | typeof DECIDE_RETRY | typeof DECIDE_PENDING | typeof DECIDE_REFUSED;

/** The most ids one request may name: the client splits a longer Accept all. */
export const MAX_DECISION_IDS = 256;

/** The most decisions one note keeps; past it, new ids are refused (D16). */
export const MAX_NOTE_DECISIONS = 20_000;

/** The most decide requests one socket may send per minute (D16). */
export const MAX_DECIDES_PER_MINUTE = 60;

/**
 * How long a granted decision may be missing from the room's copy of the note
 * before the room hands it to whoever asks next, to apply it themselves (the
 * page it was granted to may have gone).
 */
export const DECISION_GRACE_MS = 4000;

/** The key of DECISIONS_ROOT that holds the last applied decision's number. */
export const DECISIONS_SEQ_KEY = 'seq';

/**
 * A suggestion id jot mints and the room records: 1 to 64 characters from a
 * URL-safe set (jot's own ids are `s` and 22 base64url characters).
 */
const SUGGESTION_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function isSuggestionId(value: unknown): value is string {
  return typeof value === 'string' && SUGGESTION_ID.test(value);
}

/** A decision's sequence number as a copy of the note records it (0: none). */
export function decisionSeqOf(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

export interface DecideRequest {
  /** The client's number for this request, echoed in the answer. */
  request: number;
  verdict: Verdict;
  /** The last decision the client's copy of the note holds (0: none). */
  seen: number;
  /** 0 to MAX_DECISION_IDS ids; none asks only for decisions still to apply. */
  ids: readonly string[];
}

export interface DecisionResult {
  id: string;
  outcome: DecisionOutcome;
  /** The verdict the room holds for the id: the first decided. */
  verdict: Verdict;
}

/** A granted decision, as the room logged it. */
export interface LoggedDecision {
  seq: number;
  verdict: Verdict;
  ids: readonly string[];
}

export interface DecidedAnswer {
  /** The request answered; 0 for decisions the room sends unasked (on connect). */
  request: number;
  status: DecideStatus;
  /** The number granted to this request's decision; 0 when none was. */
  seq: number;
  results: readonly DecisionResult[];
  /** Granted decisions the note doesn't hold yet, oldest first: apply them, then ask again. */
  pending: readonly LoggedDecision[];
}

export class MalformedDecision extends Error {}

function isVerdict(value: number): value is Verdict {
  return value === VERDICT_ACCEPT || value === VERDICT_REJECT;
}

function isOutcome(value: number): value is DecisionOutcome {
  return (
    value === DECISION_ALLOW ||
    value === DECISION_DENY ||
    value === DECISION_REFUSED ||
    value === DECISION_MISSING
  );
}

function isStatus(value: number): value is DecideStatus {
  return (
    value === DECIDE_DONE ||
    value === DECIDE_RETRY ||
    value === DECIDE_PENDING ||
    value === DECIDE_REFUSED
  );
}

function readIds(decoder: decoding.Decoder, min: number): string[] {
  const count = decoding.readVarUint(decoder);
  if (count < min || count > MAX_DECISION_IDS) {
    throw new MalformedDecision(`${count} ids`);
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < count; i++) {
    const id = decoding.readVarString(decoder);
    if (!isSuggestionId(id) || seen.has(id)) {
      throw new MalformedDecision('bad or repeated id');
    }
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function writeIds(encoder: encoding.Encoder, ids: readonly string[]): void {
  encoding.writeVarUint(encoder, ids.length);
  for (const id of ids) {
    encoding.writeVarString(encoder, id);
  }
}

/** The whole MESSAGE_DECIDE frame, type included. */
export function encodeDecide(request: DecideRequest): Uint8Array {
  if (request.ids.length > MAX_DECISION_IDS) {
    throw new RangeError(`at most ${MAX_DECISION_IDS} ids per request`);
  }
  for (const id of request.ids) {
    if (!isSuggestionId(id)) {
      throw new RangeError(`not a suggestion id: ${id}`);
    }
  }
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_DECIDE);
  encoding.writeVarUint(encoder, request.request);
  encoding.writeVarUint(encoder, request.verdict);
  encoding.writeVarUint(encoder, request.seen);
  writeIds(encoder, request.ids);
  return encoding.toUint8Array(encoder);
}

/**
 * Reads a MESSAGE_DECIDE body (after its type). Throws MalformedDecision on
 * anything outside the protocol: an unknown verdict, too many ids, an id that
 * isn't one, or a repeated id.
 */
export function readDecide(decoder: decoding.Decoder): DecideRequest {
  try {
    const request = decoding.readVarUint(decoder);
    const verdict = decoding.readVarUint(decoder);
    if (!isVerdict(verdict)) {
      throw new MalformedDecision(`unknown verdict ${verdict}`);
    }
    const seen = decoding.readVarUint(decoder);
    const ids = readIds(decoder, 0);
    return { request, verdict, seen, ids };
  } catch (error) {
    if (error instanceof MalformedDecision) {
      throw error;
    }
    throw new MalformedDecision(String(error));
  }
}

/** The whole MESSAGE_DECIDED frame, type included. */
export function encodeDecided(answer: DecidedAnswer): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_DECIDED);
  encoding.writeVarUint(encoder, answer.request);
  encoding.writeVarUint(encoder, answer.status);
  encoding.writeVarUint(encoder, answer.seq);
  encoding.writeVarUint(encoder, answer.results.length);
  for (const result of answer.results) {
    encoding.writeVarString(encoder, result.id);
    encoding.writeVarUint(encoder, result.outcome);
    encoding.writeVarUint(encoder, result.verdict);
  }
  encoding.writeVarUint(encoder, answer.pending.length);
  for (const entry of answer.pending) {
    encoding.writeVarUint(encoder, entry.seq);
    encoding.writeVarUint(encoder, entry.verdict);
    writeIds(encoder, entry.ids);
  }
  return encoding.toUint8Array(encoder);
}

/** The most pending decisions one answer carries (the oldest first). */
export const MAX_PENDING_SENT = 32;

/** Reads a MESSAGE_DECIDED body (after its type). */
export function readDecided(decoder: decoding.Decoder): DecidedAnswer {
  const request = decoding.readVarUint(decoder);
  const status = decoding.readVarUint(decoder);
  if (!isStatus(status)) {
    throw new MalformedDecision(`unknown status ${status}`);
  }
  const seq = decoding.readVarUint(decoder);
  const count = decoding.readVarUint(decoder);
  if (count > MAX_DECISION_IDS) {
    throw new MalformedDecision(`${count} results`);
  }
  const results: DecisionResult[] = [];
  for (let i = 0; i < count; i++) {
    const id = decoding.readVarString(decoder);
    const outcome = decoding.readVarUint(decoder);
    const verdict = decoding.readVarUint(decoder);
    if (!isOutcome(outcome) || !isVerdict(verdict)) {
      throw new MalformedDecision('bad result');
    }
    results.push({ id, outcome, verdict });
  }
  const pendingCount = decoding.readVarUint(decoder);
  if (pendingCount > MAX_PENDING_SENT) {
    throw new MalformedDecision(`${pendingCount} pending`);
  }
  const pending: LoggedDecision[] = [];
  for (let i = 0; i < pendingCount; i++) {
    const entrySeq = decoding.readVarUint(decoder);
    const verdict = decoding.readVarUint(decoder);
    if (!isVerdict(verdict)) {
      throw new MalformedDecision('bad pending verdict');
    }
    pending.push({ seq: entrySeq, verdict, ids: readIds(decoder, 1) });
  }
  return { request, status, seq, results, pending };
}
