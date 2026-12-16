/**
 * Suggesting mode for one note page (D39): the switch between Editing and
 * Suggesting, the suggestions' authors (the `jot-suggestions` root and the
 * people registry), their markup's descriptions, the suggestion at the caret,
 * refusals, keyboard shortcuts, and decisions, which the note's room orders
 * before this page applies them.
 *
 * `@lexical/mark` does the editing: SuggestionExtension records edits as
 * pending insertions and deletions while `suggesting` is on, and
 * `$acceptSuggestions` / `$rejectSuggestions` decide them. What it leaves to
 * the app is here.
 */
import {
  computed,
  getExtensionDependencyFromEditor,
  type ReadonlySignal,
  signal,
} from '@lexical/extension';
import {
  $acceptSuggestions,
  $getSuggestionAtSelection,
  $rejectSuggestions,
  registerMarkIDsListener,
  registerSuggestionAtSelectionListener,
  SELECT_NEXT_SUGGESTION_COMMAND,
  SELECT_PREVIOUS_SUGGESTION_COMMAND,
  SuggestedDeletionExtension,
  SuggestedInsertionExtension,
  type SuggestionAtSelection,
  SuggestionExtension,
  SuggestionMarkupExtension,
  type SuggestionRefusalReason,
  SUGGESTION_REFUSED_COMMAND,
} from '@lexical/mark';
import { DEFAULT_ROOT_NAME, type YBinding, YCollabExtension } from '@lexical/y';
import { createYWriter, editYState, type YWriter } from '@lexical/y/headless';
import type { WebsocketProvider } from '@y/websocket';
import * as Y from '@y/y';
import {
  $getNodeByKey,
  $isElementNode,
  $isTextNode,
  COMMAND_PRIORITY_HIGH,
  COMMAND_PRIORITY_LOW,
  KEY_SPACE_COMMAND,
  type LexicalEditor,
  type LexicalNode,
  mergeRegister,
} from 'lexical';

import { isSuggestionId, MAX_DECISION_IDS, type Verdict } from '../../../shared/decisions';
import {
  DECIDED_ALLOWED,
  DECIDED_DENIED,
  DECIDED_STALE,
  PEOPLE_ROOT,
  SUGGESTIONS_ROOT,
  VERDICT_ACCEPT,
  VERDICT_REJECT,
} from '../../../shared/protocol';
import { jotNodesExtension } from '../../../shared/nodes';
import { SCHEMA_VERSION } from '../../../shared/schema';
import {
  localIdentity,
  localPersonId,
  ownClientIds,
  readRegistry,
  type Registry,
} from '../blame/registry';
import { createDecisionChannel, type DecisionChannel, DecisionUnavailable } from './room';
import {
  newSuggestionId,
  observeRecords,
  readRecords,
  type SuggestionRecord,
  writeRecords,
} from './records';

/** What a suggestion does: a replacement is a deletion and an insertion under one id. */
export type SuggestionKindLabel = 'insertion' | 'deletion' | 'replacement';

/** One suggestion, as the card, the side panel and the live region tell it. */
export interface SuggestionDetails {
  id: string;
  kind: SuggestionKindLabel;
  deletedText: string;
  insertedText: string;
  /** The author's name ("You" for this browser's person), or "Someone" when unknown. */
  author: string;
  /** The author's peer colour index, when the registry has them. */
  color: number | null;
  /** Unix seconds; 0 when unknown. */
  at: number;
  /** The first leaf's node key, to place the card and jump to it. */
  firstKey: string | null;
}

/** Snapshot of one suggestion settled by a room-committed decision during this session. */
export interface DecidedItem {
  id: string;
  kind: SuggestionKindLabel;
  author: string;
  color: number | null;
  deletedText: string;
  insertedText: string;
}

/** One real room-committed decision observed during this session (D39, D44). */
export interface DecidedEntry {
  /** The room's real `decision_seq` number (#N). */
  seq: number;
  verdict: 'accepted' | 'rejected' | 'decided';
  /** 'You' for decisions this page committed; null when committed by another client. */
  by: string | null;
  /** Unix seconds when the commit arrived in this session. */
  at: number;
  items: readonly DecidedItem[];
}

/** A short message shown near the dock and read by screen readers. */
export interface SuggestionNotice {
  /** Increases with every notice, so the same text shows again. */
  seq: number;
  text: string;
}

