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
import { COMMENTS_ROOT, PEOPLE_ROOT } from '../../../shared/protocol';
import { parseEntry, writeEntry } from '../blame/registry';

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
  /** Yjs clock of this reply item. */
  clock: number;
}

export interface CommentReactionRecord {
  personId: string;
  /** Yjs client id that wrote this `+1` attribute. */
  client: number;
  /** Yjs clock of this `+1` attribute item. */
  clock: number;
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
  /** Yjs clock of the thread's `p` attribute item. */
  clock: number;
  /** Yjs client id that wrote `rb`, or -1. */
  resolvedByClient: number;
  /** Yjs clock of `rb`, or -1. */
  resolvedByClock: number;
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
  clock = -1,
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
  return { id, personId, at: parseTimestamp(t, latest), body, client, clock };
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
    const entries = item.content.getContent();
    for (let i = 0; i < entries.length; i++) {
      const reply = parseReply(entries[i], item.id.client, now, item.id.clock + i);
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
    out.push({ personId, client: item.id.client, clock: item.id.clock });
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
  let resolvedByClock = -1;
  if (resolved) {
    const rbItem = node._map.get('rb');
    if (rbItem !== undefined && !rbItem.deleted) {
      const rb = parsePersonId(node.getAttr('rb'));
      if (rb !== null) {
        resolvedBy = rb;
        resolvedByClient = rbItem.id.client;
        resolvedByClock = rbItem.id.clock;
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
    clock: personItem.id.clock,
    resolvedByClient,
    resolvedByClock,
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

export interface WriteThreadInput {
  id: string;
  personId: string;
  quote: string;
  body: string;
  replyId?: string;
  now?: number;
}

/**
 * Writes a new comment thread under `COMMENTS_ORIGIN`. Idempotent if `id`
 * already exists. Returns true when written.
 */
export function writeThread(doc: Y.Doc, input: WriteThreadInput): boolean {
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

export interface WriteReplyInput {
  threadId: string;
  personId: string;
  body: string;
  replyId?: string;
  now?: number;
}

/** Appends a reply to an existing thread under `COMMENTS_ORIGIN`. Returns true when written. */
export function writeReply(doc: Y.Doc, input: WriteReplyInput): boolean {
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

interface PendingThreadRecovery {
  thread: CommentThreadRecord;
  createThread: boolean;
  newReplies: CommentReplyRecord[];
  addReactions: string[];
  removeReactions: string[];
  setResolved: boolean | null;
}

function readStateDoc(bytes: Uint8Array): Y.Doc | null {
  const doc = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(doc, bytes);
    return doc;
  } catch {
    doc.destroy();
    return null;
  }
}

function computeCommentRecovery(
  captureThreads: Map<string, CommentThreadRecord>,
  baseThreads: Map<string, CommentThreadRecord> | null,
  currentThreads: Map<string, CommentThreadRecord>,
): PendingThreadRecovery[] {
  const pending: PendingThreadRecovery[] = [];
  for (const thread of captureThreads.values()) {
    const base = baseThreads?.get(thread.id);
    const current = currentThreads.get(thread.id);
    const baseReplyIds = new Set(base?.replies.map((r) => r.id) ?? []);
    const curReplyIds = new Set(current?.replies.map((r) => r.id) ?? []);
    const baseReactions = new Set(base?.reactions.map((r) => r.personId) ?? []);
    const capReactions = new Set(thread.reactions.map((r) => r.personId));
    const curReactions = new Set(current?.reactions.map((r) => r.personId) ?? []);

    const newReplies = thread.replies.filter(
      (r) => !curReplyIds.has(r.id) && (base === undefined || !baseReplyIds.has(r.id)),
    );
    const addReactions = [...capReactions].filter(
      (pid) => !curReactions.has(pid) && (base === undefined || !baseReactions.has(pid)),
    );
    const removeReactions =
      base === undefined
        ? []
        : [...baseReactions].filter((pid) => !capReactions.has(pid) && curReactions.has(pid));
    const resolveDelta = base === undefined ? thread.resolved : thread.resolved !== base.resolved;
    const setResolved =
      resolveDelta &&
      (current === undefined ? thread.resolved : current.resolved !== thread.resolved)
        ? thread.resolved
        : null;

    if (current === undefined) {
      const changedSinceBase =
        base === undefined ||
        newReplies.length > 0 ||
        addReactions.length > 0 ||
        removeReactions.length > 0 ||
        resolveDelta;
      if (changedSinceBase) {
        pending.push({
          thread,
          createThread: true,
          newReplies: [...thread.replies],
          addReactions: [...capReactions],
          removeReactions: [],
          setResolved: thread.resolved ? true : null,
        });
      }
      continue;
    }

    if (
      newReplies.length > 0 ||
      addReactions.length > 0 ||
      removeReactions.length > 0 ||
      setResolved !== null
    ) {
      pending.push({
        thread,
        createThread: false,
        newReplies,
        addReactions,
        removeReactions,
        setResolved,
      });
    }
  }
  return pending;
}

/**
 * True when an offline capture holds `jot-comments` threads, replies, reactions
 * or resolution changes relative to its base that `targetDoc` does not yet hold
 * (D34, D45). Never throws.
 */
export function hasUnrecoveredComments(
  capture: { state: Uint8Array; base: Uint8Array | null },
  targetDoc: Y.Doc,
): boolean {
  const captureDoc = readStateDoc(capture.state);
  if (captureDoc === null) {
    return false;
  }
  const baseDoc = capture.base !== null ? readStateDoc(capture.base) : null;
  try {
    const captureThreads = readComments(captureDoc);
    if (captureThreads.size === 0) {
      return false;
    }
    const baseThreads = baseDoc !== null ? readComments(baseDoc) : null;
    const currentThreads = readComments(targetDoc);
    return computeCommentRecovery(captureThreads, baseThreads, currentThreads).length > 0;
  } finally {
    captureDoc.destroy();
    baseDoc?.destroy();
  }
}

export interface OfflineCommentRecovery {
  /** Number of threads/replies/reactions/resolutions recovered into `targetDoc`. */
  recovered: number;
  /** True when at least one offline comment change could not fit under D05 cap. */
  hadUnrecovered: boolean;
}

/**
 * Replays un-synced `jot-comments` changes from a D34 offline capture into a
 * live note's new generation (D45): new threads (re-attaching to surviving
 * `markIds` anchors or landing as orphaned threads with their saved quote),
 * offline replies, `+1` reactions, and resolution flips. Respects D05 cap room;
 * any item that does not fit leaves `hadUnrecovered: true` so the capture stays
 * unresolved and exportable in Offline edits.
 */
export function recoverOfflineComments(
  capture: { state: Uint8Array; base: Uint8Array | null },
  targetDoc: Y.Doc,
  localPerson?: string,
): OfflineCommentRecovery {
  const captureDoc = readStateDoc(capture.state);
  if (captureDoc === null) {
    return { recovered: 0, hadUnrecovered: false };
  }
  const baseDoc = capture.base !== null ? readStateDoc(capture.base) : null;
  try {
    const captureThreads = readComments(captureDoc);
    if (captureThreads.size === 0) {
      return { recovered: 0, hadUnrecovered: false };
    }
    const baseThreads = baseDoc !== null ? readComments(baseDoc) : null;
    const currentThreads = readComments(targetDoc);
    const pending = computeCommentRecovery(captureThreads, baseThreads, currentThreads);
    if (pending.length === 0) {
      return { recovered: 0, hadUnrecovered: false };
    }

    let currentBytes = Y.encodeStateAsUpdate(targetDoc).byteLength;
    let recovered = 0;
    let hadUnrecovered = false;

    // Copy missing remote `jot-people` entries so recovered non-local authors keep their name/color.
    const neededPeople = new Set<string>();
    for (const item of pending) {
      neededPeople.add(item.thread.personId);
      if (item.thread.resolvedBy !== null) {
        neededPeople.add(item.thread.resolvedBy);
      }
      for (const r of item.newReplies) {
        neededPeople.add(r.personId);
      }
      for (const pid of item.addReactions) {
        neededPeople.add(pid);
      }
    }
    if (localPerson !== undefined) {
      neededPeople.delete(localPerson);
    }
    try {
      const targetPeople = targetDoc.get(PEOPLE_ROOT);
      for (const [key, value] of captureDoc.get(PEOPLE_ROOT).attrEntries() as Iterable<
        [unknown, unknown]
      >) {
        const cid = Number(key);
        const entry = parseEntry(value);
        if (
          entry !== null &&
          Number.isSafeInteger(cid) &&
          cid >= 0 &&
          neededPeople.has(entry.personId) &&
          !targetPeople.hasAttr(String(cid)) &&
          hasCommentRoom(currentBytes, entry.name)
        ) {
          writeEntry(targetDoc, cid, entry);
          currentBytes = Y.encodeStateAsUpdate(targetDoc).byteLength;
        }
      }
    } catch {
      // Never let registry copy block comment recovery.
    }

    const root = commentsRoot(targetDoc);
    for (const item of pending) {
      const { thread } = item;
      if (item.createThread) {
        const payload =
          thread.quote + item.newReplies.map((r) => r.body).join('') + thread.personId;
        if (!hasCommentRoom(currentBytes, payload)) {
          hadUnrecovered = true;
          continue;
        }
        const unixSec = thread.at > 0 ? thread.at : Math.floor(Date.now() / 1000);
        targetDoc.transact(() => {
          if (root.hasAttr(thread.id)) {
            return;
          }
          const node = new Y.Node();
          root.setAttr(thread.id, node);
          node.setAttr('p', thread.personId);
          node.setAttr('t', unixSec);
          node.setAttr('q', thread.quote);
          const replies = new Y.Node();
          node.setAttr('replies', replies);
          if (item.newReplies.length > 0) {
            replies.push(
              item.newReplies.map((r) => ({
                id: r.id,
                p: r.personId,
                t: r.at > 0 ? r.at : unixSec,
                b: r.body,
              })),
            );
          }
          const reactions = new Y.Node();
          node.setAttr('reactions', reactions);
          for (const pid of item.addReactions) {
            reactions.setAttr(pid, 1);
          }
          if (thread.resolved) {
            node.setAttr('r', thread.resolvedAt > 0 ? thread.resolvedAt : unixSec);
            if (thread.resolvedBy !== null) {
              node.setAttr('rb', thread.resolvedBy);
            }
          }
        }, COMMENTS_ORIGIN);
        recovered++;
        currentBytes = Y.encodeStateAsUpdate(targetDoc).byteLength;
        continue;
      }

      for (const reply of item.newReplies) {
        if (!hasCommentRoom(currentBytes, reply.body)) {
          hadUnrecovered = true;
          continue;
        }
        const ok = writeReply(targetDoc, {
          threadId: thread.id,
          personId: reply.personId,
          body: reply.body,
          replyId: reply.id,
          now: reply.at > 0 ? reply.at * 1000 : Date.now(),
        });
        if (ok) {
          recovered++;
          currentBytes = Y.encodeStateAsUpdate(targetDoc).byteLength;
        }
      }
      for (const pid of item.addReactions) {
        if (!hasCommentRoom(currentBytes, pid)) {
          hadUnrecovered = true;
          continue;
        }
        if (writeReaction(targetDoc, { threadId: thread.id, personId: pid, active: true })) {
          recovered++;
          currentBytes = Y.encodeStateAsUpdate(targetDoc).byteLength;
        }
      }
      for (const pid of item.removeReactions) {
        if (!hasCommentRoom(currentBytes, pid)) {
          hadUnrecovered = true;
          continue;
        }
        if (writeReaction(targetDoc, { threadId: thread.id, personId: pid, active: false })) {
          recovered++;
          currentBytes = Y.encodeStateAsUpdate(targetDoc).byteLength;
        }
      }
      if (item.setResolved !== null) {
        if (!hasCommentRoom(currentBytes, thread.resolvedBy ?? thread.personId)) {
          hadUnrecovered = true;
          continue;
        }
        const ok = writeResolved(targetDoc, {
          threadId: thread.id,
          resolved: item.setResolved,
          personId: thread.resolvedBy ?? thread.personId,
          now: thread.resolvedAt > 0 ? thread.resolvedAt * 1000 : Date.now(),
        });
        if (ok) {
          recovered++;
          currentBytes = Y.encodeStateAsUpdate(targetDoc).byteLength;
        }
      }
    }

    return { recovered, hadUnrecovered };
  } finally {
    captureDoc.destroy();
    baseDoc?.destroy();
  }
}
