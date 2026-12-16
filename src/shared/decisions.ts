/**
 * Suggestion decisions committed by the note's room (D39): the wire forms of
 * MESSAGE_DECIDE and MESSAGE_DECIDED, and the limits. Shared by the client and
 * the Durable Object; no Lexical and no Yjs here, so the room never imports
 * Lexical.
 *
 * A page computes a decision's Yjs update against its copy of the note and
 * sends it with `base`, the number of the last decision its copy holds. The
 * room commits it only when no id has the other verdict and `base` is the
 * note's last decision: in one SQLite transaction it applies the update,
 * records the verdicts and takes the next number, then relays the update like
 * any other and tells every page the new number. So every decision is computed
 * on a state that holds every earlier one, and decisions apply in room order.
 */
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';

import {
  DECIDED_ALLOWED,
  DECIDED_COMMIT,
  DECIDED_DENIED,
  DECIDED_REFUSED,
  DECIDED_SEQ,
  DECIDED_STALE,
  MESSAGE_DECIDE,
  MESSAGE_DECIDED,
  VERDICT_ACCEPT,
  VERDICT_REJECT,
} from './protocol';

export type Verdict = typeof VERDICT_ACCEPT | typeof VERDICT_REJECT;
export type DecidedStatus =
  | typeof DECIDED_ALLOWED
  | typeof DECIDED_STALE
  | typeof DECIDED_DENIED
  | typeof DECIDED_REFUSED
  | typeof DECIDED_SEQ
  | typeof DECIDED_COMMIT;

/**
 * The socket URL parameter, and its value, by which a page says it speaks the
 * decision messages: only such sockets get unasked MESSAGE_DECIDED (an older
 * release's tab would throw on it).
 */
export const DECISIONS_PARAM = 'jd';
export const DECISIONS_VERSION = '1';

/** The most ids one request may name: the client splits a longer Accept all. */
export const MAX_DECISION_IDS = 256;

/** The most decided ids one note keeps; past it, new ids are refused (D16). */
export const MAX_NOTE_DECISIONS = 20_000;

/** The most decisions one socket may commit per minute (D16); stale requests cost nothing. */
export const MAX_DECISIONS_PER_MINUTE = 60;

/**
 * Whether a value is a suggestion id jot accepts on the wire: 1 to 64
 * URL-safe characters (jot mints `s` and 22 base64url characters).
 */
export function isSuggestionId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
}

export interface DecideRequest {
  request: number;
  verdict: Verdict;
  /** The number of the last decision the sender's copy holds. */
  base: number;
  ids: readonly string[];
  /** The decision's Yjs update, computed against the sender's copy. */
  update: Uint8Array;
}

/** An id the room holds a verdict for. */
export interface HeldVerdict {
  id: string;
  verdict: Verdict;
}

export interface DecidedAnswer {
  /** The request answered; 0 for an unasked DECIDED_SEQ. */
  request: number;
  status: DecidedStatus;
  /** The note's last decision number (after the commit, for DECIDED_ALLOWED). */
  seq: number;
  /**
   * For DECIDED_DENIED: the ids decided the other way, with their verdicts.
   * For DECIDED_COMMIT: the ids committed by this decision, with their verdict.
   */
  held: readonly HeldVerdict[];
  /** For DECIDED_COMMIT: the decision's update. */
  update?: Uint8Array;
}

export class MalformedDecision extends Error {}

function isVerdict(value: number): value is Verdict {
  return value === VERDICT_ACCEPT || value === VERDICT_REJECT;
}

function isStatus(value: number): value is DecidedStatus {
  return (
    value === DECIDED_ALLOWED ||
    value === DECIDED_STALE ||
    value === DECIDED_DENIED ||
    value === DECIDED_REFUSED ||
    value === DECIDED_SEQ ||
    value === DECIDED_COMMIT
  );
}

/** The whole MESSAGE_DECIDE frame, type included. */
export function encodeDecide(request: DecideRequest): Uint8Array {
  if (request.ids.length === 0 || request.ids.length > MAX_DECISION_IDS) {
    throw new RangeError(`1 to ${MAX_DECISION_IDS} ids per request`);
  }
  if (request.update.byteLength === 0) {
    throw new RangeError('an empty update decides nothing');
  }
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_DECIDE);
  encoding.writeVarUint(encoder, request.request);
  encoding.writeVarUint(encoder, request.verdict);
  encoding.writeVarUint(encoder, request.base);
  encoding.writeVarUint(encoder, request.ids.length);
  for (const id of request.ids) {
    if (!isSuggestionId(id)) {
      throw new RangeError(`not a suggestion id: ${id}`);
    }
    encoding.writeVarString(encoder, id);
  }
  encoding.writeVarUint8Array(encoder, request.update);
  return encoding.toUint8Array(encoder);
}

/**
 * Reads a MESSAGE_DECIDE body (after its type). Throws MalformedDecision for
 * anything that isn't one: the room closes that socket.
 */
export function readDecide(decoder: decoding.Decoder): DecideRequest {
  try {
    const request = decoding.readVarUint(decoder);
    const verdict = decoding.readVarUint(decoder);
    if (!isVerdict(verdict)) {
      throw new MalformedDecision(`unknown verdict ${verdict}`);
    }
    const base = decoding.readVarUint(decoder);
    const count = decoding.readVarUint(decoder);
    if (count === 0 || count > MAX_DECISION_IDS) {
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
    const update = decoding.readVarUint8Array(decoder);
    if (update.byteLength === 0) {
      throw new MalformedDecision('empty update');
    }
    return { request, verdict, base, ids, update };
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
  encoding.writeVarUint(encoder, answer.held.length);
  for (const { id, verdict } of answer.held) {
    encoding.writeVarString(encoder, id);
    encoding.writeVarUint(encoder, verdict);
  }
  if (answer.status === DECIDED_COMMIT) {
    encoding.writeVarUint8Array(encoder, answer.update ?? new Uint8Array());
  }
  return encoding.toUint8Array(encoder);
}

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
    throw new MalformedDecision(`${count} held verdicts`);
  }
  const held: HeldVerdict[] = [];
  for (let i = 0; i < count; i++) {
    const id = decoding.readVarString(decoder);
    const verdict = decoding.readVarUint(decoder);
    if (!isVerdict(verdict)) {
      throw new MalformedDecision(`unknown verdict ${verdict}`);
    }
    held.push({ id, verdict });
  }
  if (status === DECIDED_COMMIT) {
    return { request, status, seq, held, update: decoding.readVarUint8Array(decoder) };
  }
  return { request, status, seq, held };
}