export interface Suggestions {
  /** The note page is in Suggesting mode. */
  suggesting: ReadonlySignal<boolean>;
  /** Switches mode; refused (with a notice) while the note is read only. */
  setSuggesting(on: boolean): void;
  /** Every pending suggestion id in the note. */
  pending: ReadonlySignal<readonly string[]>;
  /** Real decisions committed by the room during this session, newest first. */
  decided: ReadonlySignal<readonly DecidedEntry[]>;
  /** The suggestions at the caret (`@lexical/mark`'s), or null. */
  atSelection: ReadonlySignal<SuggestionAtSelection | null>;
  /** Changes when records or names change: the card and panel read details again. */
  revision: ReadonlySignal<number>;
  notice: ReadonlySignal<SuggestionNotice | null>;
  /** A decision is on its way to the room. */
  deciding: ReadonlySignal<boolean>;
  details(id: string): SuggestionDetails | null;
  /** Every pending suggestion's details, sorted in document order. */
  orderedPending(): SuggestionDetails[];
  /** Places the caret at suggestion `id` and scrolls it into view. */
  focus(id: string): boolean;
  /** Asks the room, then applies what it allows. Never throws. */
  decide(verdict: Verdict, ids: readonly string[]): Promise<void>;
  /** Accept all or Reject all: every pending suggestion, together. */
  decideAll(verdict: Verdict): Promise<void>;
  next(): boolean;
  previous(): boolean;
  /** Says something in the notice (and to screen readers). */
  say(text: string): void;
  dispose(): void;
}

const REFUSALS: Record<SuggestionRefusalReason, string> = {
  'block-boundary':
    "New lines and joined lines can't be suggested yet. Switch to Editing for those.",
  formatting: "Formatting and indenting can't be suggested yet. Switch to Editing for those.",
  multiline: 'Only text on one line can be pasted as a suggestion.',
  'unsplittable-text': "Text inside code can't be suggested yet. Switch to Editing for that.",
  unsupported: "That edit (a tab, a line break) can't be recorded as a suggestion.",
};

const STORAGE_PREFIX = 'jot:suggesting:';

/** How long a decision may wait for the room before the page says so. */
export const DECISION_TIMEOUT_MS = 8000;

/** Maximum session decisions kept in memory for the side panel. */
const MAX_SESSION_DECIDED = 50;

function storedMode(noteId: string): boolean {
  try {
    return sessionStorage.getItem(STORAGE_PREFIX + noteId) === '1';
  } catch {
    return false;
  }
}

function storeMode(noteId: string, on: boolean): void {
  try {
    if (on) {
      sessionStorage.setItem(STORAGE_PREFIX + noteId, '1');
    } else {
      sessionStorage.removeItem(STORAGE_PREFIX + noteId);
    }
  } catch {
    // Private mode: the mode lasts for the page.
  }
}

/** Leaves in document order. */
function $sorted(nodes: LexicalNode[]): LexicalNode[] {
  return nodes.sort((a, b) => (a === b ? 0 : a.isBefore(b) ? -1 : 1));
}

function toDecidedItem(d: SuggestionDetails): DecidedItem {
  return {
    id: d.id,
    kind: d.kind,
    author: d.author,
    color: d.color,
    deletedText: d.deletedText,
    insertedText: d.insertedText,
  };
}

/**
 * Infers whether a remote room-committed decision accepted or rejected its
 * suggestions by comparing the blocks' text before and after the update
 * applied. Returns 'decided' when accept and reject are indistinguishable.
 */
function inferRemoteVerdict(
  settled: readonly {
    details: SuggestionDetails;
    blockKey: string | null;
    blockText: string | null;
  }[],
  afterBlocks: ReadonlyMap<string, string>,
): 'accepted' | 'rejected' | 'decided' {
  const byBlock = new Map<string, { before: string; after: string; items: SuggestionDetails[] }>();
  for (const entry of settled) {
    if (entry.blockKey === null || entry.blockText === null) {
      continue;
    }
    const after = afterBlocks.get(entry.blockKey);
    if (after === undefined) {
      continue;
    }
    const group = byBlock.get(entry.blockKey);
    if (group === undefined) {
      byBlock.set(entry.blockKey, { before: entry.blockText, after, items: [entry.details] });
    } else {
      group.items.push(entry.details);
    }
  }
  const votes = new Set<'accepted' | 'rejected'>();
  for (const { before, after, items } of byBlock.values()) {
    if (items.length === 1) {
      const d = items[0]!;
      if (d.kind === 'replacement') {
        const pair = d.deletedText + d.insertedText;
        const idx = before.indexOf(pair);
        if (idx >= 0) {
          const accepted = before.slice(0, idx) + d.insertedText + before.slice(idx + pair.length);
          const rejected = before.slice(0, idx) + d.deletedText + before.slice(idx + pair.length);
          if (accepted !== rejected) {
            if (after === accepted) {
              votes.add('accepted');
              continue;
            }
            if (after === rejected) {
              votes.add('rejected');
              continue;
            }
          }
        }
      }
    }
    const acceptDelta = -items.reduce((sum, item) => sum + item.deletedText.length, 0);
    const rejectDelta = -items.reduce((sum, item) => sum + item.insertedText.length, 0);
    if (acceptDelta !== rejectDelta) {
      const actual = after.length - before.length;
      if (actual === acceptDelta) {
        votes.add('accepted');
      } else if (actual === rejectDelta) {
        votes.add('rejected');
      }
    }
  }
  return votes.size === 1 ? [...votes][0]! : 'decided';
}

