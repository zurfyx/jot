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
  COLLABORATION_TAG,
  COMMAND_PRIORITY_HIGH,
  COMMAND_PRIORITY_LOW,
  KEY_SPACE_COMMAND,
  type LexicalEditor,
  type LexicalNode,
  mergeRegister,
} from 'lexical';

import {
  type DecidedAnswer,
  decisionSeqOf,
  DECISIONS_SEQ_KEY,
  isSuggestionId,
  type LoggedDecision,
  MAX_DECISION_IDS,
  type Verdict,
} from '../../../shared/decisions';
import {
  DECIDE_DONE,
  DECIDE_PENDING,
  DECIDE_REFUSED,
  DECISION_ALLOW,
  DECISION_DENY,
  DECISION_MISSING,
  DECISIONS_ROOT,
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
  deleteRecords,
  newSuggestionId,
  observeRecords,
  readRecords,
  type SuggestionRecord,
  writeRecords,
} from './records';
import { guardUndoAgainstDecisions } from './undo';

/** What a suggestion does: a replacement is a deletion and an insertion under one id. */
export type SuggestionKindLabel = 'insertion' | 'deletion' | 'replacement';

/** One suggestion, as the card and the live region tell it. */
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
  /** The first leaf's node key, to place the card. */
  firstKey: string | null;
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
  /** The suggestions at the caret (`@lexical/mark`'s), or null. */
  atSelection: ReadonlySignal<SuggestionAtSelection | null>;
  /** Changes when records or names change: the card reads details again. */
  revision: ReadonlySignal<number>;
  notice: ReadonlySignal<SuggestionNotice | null>;
  /** A decision is on its way to the room. */
  deciding: ReadonlySignal<boolean>;
  details(id: string): SuggestionDetails | null;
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

/** Who this page's decisions are written as: one client id per note, continued. */
let decisionWriter: YWriter | null = null;

/** The last decision a copy of the note holds (DECISIONS_ROOT; 0: none). */
export function appliedDecision(doc: Y.Doc): number {
  return decisionSeqOf(doc.get(DECISIONS_ROOT).getAttr(DECISIONS_SEQ_KEY));
}

/**
 * Applies decision `seq` the room granted (D39) to the note's Y.Doc, not
 * through the page's editor: a headless edit of the note's state with the
 * batch functions (insertions before deletions, as the previews show), which
 * in the same Yjs transaction records `seq` in DECISIONS_ROOT and deletes the
 * decided suggestions' records. It is applied under `origin`: the binding
 * reads it as a collaborator's change, so it is on no undo stack, and the
 * offline session stores it as this page's own (an origin naming the binding).
 * Returns false (writing nothing) when the note can't take it.
 */
