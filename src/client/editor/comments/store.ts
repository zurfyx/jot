/**
 * Comment threads stored in the `jot-comments` Yjs root (COMMENTS_ROOT, D45),
 * beside `lexical-y`, `jot-people` and `jot-suggestions`.
 *
 * Each thread lives at attribute `<commentId>` on `doc.get(COMMENTS_ROOT)` as a
 * nested `Y.Node`:
 *   p: person id · t: created time (Unix s) · q: quoted text (<= 200 chars)
 *   r?: resolved time (Unix s) · rb?: resolved-by person id
 *   replies: Y.Node list of `{ id, p, t, b }` (`b <= 2000` chars)
 *   reactions: Y.Node map `{ [personId]: 1 }` (strictly idempotent `+1`)
 *
 * Every field is validated defensively on read: anyone with the link can write
 * arbitrary Yjs content (D02). Future timestamps read as unknown (0), malformed
 * entries are skipped without crashing, and every attributed field carries its
 * Yjs item's writer `client` so callers only mark an entry "You" when both
 * person id and Yjs client id belong to this browser (D19, D39, D45).
 */
import * as Y from '@y/y';

import { NOTE_MAX_BYTES } from '../../../shared/limits';
import { COMMENTS_ROOT } from '../../../shared/protocol';

/** Origin for all comment writes so Lexical's UndoManager never tracks them. */
export const COMMENTS_ORIGIN = 'jot-comments';

/** Maximum characters stored for a thread's quoted snippet. */
export const MAX_QUOTE_CHARS = 200;

/** Maximum characters stored for a comment or reply body. */
export const MAX_BODY_CHARS = 2000;

/** Maximum characters accepted for a person id (matches registry.ts). */
export const MAX_PERSON_ID = 32;

/** How far ahead of this browser's clock a timestamp may claim to be, in seconds. */
export const COMMENT_TIME_ALLOWANCE_S = 5 * 60;

/** Room reserved for Yjs struct/attribute overhead on a comment write (D05). */
const WRITE_OVERHEAD_BYTES = 512;

const COMMENT_ID_PATTERN = /^c[A-Za-z0-9_-]{1,63}$/;
const REPLY_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export interface CommentReplyRecord {
  id: string;
  personId: string;
  /** Unix seconds; 0 when unknown (or claimed from the future). */
  at: number;
  body: string;
  /** Yjs client id that inserted this reply item. */
  client: number;
}

export interface CommentReactionRecord {
  personId: string;
  /** Yjs client id that wrote this `+1` attribute. */
  client: number;
}

export interface CommentThreadRecord {
  id: string;
  personId: string;
  /** Unix seconds; 0 when unknown (or claimed from the future). */
  at: number;
  /** Saved quoted snippet (<= 200 chars), kept even if the text anchor is deleted. */
  quote: string;
  resolved: boolean;
  /** Unix seconds when resolved; 0 when open or claimed from the future. */
  resolvedAt: number;
  resolvedBy: string | null;
  /** Yjs client id that wrote the thread's `p` attribute. */
  client: number;
  /** Yjs client id that wrote `rb`, or -1. */
  resolvedByClient: number;
  replies: readonly CommentReplyRecord[];
  reactions: readonly CommentReactionRecord[];
}

export function commentsRoot(doc: Y.Doc): Y.Node {
  return doc.get(COMMENTS_ROOT);
}

function randomBase64Url(byteCount: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteCount));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/** Mints a comment id: `c` + 22 base64url chars (128 random bits, distinct from suggestion `s`). */
export function newCommentId(): string {
  return `c${randomBase64Url(16)}`;
}

/** Mints a reply id: `r` + 16 base64url chars (96 random bits). */
export function newReplyId(): string {
  return `r${randomBase64Url(12)}`;
}

export function isCommentId(value: unknown): value is string {
  return typeof value === 'string' && COMMENT_ID_PATTERN.test(value);
}

export function isReplyId(value: unknown): value is string {
  return typeof value === 'string' && REPLY_ID_PATTERN.test(value);
}

/** Normalizes a selection snippet into a compact single-line quote (<= 200 chars). */
export function normalizeQuote(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_QUOTE_CHARS);
}

/** Trims and caps a comment/reply body (<= 2000 chars). */
export function normalizeBody(raw: string): string {
  return raw.replace(/\r\n?/g, '\n').trim().slice(0, MAX_BODY_CHARS);
}

/** Conservative Yjs byte room estimate for a comment write (D05). */
export function estimateCommentWriteBytes(text: string): number {
  return new TextEncoder().encode(text).byteLength * 2 + WRITE_OVERHEAD_BYTES;
}

/** True when `currentBytes` leaves enough room under the 2 MB cap for `payloadText`. */
export function hasCommentRoom(currentBytes: number, payloadText = ''): boolean {
  return currentBytes + estimateCommentWriteBytes(payloadText) <= NOTE_MAX_BYTES;
}

function parseTimestamp(value: unknown, latest: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  const seconds = Math.trunc(value);
  return seconds > latest ? 0 : seconds;
}