/**
 * A decision's Yjs update (D39), computed against the note's Y.Doc and not
 * applied: a headless edit (`editYState`) of the note's state with the batch
 * functions (insertions before deletions, as the previews show), deleting the
 * decided suggestions' records in the same transaction, as the page's "jot
 * decisions" writer: it continues one client id while the page holds its last
 * update, and takes a new one after an update the room refused (so no client's
 * clocks have a gap). Null when it changes nothing (none of the ids is in the
 * note) or the note can't take it.
 */
export function computeDecision(
  doc: Y.Doc,
  verdict: Verdict,
  ids: readonly string[],
  writer: YWriter = createYWriter('jot decisions'),
): Uint8Array | null {
  try {
    const { update } = editYState(
      Y.encodeStateAsUpdate(doc),
      { extensions: [jotNodesExtension], schemaVersion: SCHEMA_VERSION, onWarn: null },
      () => {
        if (verdict === VERDICT_ACCEPT) {
          $acceptSuggestions(ids);
        } else {
          $rejectSuggestions(ids);
        }
      },
      {
        writer,
        allowedRoots: [DEFAULT_ROOT_NAME, SUGGESTIONS_ROOT],
        transact: (copy) => {
          const records = copy.get(SUGGESTIONS_ROOT);
          for (const id of ids) {
            if (records.hasAttr(id)) {
              records.deleteAttr(id);
            }
          }
        },
      },
    );
    return update;
  } catch (error) {
    console.warn('jot: a decision could not be computed', error);
    return null;
  }
}

export interface SuggestionsOptions {
  noteId: string;
  editor: LexicalEditor;
  doc: Y.Doc;
  provider: WebsocketProvider;
  /** The person id suggestions are made under (the people registry's). */
  personId?: string;
}