export function applyDecision(
  doc: Y.Doc,
  verdict: Verdict,
  ids: readonly string[],
  seq: number,
  origin: unknown = null,
): boolean {
  decisionWriter ??= createYWriter('jot decisions');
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
        writer: decisionWriter,
        allowedRoots: [DEFAULT_ROOT_NAME, DECISIONS_ROOT, SUGGESTIONS_ROOT],
        transact: (copy) => {
          copy.get(DECISIONS_ROOT).setAttr(DECISIONS_SEQ_KEY, seq);
          const records = copy.get(SUGGESTIONS_ROOT);
          for (const id of ids) {
            if (records.hasAttr(id)) {
              records.deleteAttr(id);
            }
          }
        },
      },
    );
    if (update !== null) {
      Y.applyUpdate(doc, update, origin);
    }
    return true;
  } catch (error) {
    console.warn('jot: a decision could not be applied', error);
    return false;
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

/** How long to wait before asking the room again (RETRY). */
const RETRY_MS = 250;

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
  // The binding's own applied writes, by the library's convention: the
  // offline session stores them as this page's edits (D38).
  const decisionOrigin = binding === null ? 'jot-decision' : { binding, decision: true };
  let disposed = false;
  const mode = getExtensionDependencyFromEditor(editor, SuggestionExtension).output;
  const markup = getExtensionDependencyFromEditor(editor, SuggestionMarkupExtension).output;
  const insertions = getExtensionDependencyFromEditor(editor, SuggestedInsertionExtension).output;
  const deletions = getExtensionDependencyFromEditor(editor, SuggestedDeletionExtension).output;
  const channel: DecisionChannel = createDecisionChannel(provider, (answer) => {
    if (answer.status === DECIDE_PENDING) {
      void applyPendingWhenSynced(answer.pending);
    }
  });

  let records: Map<string, SuggestionRecord> = readRecords(doc);
  let registry: Registry = readRegistry(doc, localIdentity());
  const minted = new Set<string>();
  const revision = signal(0);
  const notice = signal<SuggestionNotice | null>(null);
  const atSelection = signal<SuggestionAtSelection | null>(null);
  const deciding = signal(false);
  let noticeSeq = 0;
  const say = (text: string) => {
    notice.value = { seq: ++noticeSeq, text };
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
  // transaction of their own once the editor's update is written.
  // Ids of this page's that leave the document (undone, or deleted by their
  // author) take their record with them; a redo brings both back. A decided
  // id's record goes in the decision's own write.
  const recordAdded = ({
    added,
    removed,
    tags,
  }: {
    added: ReadonlySet<string>;
    removed: ReadonlySet<string>;
    tags: ReadonlySet<string>;
  }) => {
    if (tags.has(COLLABORATION_TAG)) {
      return;
    }
    const mine = [...added].filter((id) => minted.has(id) && !records.has(id));
    const gone = [...removed].filter((id) => {
      const record = records.get(id);
      return (minted.has(id) || (record !== undefined && isMine(record))) && !inNote(id);
    });
    if (mine.length > 0 || gone.length > 0) {
      queueMicrotask(() => {
        try {
          writeRecords(doc, mine, personId);
          deleteRecords(
            doc,
            gone.filter((id) => !inNote(id)),
          );
        } catch {
          // A record that didn't write leaves the suggestion unattributed.
        }
      });
    }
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

  const verdictWord = (verdict: Verdict) => (verdict === VERDICT_ACCEPT ? 'accepted' : 'rejected');

  /**
   * Applies granted decisions this copy misses, in order: each only on a copy
   * that holds the one before it. Returns whether every one is now held.
   */
  const applyPending = (entries: readonly LoggedDecision[]): boolean => {
    for (const entry of entries) {
      const held = appliedDecision(doc);
      if (entry.seq <= held) {
        continue;
      }
      if (
        entry.seq !== held + 1 ||
        !applyDecision(doc, entry.verdict, entry.ids, entry.seq, decisionOrigin)
      ) {
        return false;
      }
    }
    return true;
  };

  /** Granted decisions the room sends on connect: applied once this page has synced. */
  const applyPendingWhenSynced = async (entries: readonly LoggedDecision[]) => {
    const deadline = Date.now() + DECISION_TIMEOUT_MS;
    while (!disposed && !provider.synced && Date.now() < deadline) {
      await sleep(RETRY_MS);
    }
    if (!disposed && provider.synced && editor.isEditable()) {
      applyPending(entries);
    }
  };

  /**
   * Asks the room to decide one chunk, and applies what it grants: asks again
   * while this copy (or the room's) misses the last decision, applies the
   * pending decisions the room hands over first. Throws DecisionUnavailable.
   */
  const decideChunk = async (verdict: Verdict, ids: readonly string[]): Promise<DecidedAnswer> => {
    const deadline = Date.now() + DECISION_TIMEOUT_MS;
    for (;;) {
      const left = deadline - Date.now();
      if (left <= 0) {
        throw new DecisionUnavailable('timeout');
      }
      const answer = await channel.decide(verdict, ids, appliedDecision(doc), left);
      if (disposed) {
        return answer;
      }
      if (answer.status === DECIDE_DONE || answer.status === DECIDE_REFUSED) {
        return answer;
      }
      if (answer.status === DECIDE_PENDING) {
        applyPending(answer.pending);
      }
      await sleep(RETRY_MS);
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
    const denied: { verdict: Verdict }[] = [];
    let missing: Verdict | null | 'gone' = null;
    let refused = 0;
    let failed: 'offline' | 'timeout' | 'apply' | null = null;
    try {
      for (let i = 0; i < wanted.length && !disposed; i += MAX_DECISION_IDS) {
        const chunk = wanted.slice(i, i + MAX_DECISION_IDS);
        const answer = await decideChunk(verdict, chunk);
        if (disposed) {
          break;
        }
        if (answer.status === DECIDE_REFUSED) {
          refused += chunk.length;
          continue;
        }
        const granted = answer.results.filter((r) => r.outcome === DECISION_ALLOW).map((r) => r.id);
        if (answer.seq > 0) {
          // Every chunk is applied as it is granted: a later chunk that fails
          // leaves the earlier ones applied.
          if (!applyDecision(doc, verdict, granted, answer.seq, decisionOrigin)) {
            failed = 'apply';
            break;
          }
          allowed += granted.length;
        }
        for (const result of answer.results) {
          if (result.outcome === DECISION_DENY) {
            denied.push(result);
          } else if (result.outcome === DECISION_MISSING) {
            missing = result.verdict === verdict ? (missing ?? 'gone') : result.verdict;
          } else if (result.outcome !== DECISION_ALLOW) {
            refused++;
          }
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
    } else if (failed === 'apply') {
      say("The decision couldn't be applied here. Reload, and decide it again.");
    } else if (denied.length > 0) {
      const other = verdictWord(denied[0]!.verdict);
      say(
        denied.length === 1 && wanted.length === 1
          ? `Someone already ${other} this suggestion, so it was left as it is.`
          : `${plural(denied.length, 'suggestion was', 'suggestions were')} already decided the other way and left as they are.`,
      );
    } else if (missing !== null && allowed === 0) {
      say(
        missing === 'gone'
          ? 'This suggestion was already decided, or removed.'
          : `Someone already ${verdictWord(missing)} this suggestion, so it was left as it is.`,
      );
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

  // The box is the item's ::before: a press on it targets the <li> itself.
  const refuseCheck = (event: Event) => {
    if (!suggesting.peek() || !isCheckItem(event.target)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (event.type === 'click') {
      say(CHECK_REFUSAL);
    }
  };

  const focusIsOurs = (): boolean => {
    const active = document.activeElement;
    if (active === null || active === document.body) {
      return true;
    }
    const root = editor.getRootElement();
    return (
      (root !== null && root.contains(active)) ||
      active.closest(`#${SUGGESTION_CARD_ID}, [data-dock]`) !== null
    );
  };

  // ⌘⌥ (Ctrl+Alt elsewhere) with S: switch mode; N / P: next / previous;
  // A / R: accept / reject the suggestion at the caret. By key code, since
  // Option changes the character on a Mac.
  const onKeyDown = (event: KeyboardEvent) => {
    const primary = IS_APPLE ? event.metaKey : event.ctrlKey;
    // AltGr reaches a page as Ctrl+Alt on Windows: its characters (ą, ś, @)
    // are typing, never a shortcut. And only where the note has the focus:
    // the text, the card, the dock.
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
    // mode intercepts: refused while suggesting, by pointer and by Space.
    editor.registerRootListener((root, previous) => {
      previous?.removeEventListener('click', refuseCheck, true);
      previous?.removeEventListener('pointerdown', refuseCheck, true);
      previous?.removeEventListener('mousedown', refuseCheck, true);
      root?.addEventListener('click', refuseCheck, true);
      root?.addEventListener('pointerdown', refuseCheck, true);
      root?.addEventListener('mousedown', refuseCheck, true);
    }),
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
    // Decisions are final on this page's undo, its own and others' (D39).
    guardUndoAgainstDecisions(doc, () => binding?.undoManager ?? null),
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
    atSelection,
    revision,
    notice,
    deciding,
    details,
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
