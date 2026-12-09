/**
 * Suggestion decisions serialized by the note's room (D39): the wire forms of
 * MESSAGE_DECIDE and MESSAGE_DECIDED, and their limits. Shared by the client
 * and the Durable Object; no Lexical and no Yjs here, so the room never
 * imports Lexical.
 */
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';

import {
  DECISION_ALLOW,
  DECISION_DENY,
  DECISION_REFUSED,
  MESSAGE_DECIDE,
  MESSAGE_DECIDED,
  VERDICT_ACCEPT,
  VERDICT_REJECT,
} from './protocol';

export type Verdict = typeof VERDICT_ACCEPT | typeof VERDICT_REJECT;
export type DecisionOutcome =
  typeof DECISION_ALLOW | typeof DECISION_DENY | typeof DECISION_REFUSED;

/** The most ids one request may name: the client splits a longer Accept all. */
export const MAX_DECISION_IDS = 256;

/** The most decisions one note keeps; past it, new ids are refused (D16). */
export const MAX_NOTE_DECISIONS = 20_000;

/**
 * A suggestion id jot mints and the room records: 1 to 64 characters from a
 * URL-safe set (jot's own ids are `s` and 22 base64url characters).
 */
const SUGGESTION_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function isSuggestionId(value: unknown): value is string {
  return typeof value === 'string' && SUGGESTION_ID.test(value);
}

export interface DecideRequest {
  /** The client's number for this request, echoed in the answer. */
  request: number;
  verdict: Verdict;
  ids: readonly string[];
}

export interface DecisionResult {
  id: string;
  outcome: DecisionOutcome;
  /** The verdict the room holds for the id: the first decided. */
  verdict: Verdict;
}

export interface DecidedAnswer {
  request: number;
  results: readonly DecisionResult[];
}

export class MalformedDecision extends Error {}

function isVerdict(value: number): value is Verdict {
  return value === VERDICT_ACCEPT || value === VERDICT_REJECT;
}

function isOutcome(value: number): value is DecisionOutcome {
  return value === DECISION_ALLOW || value === DECISION_DENY || value === DECISION_REFUSED;
}

/** The whole MESSAGE_DECIDE frame, type included. */
export function encodeDecide(request: DecideRequest): Uint8Array {
  if (request.ids.length === 0 || request.ids.length > MAX_DECISION_IDS) {
    throw new RangeError(`1 to ${MAX_DECISION_IDS} ids per request`);
  }
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_DECIDE);
  encoding.writeVarUint(encoder, request.request);
  encoding.writeVarUint(encoder, request.verdict);
  encoding.writeVarUint(encoder, request.ids.length);
  for (const id of request.ids) {
    if (!isSuggestionId(id)) {
      throw new RangeError(`not a suggestion id: ${id}`);
    }
    encoding.writeVarString(encoder, id);
  }
  return encoding.toUint8Array(encoder);
}

/**
 * Reads a MESSAGE_DECIDE body (after its type). Throws MalformedDecision on
 * anything outside the protocol: an unknown verdict, no ids or too many, an
 * id that isn't one, or a repeated id.
 */
export function readDecide(decoder: decoding.Decoder): DecideRequest {
  try {
    const request = decoding.readVarUint(decoder);
    const verdict = decoding.readVarUint(decoder);
    if (!isVerdict(verdict)) {
      throw new MalformedDecision(`unknown verdict ${verdict}`);
    }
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
    return { request, verdict, ids };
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
  encoding.writeVarUint(encoder, answer.results.length);
  for (const result of answer.results) {
    encoding.writeVarString(encoder, result.id);
    encoding.writeVarUint(encoder, result.outcome);
    encoding.writeVarUint(encoder, result.verdict);
  }
  return encoding.toUint8Array(encoder);
}

/** Reads a MESSAGE_DECIDED body (after its type). */
export function readDecided(decoder: decoding.Decoder): DecidedAnswer {
  const request = decoding.readVarUint(decoder);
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
  return { request, results };
}