/** The first wait before computing a stale decision again; it doubles. */
const RETRY_MS = 150;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function createSuggestions({
  noteId,
  editor,
  doc,
  provider,
  personId = localPersonId(),
}: SuggestionsOptions): Suggestions {
  let binding: YBinding | null = null;
  try {
    binding = getExtensionDependencyFromEditor(editor, YCollabExtension).output.collab.binding;
  } catch {
    // An editor without the binding (tests of other parts): no undo to guard.
  }
  let disposed = false;
  const mode = getExtensionDependencyFromEditor(editor, SuggestionExtension).output;
  const markup = getExtensionDependencyFromEditor(editor, SuggestionMarkupExtension).output;
  const insertions = getExtensionDependencyFromEditor(editor, SuggestedInsertionExtension).output;
  const deletions = getExtensionDependencyFromEditor(editor, SuggestedDeletionExtension).output;
  // A decision that lands (another page's, or this one's) is final: this
  // page's undo and redo forget everything before it (D39).
  const forgetHistory = () => binding?.undoManager?.clear();
  const writer = createYWriter('jot decisions');

  let records: Map<string, SuggestionRecord> = readRecords(doc);
  let registry: Registry = readRegistry(doc, localIdentity());
  const minted = new Set<string>();
  const revision = signal(0);
  const notice = signal<SuggestionNotice | null>(null);
  const atSelection = signal<SuggestionAtSelection | null>(null);
  const deciding = signal(false);
  const decided = signal<readonly DecidedEntry[]>([]);
  let noticeSeq = 0;
  const say = (text: string) => {
    notice.value = { seq: ++noticeSeq, text };
  };

  const recordDecided = (entry: DecidedEntry) => {
    const current = decided.peek();
    const existing = current.findIndex((item) => item.seq === entry.seq);
    if (existing >= 0) {
      // A local commit carries exact verdict and "You"; upgrade an earlier
      // apply-time inference for the same room sequence number.
      if (current[existing]!.by === null && entry.by !== null) {
        const next = current.slice();
        next[existing] = entry;
        decided.value = next;
      }
      return;
    }
    decided.value = [entry, ...current].slice(0, MAX_SESSION_DECIDED);
  };

  // A record is this browser's only when it names this person and one of
  // this browser's own client ids wrote it: a person id is in the note for
  // anyone to copy (D39).
  const isMine = (record: SuggestionRecord): boolean =>
    record.personId === personId &&
    (record.client === doc.clientID || ownClientIds().has(record.client));

  const authorOf = (id: string): { name: string; color: number | null; at: number } => {
    const record = records.get(id);
    if (record === undefined) {
      return minted.has(id)
        ? { name: 'You', color: null, at: 0 }
        : { name: 'Someone', color: null, at: 0 };
    }
    if (isMine(record)) {
      return { name: 'You', color: registry.people.get(personId)?.color ?? null, at: record.at };
    }
    // Someone else's record naming this person (copied): not "You".
    const person = record.personId === personId ? undefined : registry.people.get(record.personId);
    return { name: person?.name ?? 'Someone', color: person?.color ?? null, at: record.at };
  };

  const inNote = (id: string) =>
    insertions.markIDNodeKeys.peek().has(id) || deletions.markIDNodeKeys.peek().has(id);

  const pending = computed(() => {
    const ids = new Set<string>([
      ...insertions.markIDNodeKeys.value.keys(),
      ...deletions.markIDNodeKeys.value.keys(),
    ]);
    return [...ids];
  });

  const details = (id: string): SuggestionDetails | null => {
    const deletionKeys = deletions.markIDNodeKeys.peek().get(id) ?? [];
    const insertionKeys = insertions.markIDNodeKeys.peek().get(id) ?? [];
    if (deletionKeys.length === 0 && insertionKeys.length === 0) {
      return null;
    }
    const texts = editor.getEditorState().read(() => {
      const read = (keys: readonly string[]) =>
        $sorted(keys.map((key) => $getNodeByKey(key)).filter((n): n is LexicalNode => n !== null));
      const deleted = read(deletionKeys);
      const inserted = read(insertionKeys);
      const all = $sorted([...deleted, ...inserted]);
      return {
        deletedText: deleted.map((n) => n.getTextContent()).join(''),
        insertedText: inserted.map((n) => n.getTextContent()).join(''),
        firstKey: all[0]?.getKey() ?? null,
      };
    });
    const author = authorOf(id);
    return {
      id,
      kind:
        deletionKeys.length > 0 && insertionKeys.length > 0
          ? 'replacement'
          : deletionKeys.length > 0
            ? 'deletion'
            : 'insertion',
      ...texts,
      author: author.name,
      color: author.color,
      at: author.at,
    };
  };

  const orderedPending = (): SuggestionDetails[] => {
    const ids = pending.peek();
    if (ids.length === 0) {
      return [];
    }
    const delMap = deletions.markIDNodeKeys.peek();
    const insMap = insertions.markIDNodeKeys.peek();
    return editor.getEditorState().read(() => {
      const items: { details: SuggestionDetails; first: LexicalNode | null }[] = [];
      for (const id of ids) {
        const deletionKeys = delMap.get(id) ?? [];
        const insertionKeys = insMap.get(id) ?? [];
        if (deletionKeys.length === 0 && insertionKeys.length === 0) {
          continue;
        }
        const read = (keys: readonly string[]) =>
          $sorted(
            keys.map((key) => $getNodeByKey(key)).filter((n): n is LexicalNode => n !== null),
          );
        const deleted = read(deletionKeys);
        const inserted = read(insertionKeys);
        const all = $sorted([...deleted, ...inserted]);
        const first = all[0] ?? null;
        const author = authorOf(id);
        items.push({
          first,
          details: {
            id,
            kind:
              deletionKeys.length > 0 && insertionKeys.length > 0
                ? 'replacement'
                : deletionKeys.length > 0
                  ? 'deletion'
                  : 'insertion',
            deletedText: deleted.map((n) => n.getTextContent()).join(''),
            insertedText: inserted.map((n) => n.getTextContent()).join(''),
            firstKey: first?.getKey() ?? null,
            author: author.name,
            color: author.color,
            at: author.at,
          },
        });
      }
      items.sort((a, b) => {
        if (a.first === b.first) {
          return 0;
        }
        if (a.first === null) {
          return 1;
        }
        if (b.first === null) {
          return -1;
        }
        return a.first.isBefore(b.first) ? -1 : 1;
      });
      return items.map((entry) => entry.details);
    });
  };

  const focus = (id: string): boolean => {
    const deletionKeys = deletions.markIDNodeKeys.peek().get(id) ?? [];
    const insertionKeys = insertions.markIDNodeKeys.peek().get(id) ?? [];
    const keys = [...deletionKeys, ...insertionKeys];
    if (keys.length === 0) {
      return false;
    }
    let firstKey: string | null = null;
    editor.update(
      () => {
        const nodes = $sorted(
          keys.map((key) => $getNodeByKey(key)).filter((n): n is LexicalNode => n !== null),
        );
        const first = nodes[0];
        if (first === undefined) {
          return;
        }
        firstKey = first.getKey();
        if ($isTextNode(first)) {
          first.select(0, 0);
        } else if ($isElementNode(first)) {
          first.selectStart();
        } else {
          first.selectPrevious();
        }
      },
      { discrete: true },
    );
    if (firstKey === null) {
      return false;
    }
    editor.focus();
    const element = editor.getElementByKey(firstKey);
    if (element !== null && typeof element.scrollIntoView === 'function') {
      const reduced =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      element.scrollIntoView({ block: 'center', behavior: reduced ? 'instant' : 'smooth' });
    }
    return true;
  };

  const channel: DecisionChannel = createDecisionChannel(provider, {
    apply: (update, seq) => {
      const alreadyRecorded = decided.peek().some((entry) => entry.seq === seq);
      const before = alreadyRecorded
        ? []
        : editor.getEditorState().read(() =>
            orderedPending().map((d) => {
              const first = d.firstKey === null ? null : $getNodeByKey(d.firstKey);
              const block = first?.getTopLevelElement() ?? null;
              return {
                details: d,
                blockKey: block?.getKey() ?? null,
                blockText: block?.getTextContent() ?? null,
              };
            }),
          );
      Y.applyUpdate(doc, update, provider);
      if (alreadyRecorded) {
        return;
      }
      const settled = before.filter((entry) => !inNote(entry.details.id));
      const afterBlocks = new Map<string, string>();
      if (settled.length > 0) {
        editor.getEditorState().read(() => {
          for (const entry of settled) {
            if (entry.blockKey !== null && !afterBlocks.has(entry.blockKey)) {
              const block = $getNodeByKey(entry.blockKey);
              if (block !== null) {
                afterBlocks.set(entry.blockKey, block.getTextContent());
              }
            }
          }
        });
      }
      const verdict =
        settled.length > 0 ? inferRemoteVerdict(settled, afterBlocks) : ('decided' as const);
      recordDecided({
        seq,
        verdict,
        by: null,
        at: Math.floor(Date.now() / 1000),
        items: settled.map((entry) => toDecidedItem(entry.details)),
      });
    },
    landed: forgetHistory,
  });

  // Who is editing, the ids they mint and whose a suggestion is: from the
  // note's records, so a reload still knows its own suggestions.
  mode.author.value = personId;
  mode.createSuggestionID.value = () => {
    const id = newSuggestionId();
    minted.add(id);
    return id;
  };
  mode.isOwnSuggestion.value = (id, author) => {
    if (minted.has(id)) {
      return true;
    }
    const record = records.get(id);
    return record !== undefined && record.personId === author && isMine(record);
  };

  // The markup's descriptions name the author (re-assigned when names change,
  // which re-renders the leaves).
  const describeWith = () => {
    markup.describe.value = (kind, ids) =>
      `suggested ${kind} by ${[...new Set(ids.map((id) => authorOf(id).name))].join(', ')}`;
  };
  describeWith();
  markup.details.value = () => SUGGESTION_CARD_ID;

  const refresh = () => {
    records = readRecords(doc);
    registry = readRegistry(doc, localIdentity());
    describeWith();
    revision.value++;
  };
  let refreshQueued = false;
  const queueRefresh = () => {
    if (!refreshQueued) {
      refreshQueued = true;
      queueMicrotask(() => {
        refreshQueued = false;
        refresh();
      });
    }
  };
  const onPeople = (events: unknown, tr: Y.Transaction) => {
    void events;
    void tr;
    queueRefresh();
  };
  const people = doc.get(PEOPLE_ROOT);
  people.observe(onPeople);

  const suggesting = signal(false);
  const setSuggesting = (on: boolean) => {
    if (on && !editor.isEditable()) {
      say('This note is read only.');
      return;
    }
    suggesting.value = on;
    mode.suggesting.value = on;
    storeMode(noteId, on);
  };
  if (storedMode(noteId)) {
    suggesting.value = true;
    mode.suggesting.value = true;
  }

  // Ids this page minted that reach the document get their record, in a
  // transaction of its own once the editor's update is written, and again if
  // an undo brings one back without it. Records go only with decisions.
  const recordAdded = ({ added }: { added: ReadonlySet<string> }) => {
    const mine = [...added].filter((id) => minted.has(id) && !records.has(id));
    if (mine.length > 0) {
      queueMicrotask(() => {
        try {
          writeRecords(
            doc,
            mine.filter((id) => !readRecords(doc).has(id)),
            personId,
          );
        } catch {
          // A record that didn't write leaves the suggestion unattributed.
        }
      });
    }
  };

  const verdictWord = (verdict: Verdict) => (verdict === VERDICT_ACCEPT ? 'accepted' : 'rejected');

  /**
   * Commits one chunk: computes its update on this page's copy, sends it with
   * the copy's last decision, and on stale catches up and computes again
   * (waiting longer each time) until the room commits, denies or refuses it.
   * Ids no longer in the note are left out; null when none is left. Throws
   * DecisionUnavailable.
   */
  const commitChunk = async (
    verdict: Verdict,
    chunk: readonly string[],
  ): Promise<{
    status: 'allowed' | 'denied' | 'refused' | 'gone';
    ids: string[];
    held: Verdict[];
  }> => {
    const deadline = Date.now() + DECISION_TIMEOUT_MS;
    let wait = RETRY_MS;
    let ids = [...chunk];
    for (;;) {
      if (disposed) {
        return { status: 'refused', ids: [], held: [] };
      }
      const left = deadline - Date.now();
      if (left <= 0) {
        throw new DecisionUnavailable('timeout');
      }
      if (!provider.wsconnected || !provider.synced) {
        throw new DecisionUnavailable('offline');
      }
      const base = channel.seq();
      if (base === null) {
        if (!(await channel.reach(0, left))) {
          throw new DecisionUnavailable('timeout');
        }
        continue;
      }
      ids = ids.filter(inNote);
      const snapshots = ids
        .map((id) => details(id))
        .filter((d): d is SuggestionDetails => d !== null)
        .map(toDecidedItem);
      const update = ids.length === 0 ? null : computeDecision(doc, verdict, ids, writer);
      if (update === null) {
        return { status: 'gone', ids: [], held: [] };
      }
      const answer = await channel.decide({ verdict, base, ids, update }, left);
      if (disposed) {
        return { status: 'refused', ids: [], held: [] };
      }
      if (answer.status === DECIDED_ALLOWED) {
        // Committed and stored by the room before it answered: applied here as
        // the room's update (the provider's origin), so it is not sent again,
        // and nothing waits for an echo the room never sends.
        recordDecided({
          seq: answer.seq,
          verdict: verdict === VERDICT_ACCEPT ? 'accepted' : 'rejected',
          by: 'You',
          at: Math.floor(Date.now() / 1000),
          items: snapshots,
        });
        Y.applyUpdate(doc, update, provider);
        channel.committed(answer.seq);
        forgetHistory();
        return { status: 'allowed', ids, held: [] };
      }
      if (answer.status === DECIDED_DENIED) {
        return {
          status: 'denied',
          ids: answer.held.map((h) => h.id),
          held: answer.held.map((h) => h.verdict),
        };
      }
      if (answer.status !== DECIDED_STALE) {
        return { status: 'refused', ids, held: [] };
      }
      // Another decision went first: catch up to it, then compute again.
      await channel.reach(answer.seq, Math.max(0, deadline - Date.now()));
      await sleep(wait);
      wait = Math.min(wait * 2, 1200);
    }
  };

  const decide = async (verdict: Verdict, ids: readonly string[]) => {
    if (deciding.peek()) {
      return;
    }
    const unique = [...new Set(ids)];
    // Only ids jot mints can be sent; others (a raw writer's) are left alone.
    const wanted = unique.filter((id) => isSuggestionId(id));
    const unsendable = unique.length - wanted.length;
    if (wanted.length === 0) {
      if (unsendable > 0) {
        say(
          plural(
            unsendable,
            "suggestion can't be decided here",
            "suggestions can't be decided here",
          ) + '.',
        );
      }
      return;
    }
    if (!editor.isEditable()) {
      say('This note is read only.');
      return;
    }
    deciding.value = true;
    let allowed = 0;
    let gone = 0;
    let refused = 0;
    const denied: Verdict[] = [];
    let failed: 'offline' | 'timeout' | null = null;
    try {
      for (let i = 0; i < wanted.length && !disposed; i += MAX_DECISION_IDS) {
        let chunk = wanted.slice(i, i + MAX_DECISION_IDS);
        // A denial names the ids decided the other way: the rest are tried again.
        while (chunk.length > 0 && !disposed) {
          const result = await commitChunk(verdict, chunk);
          if (result.status === 'allowed') {
            allowed += result.ids.length;
            gone += chunk.length - result.ids.length;
            break;
          }
          if (result.status === 'gone') {
            gone += chunk.length;
            break;
          }
          if (result.status === 'refused') {
            refused += chunk.length;
            break;
          }
          denied.push(...result.held);
          chunk = chunk.filter((id) => !result.ids.includes(id));
        }
      }
    } catch (error) {
      failed = error instanceof DecisionUnavailable ? error.reason : 'timeout';
    } finally {
      deciding.value = false;
    }
    if (disposed) {
      return;
    }
    if (failed === 'offline') {
      say(
        allowed > 0
          ? `${plural(allowed, 'suggestion', 'suggestions')} ${verdictWord(verdict)}; the connection dropped before the rest.`
          : 'Deciding a suggestion needs a connection. Try again once the note is online.',
      );
    } else if (failed === 'timeout') {
      say(
        allowed > 0
          ? `${plural(allowed, 'suggestion', 'suggestions')} ${verdictWord(verdict)}; the note didn't answer for the rest. Try again.`
          : "The note didn't answer. Try again.",
      );
    } else if (denied.length > 0) {
      const other = verdictWord(denied[0]!);
      say(
        denied.length === 1 && wanted.length === 1
          ? `Someone already ${other} this suggestion, so it was left as it is.`
          : `${plural(denied.length, 'suggestion was', 'suggestions were')} already decided the other way and left as ${denied.length === 1 ? 'it is' : 'they are'}.`,
      );
    } else if (gone > 0 && allowed === 0) {
      say('This suggestion was already decided, or removed.');
    } else if (refused > 0) {
      say(
        allowed > 0
          ? `${plural(allowed, 'suggestion', 'suggestions')} ${verdictWord(verdict)}; the note couldn't record the rest.`
          : "The note couldn't record this decision. Try again in a minute.",
      );
    } else if (allowed > 0) {
      say(
        allowed === 1 && unsendable === 0
          ? `Suggestion ${verdictWord(verdict)}.`
          : `${plural(allowed, 'suggestion', 'suggestions')} ${verdictWord(verdict)}.`,
      );
    }
  };

  const decideAll = (verdict: Verdict) => decide(verdict, pending.peek());

  const next = () => editor.dispatchCommand(SELECT_NEXT_SUGGESTION_COMMAND, undefined);
  const previous = () => editor.dispatchCommand(SELECT_PREVIOUS_SUGGESTION_COMMAND, undefined);

  const caretIds = () => atSelection.peek()?.ids ?? [];

  // The box is the item's ::before: a press on it targets the <li> itself,
  // within the box's width (and 32px around it for touch), as the list
  // extension reads it; a press anywhere else on the line places the caret.
  const refuseCheck = (event: Event) => {
    const root = editor.getRootElement();
    if (
      !suggesting.peek() ||
      root === null ||
      !(event.target instanceof Node) ||
      !root.contains(event.target) ||
      !isCheckBoxPress(event)
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (event.type === 'click' || (event.type === 'pointerup' && isTouch(event))) {
      say(CHECK_REFUSAL);
    }
  };

  const focusIsOurs = (): boolean => {
    const active = document.activeElement;
    if (active === null || active === document.body) {
      return true;
    }
    if (
      active instanceof HTMLInputElement ||
      active instanceof HTMLTextAreaElement ||
      active instanceof HTMLSelectElement
    ) {
      return false;
    }
    const root = editor.getRootElement();
    return (
      (root !== null && root.contains(active)) ||
      active.closest(`#${SUGGESTION_CARD_ID}, [data-dock], [data-side-panel]`) !== null
    );
  };

  // ⌘⌥ (Ctrl+Alt elsewhere) with S: switch mode; N / P: next / previous;
  // A / R: accept / reject the suggestion at the caret. By key code, since
  // Option changes the character on a Mac.
  const onKeyDown = (event: KeyboardEvent) => {
    const primary = IS_APPLE ? event.metaKey : event.ctrlKey;
    // AltGr reaches a page as Ctrl+Alt on Windows: its characters (ą, ś, @)
    // are typing, never a shortcut. And only where the note has the focus:
    // the text, the card, the dock, the side panel.
    if (
      !primary ||
      !event.altKey ||
      event.shiftKey ||
      event.getModifierState('AltGraph') ||
      !focusIsOurs()
    ) {
      return;
    }
    const act = (fn: () => void) => {
      event.preventDefault();
      event.stopPropagation();
      fn();
    };
    switch (event.code) {
      case 'KeyS':
        act(() => setSuggesting(!suggesting.peek()));
        break;
      case 'KeyN':
        act(() => {
          if (!next()) {
            say('No more suggestions after this one.');
          }
        });
        break;
      case 'KeyP':
        act(() => {
          if (!previous()) {
            say('No suggestions before this one.');
          }
        });
        break;
      case 'KeyA':
      case 'KeyR': {
        const ids = caretIds();
        act(() => {
          if (deciding.peek()) {
            say('Still deciding the last one. Try again in a moment.');
            return;
          }
          if (ids.length === 0) {
            say('Move the caret into a suggestion first.');
          } else {
            void decide(event.code === 'KeyA' ? VERDICT_ACCEPT : VERDICT_REJECT, ids.slice(0, 1));
          }
        });
        break;
      }
    }
  };
  const target: EventTarget | null = typeof window === 'undefined' ? null : window;
  target?.addEventListener('keydown', onKeyDown as EventListener, true);

  const unregister = mergeRegister(
    editor.registerCommand(
      SUGGESTION_REFUSED_COMMAND,
      ({ reason }) => {
        say(REFUSALS[reason]);
        return true;
      },
      COMMAND_PRIORITY_LOW,
    ),
    registerSuggestionAtSelectionListener(editor, (current) => {
      atSelection.value = current;
    }),
    // A to-do's box toggles its item for real, outside any command Suggesting
    // mode intercepts: refused while suggesting, by pointer, touch and Space.
    // On the window, capturing, so it runs before the list's own listeners.
    (() => {
      const types = ['pointerdown', 'pointerup', 'mousedown', 'touchstart', 'click'] as const;
      for (const type of types) {
        target?.addEventListener(type, refuseCheck, { capture: true, passive: false });
      }
      return () => {
        for (const type of types) {
          target?.removeEventListener(type, refuseCheck, { capture: true });
        }
      };
    })(),
    editor.registerCommand(
      KEY_SPACE_COMMAND,
      (event) => {
        if (!suggesting.peek() || !isCheckItem(document.activeElement)) {
          return false;
        }
        event.preventDefault();
        say(CHECK_REFUSAL);
        return true;
      },
      COMMAND_PRIORITY_HIGH,
    ),
    registerMarkIDsListener(editor, SuggestedInsertionExtension, recordAdded),
    registerMarkIDsListener(editor, SuggestedDeletionExtension, recordAdded),
    observeRecords(doc, queueRefresh),
    // A note that turns read only leaves Suggesting mode's switch as it is
    // (the editor takes no edits either way); the dock disables it.
    editor.registerEditableListener(() => {
      revision.value++;
    }),
  );
  atSelection.value = editor.getEditorState().read(() => $getSuggestionAtSelection());

  return {
    suggesting,
    setSuggesting,
    pending,
    decided,
    atSelection,
    revision,
    notice,
    deciding,
    details,
    orderedPending,
    focus,
    decide,
    decideAll,
    next,
    previous,
    say,
    dispose: () => {
      disposed = true;
      target?.removeEventListener('keydown', onKeyDown as EventListener, true);
      people.unobserve(onPeople);
      unregister();
      channel.dispose();
    },
  };
}

const CHECK_REFUSAL = "Checking a to-do can't be suggested yet. Switch to Editing for that.";

function isTouch(event: Event): boolean {
  return (
    ('pointerType' in event && (event as PointerEvent).pointerType === 'touch') ||
    'touches' in event
  );
}

/** Whether a press lands on a to-do's box (the list extension's own hit test). */
function isCheckBoxPress(event: Event): boolean {
  const target = event.target;
  if (!isCheckItem(target)) {
    return false;
  }
  const item = target as HTMLElement;
  const first = item.firstElementChild;
  if (first !== null && (first.tagName === 'UL' || first.tagName === 'OL')) {
    return false;
  }
  let x: number | null = null;
  if ('clientX' in event) {
    x = (event as MouseEvent).clientX;
  } else if ('touches' in event && (event as TouchEvent).touches.length > 0) {
    x = (event as TouchEvent).touches[0]!.clientX;
  }
  if (x === null) {
    return false;
  }
  const rect = item.getBoundingClientRect();
  const box = parseFloat(getComputedStyle(item, '::before').width) || 0;
  const pad = isTouch(event) ? 32 : 0;
  return item.dir === 'rtl'
    ? x < rect.right + pad && x > rect.right - box - pad
    : x > rect.left - pad && x < rect.left + box + pad;
}

/** A to-do item's own element (its box is its ::before), not text inside it. */
function isCheckItem(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    target.tagName === 'LI' &&
    (target.classList.contains('jot-li-checked') || target.classList.contains('jot-li-unchecked'))
  );
}

/** "1 suggestion", "3 suggestions". */
export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The id of the review card, which every suggestion's `aria-details` names. */
export const SUGGESTION_CARD_ID = 'jot-suggestion-card';

const IS_APPLE = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** The shortcuts, as the dock and the card show them. */
export const SUGGESTION_KEYS = IS_APPLE
  ? { mode: '⌘⌥S', next: '⌘⌥N', previous: '⌘⌥P', accept: '⌘⌥A', reject: '⌘⌥R' }
  : {
      mode: 'Ctrl+Alt+S',
      next: 'Ctrl+Alt+N',
      previous: 'Ctrl+Alt+P',
      accept: 'Ctrl+Alt+A',
      reject: 'Ctrl+Alt+R',
    };

/** The same, for `aria-keyshortcuts`. */
export const SUGGESTION_ARIA_KEYS = IS_APPLE
  ? { mode: 'Meta+Alt+S', accept: 'Meta+Alt+A', reject: 'Meta+Alt+R' }
  : { mode: 'Control+Alt+S', accept: 'Control+Alt+A', reject: 'Control+Alt+R' };