function parsePersonId(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed.slice(0, MAX_PERSON_ID);
}

/** Parses one reply payload defensively; null when malformed. */
export function parseReply(
  value: unknown,
  client = -1,
  now: number = Date.now(),
): CommentReplyRecord | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const { id, p, t, b } = value as Record<string, unknown>;
  if (!isReplyId(id)) {
    return null;
  }
  const personId = parsePersonId(p);
  if (personId === null || typeof b !== 'string') {
    return null;
  }
  const body = normalizeBody(b);
  if (body === '') {
    return null;
  }
  const latest = Math.floor(now / 1000) + COMMENT_TIME_ALLOWANCE_S;
  return { id, personId, at: parseTimestamp(t, latest), body, client };
}

function readReplies(node: unknown, now: number): CommentReplyRecord[] {
  if (!(node instanceof Y.Node)) {
    return [];
  }
  const out: CommentReplyRecord[] = [];
  const seen = new Set<string>();
  for (let item = node._start; item !== null; item = item.right) {
    if (item.deleted) {
      continue;
    }
    for (const raw of item.content.getContent()) {
      const reply = parseReply(raw, item.id.client, now);
      if (reply !== null && !seen.has(reply.id)) {
        seen.add(reply.id);
        out.push(reply);
      }
    }
  }
  return out;
}

function readReactions(node: unknown): CommentReactionRecord[] {
  if (!(node instanceof Y.Node)) {
    return [];
  }
  const out: CommentReactionRecord[] = [];
  for (const [key, item] of node._map) {
    if (item.deleted) {
      continue;
    }
    const personId = parsePersonId(key);
    if (personId === null || personId !== key) {
      continue;
    }
    if (node.getAttr(key) !== 1) {
      continue;
    }
    out.push({ personId, client: item.id.client });
  }
  return out;
}

function parseThreadNode(id: string, node: Y.Node, now: number): CommentThreadRecord | null {
  const personItem = node._map.get('p');
  if (personItem === undefined || personItem.deleted) {
    return null;
  }
  const personId = parsePersonId(node.getAttr('p'));
  if (personId === null) {
    return null;
  }
  const latest = Math.floor(now / 1000) + COMMENT_TIME_ALLOWANCE_S;
  const at = parseTimestamp(node.getAttr('t'), latest);
  const rawQuote = node.getAttr('q');
  const quote = typeof rawQuote === 'string' ? normalizeQuote(rawQuote) : '';

  const resolvedItem = node._map.get('r');
  const rawResolved =
    resolvedItem !== undefined && !resolvedItem.deleted ? node.getAttr('r') : undefined;
  const resolved =
    typeof rawResolved === 'number' && Number.isFinite(rawResolved) && rawResolved > 0;
  const resolvedAt = resolved ? parseTimestamp(rawResolved, latest) : 0;

  let resolvedBy: string | null = null;
  let resolvedByClient = -1;
  if (resolved) {
    const rbItem = node._map.get('rb');
    if (rbItem !== undefined && !rbItem.deleted) {
      const rb = parsePersonId(node.getAttr('rb'));
      if (rb !== null) {
        resolvedBy = rb;
        resolvedByClient = rbItem.id.client;
      }
    }
  }

  return {
    id,
    personId,
    at,
    quote,
    resolved,
    resolvedAt,
    resolvedBy,
    client: personItem.id.client,
    resolvedByClient,
    replies: readReplies(node.getAttr('replies'), now),
    reactions: readReactions(node.getAttr('reactions')),
  };
}

/** Reads every well-formed comment thread keyed by comment id. Never throws. */
export function readComments(
  doc: Y.Doc,
  now: number = Date.now(),
): Map<string, CommentThreadRecord> {
  const threads = new Map<string, CommentThreadRecord>();
  try {
    const root = commentsRoot(doc);
    for (const [key, item] of root._map) {
      if (item.deleted || !isCommentId(key)) {
        continue;
      }
      const value = root.getAttr(key);
      if (!(value instanceof Y.Node)) {
        continue;
      }
      const thread = parseThreadNode(key, value, now);
      if (thread !== null) {
        threads.set(key, thread);
      }
    }
  } catch {
    // A malformed root reads as no comments instead of crashing the note.
  }
  return threads;
}

/**
 * Writes a new comment thread under `COMMENTS_ORIGIN`. Idempotent if `id`
 * already exists. Returns true when written.
 */
