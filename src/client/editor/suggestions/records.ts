/**
 * Who made each suggestion (D39): the `jot-suggestions` root of the note's
 * Y.Doc (SUGGESTIONS_ROOT), beside the people registry blame reads (D19).
 * One attribute per suggestion id, a small object with short keys, since it
 * counts towards the note's 2 MB:
 *   p: person id (the registry's) · t: when it was made (Unix seconds)
 *
 * The suggestion itself (its ids on the text) lives in the editor's content,
 * through `@lexical/mark`'s flavors; this root only says who and when. Like
 * the registry, everything read from it is untrusted input from strangers.
 */
import * as Y from '@y/y';

import { isSuggestionId } from '../../../shared/decisions';
import { SUGGESTIONS_ROOT } from '../../../shared/protocol';

export interface SuggestionRecord {
  personId: string;
  /** Unix seconds; 0 when unknown (or claimed from the future). */
  at: number;
  /**
   * The Yjs client id that wrote the record: a person id is anyone's to
   * claim (it is in the note), the writer's client id is not. "You" and
   * ownership need both (D39).
   */
  client: number;
}

/** How far ahead of this browser's clock a record's time may be, in seconds. */
export const RECORD_TIME_ALLOWANCE_S = 5 * 60;

/** Origin of this root's own transactions: not counted as edits waiting. */
export const SUGGESTIONS_ORIGIN = 'jot-suggestions';

const MAX_PERSON_ID = 32;

export function suggestionsRoot(doc: Y.Doc): Y.Node {
  return doc.get(SUGGESTIONS_ROOT);
}

/**
 * A new suggestion id: `s` and 22 base64url characters (128 random bits),
 * unique among everyone who edits the note, and what the room accepts.
 */
export function newSuggestionId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const id = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return `s${id}`;
}

/**
 * One record's value, defensively; null for anything that isn't one. A time
 * from the future (past the allowance) reads as unknown: anyone can write any
 * record.
 */
export function parseRecord(
  value: unknown,
  client = -1,
  now: number = Date.now(),
): SuggestionRecord | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const { p, t } = value as Record<string, unknown>;
  if (typeof p !== 'string' || p === '') {
    return null;
  }
  const latest = Math.floor(now / 1000) + RECORD_TIME_ALLOWANCE_S;
  const at = typeof t === 'number' && Number.isFinite(t) && t > 0 ? Math.trunc(t) : 0;
  return { personId: p.slice(0, MAX_PERSON_ID), at: at > latest ? 0 : at, client };
}

/** Every well-formed record, by suggestion id, with its writer's client id. Never throws. */
export function readRecords(doc: Y.Doc, now: number = Date.now()): Map<string, SuggestionRecord> {
  const records = new Map<string, SuggestionRecord>();
  try {
    const root = suggestionsRoot(doc);
    for (const [key, item] of root._map) {
      if (item.deleted || !isSuggestionId(key)) {
        continue;
      }
      const record = parseRecord(root.getAttr(key), item.id.client, now);
      if (record !== null) {
        records.set(key, record);
      }
    }
  } catch {
    // A root that can't be read names nobody.
  }
  return records;
}

/** Deletes the records of `ids` (decided, or gone from the note), under SUGGESTIONS_ORIGIN. */
export function deleteRecords(doc: Y.Doc, ids: Iterable<string>): void {
  const root = suggestionsRoot(doc);
  const present = [...ids].filter((id) => root.hasAttr(id));
  if (present.length === 0) {
    return;
  }
  doc.transact(() => {
    for (const id of present) {
      root.deleteAttr(id);
    }
  }, SUGGESTIONS_ORIGIN);
}

/**
 * Records `ids` as `personId`'s, made now, in one transaction under
 * SUGGESTIONS_ORIGIN. An id already recorded keeps its record: the first
 * writer made it.
 */
export function writeRecords(
  doc: Y.Doc,
  ids: Iterable<string>,
  personId: string,
  now: number = Date.now(),
): void {
  const root = suggestionsRoot(doc);
  const fresh = [...ids].filter((id) => isSuggestionId(id) && !root.hasAttr(id));
  if (fresh.length === 0) {
    return;
  }
  doc.transact(() => {
    for (const id of fresh) {
      root.setAttr(id, { p: personId.slice(0, MAX_PERSON_ID), t: Math.floor(now / 1000) });
    }
  }, SUGGESTIONS_ORIGIN);
}

/** Calls `listener` after every change to the root (anyone's). */
export function observeRecords(doc: Y.Doc, listener: () => void): () => void {
  const root = suggestionsRoot(doc);
  const onChange = () => listener();
  root.observe(onChange);
  return () => root.unobserve(onChange);
}