export function writeThread(
  doc: Y.Doc,
  input: {
    id: string;
    personId: string;
    quote: string;
    body: string;
    replyId?: string;
    now?: number;
  },
): boolean {
  if (!isCommentId(input.id)) {
    return false;
  }
  const personId = parsePersonId(input.personId);
  const body = normalizeBody(input.body);
  if (personId === null || body === '') {
    return false;
  }
  const replyId = input.replyId ?? newReplyId();
  if (!isReplyId(replyId)) {
    return false;
  }
  const root = commentsRoot(doc);
  if (root.hasAttr(input.id)) {
    return false;
  }
  const unixSec = Math.floor((input.now ?? Date.now()) / 1000);
  const quote = normalizeQuote(input.quote);
  doc.transact(() => {
    const thread = new Y.Node();
    root.setAttr(input.id, thread);
    thread.setAttr('p', personId);
    thread.setAttr('t', unixSec);
    thread.setAttr('q', quote);
    const replies = new Y.Node();
    thread.setAttr('replies', replies);
    replies.push([{ id: replyId, p: personId, t: unixSec, b: body }]);
    const reactions = new Y.Node();
    thread.setAttr('reactions', reactions);
  }, COMMENTS_ORIGIN);
  return true;
}

/** Appends a reply to an existing thread under `COMMENTS_ORIGIN`. Returns true when written. */
export function writeReply(
  doc: Y.Doc,
  input: {
    threadId: string;
    personId: string;
    body: string;
    replyId?: string;
    now?: number;
  },
): boolean {
  if (!isCommentId(input.threadId)) {
    return false;
  }
  const personId = parsePersonId(input.personId);
  const body = normalizeBody(input.body);
  if (personId === null || body === '') {
    return false;
  }
  const replyId = input.replyId ?? newReplyId();
  if (!isReplyId(replyId)) {
    return false;
  }
  const root = commentsRoot(doc);
  const thread = root.getAttr(input.threadId);
  if (!(thread instanceof Y.Node)) {
    return false;
  }
  const unixSec = Math.floor((input.now ?? Date.now()) / 1000);
  doc.transact(() => {
    let replies = thread.getAttr('replies');
    if (!(replies instanceof Y.Node)) {
      replies = new Y.Node();
      thread.setAttr('replies', replies);
    }
    replies.push([{ id: replyId, p: personId, t: unixSec, b: body }]);
  }, COMMENTS_ORIGIN);
  return true;
}

/**
 * Sets or removes `personId`'s `+1` reaction on `threadId` under
 * `COMMENTS_ORIGIN`. Strictly idempotent: setting `active: true` twice keeps
 * `{ [personId]: 1 }` with no duplicate count, and `active: false` removes it.
 */
export function writeReaction(
  doc: Y.Doc,
  input: {
    threadId: string;
    personId: string;
    active: boolean;
  },
): boolean {
  if (!isCommentId(input.threadId)) {
    return false;
  }
  const personId = parsePersonId(input.personId);
  if (personId === null) {
    return false;
  }
  const root = commentsRoot(doc);
  const thread = root.getAttr(input.threadId);
  if (!(thread instanceof Y.Node)) {
    return false;
  }
  const existing = thread.getAttr('reactions');
  if (input.active) {
    if (existing instanceof Y.Node) {
      const item = existing._map.get(personId);
      if (
        item !== undefined &&
        !item.deleted &&
        existing.getAttr(personId) === 1 &&
        item.id.client === doc.clientID
      ) {
        return true;
      }
    }
    doc.transact(() => {
      let reactions = thread.getAttr('reactions');
      if (!(reactions instanceof Y.Node)) {
        reactions = new Y.Node();
        thread.setAttr('reactions', reactions);
      }
      reactions.setAttr(personId, 1);
    }, COMMENTS_ORIGIN);
    return true;
  }
  if (!(existing instanceof Y.Node) || !existing.hasAttr(personId)) {
    return true;
  }
  doc.transact(() => {
    const reactions = thread.getAttr('reactions');
    if (reactions instanceof Y.Node && reactions.hasAttr(personId)) {
      reactions.deleteAttr(personId);
    }
  }, COMMENTS_ORIGIN);
  return true;
}

/** Marks a thread resolved or reopens it under `COMMENTS_ORIGIN`. Returns true when applied. */
export function writeResolved(
  doc: Y.Doc,
  input: {
    threadId: string;
    resolved: boolean;
    personId: string;
    now?: number;
  },
): boolean {
  if (!isCommentId(input.threadId)) {
    return false;
  }
  const personId = parsePersonId(input.personId);
  if (personId === null) {
    return false;
  }
  const root = commentsRoot(doc);
  const thread = root.getAttr(input.threadId);
  if (!(thread instanceof Y.Node)) {
    return false;
  }
  const unixSec = Math.floor((input.now ?? Date.now()) / 1000);
  doc.transact(() => {
    if (input.resolved) {
      thread.setAttr('r', unixSec);
      thread.setAttr('rb', personId);
    } else {
      if (thread.hasAttr('r')) {
        thread.deleteAttr('r');
      }
      if (thread.hasAttr('rb')) {
        thread.deleteAttr('rb');
      }
    }
  }, COMMENTS_ORIGIN);
  return true;
}

/** Calls `listener` after any change inside `jot-comments` (thread, reply, reaction, resolve). */
export function observeComments(doc: Y.Doc, listener: () => void): () => void {
  const root = commentsRoot(doc);
  const onChange = () => listener();
  root.observeDeep(onChange);
  return () => root.unobserveDeep(onChange);
}
