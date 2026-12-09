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
import { createYWriter, editYState, type YWriter } from '@lexical/y/headless';
import type { WebsocketProvider } from '@y/websocket';
import * as Y from '@y/y';
import {
  $getNodeByKey,
  COLLABORATION_TAG,
  COMMAND_PRIORITY_CRITICAL,
  COMMAND_PRIORITY_LOW,
  KEY_TAB_COMMAND,
  type LexicalEditor,
  type LexicalNode,
  mergeRegister,
} from 'lexical';

import { type DecisionResult, MAX_DECISION_IDS, type Verdict } from '../../../shared/decisions';
import {
  DECISION_ALLOW,
  DECISION_DENY,
  VERDICT_ACCEPT,
  VERDICT_REJECT,
} from '../../../shared/protocol';
import { jotNodesExtension } from '../../../shared/nodes';
import { SCHEMA_VERSION } from '../../../shared/schema';
import { localIdentity, localPersonId, readRegistry, type Registry } from '../blame/registry';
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
  formatting: "Formatting can't be suggested yet. Switch to Editing to format.",
  multiline: 'Only text on one line can be pasted as a suggestion.',
  unsupported: "That edit can't be recorded as a suggestion.",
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

/** Origin of a decision's write into the note: the binding reads it as a collaborator's. */
export const DECISION_ORIGIN = 'jot-decision';

/** Who this page's decisions are written as: one client id per note, continued. */
let decisionWriter: YWriter | null = null;

/**
 * Applies a decision the room allowed (D39) to the note's Y.Doc, not through
 * the page's editor: a headless edit of the note's state with the batch
 * functions, applied under DECISION_ORIGIN. The binding reads it as a
 * collaborator's change, so it is not on this page's undo stack: undo never
 * brings back a suggestion the room has decided, and never un-decides it
 * locally while the room holds its verdict. Returns false (writing nothing)
 * when the note can't take it.
 */
export function applyDecision(doc: Y.Doc, verdict: Verdict, ids: readonly string[]): boolean {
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
      { writer: decisionWriter },
    );
    if (update !== null) {
      Y.applyUpdate(doc, update, DECISION_ORIGIN);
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

export function createSuggestions({
  noteId,
  editor,
  doc,
  provider,
  personId = localPersonId(),
}: SuggestionsOptions): Suggestions {
  const mode = getExtensionDependencyFromEditor(editor, SuggestionExtension).output;
  const markup = getExtensionDependencyFromEditor(editor, SuggestionMarkupExtension).output;
  const insertions = getExtensionDependencyFromEditor(editor, SuggestedInsertionExtension).output;
  const deletions = getExtensionDependencyFromEditor(editor, SuggestedDeletionExtension).output;
  const channel: DecisionChannel = createDecisionChannel(provider);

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

  const authorOf = (id: string): { name: string; color: number | null; at: number } => {
    const record = records.get(id);
    if (record === undefined) {
      return minted.has(id)
        ? { name: 'You', color: null, at: 0 }
        : { name: 'Someone', color: null, at: 0 };
    }
    if (record.personId === personId) {
      return { name: 'You', color: registry.people.get(personId)?.color ?? null, at: record.at };
    }
    const person = registry.people.get(record.personId);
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
  mode.isOwnSuggestion.value = (id, author) =>
    minted.has(id) || records.get(id)?.personId === author;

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
  const people = doc.get('jot-people');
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
  const recordAdded = ({
    added,
    tags,
  }: {
    added: ReadonlySet<string>;
    tags: ReadonlySet<string>;
  }) => {
    if (tags.has(COLLABORATION_TAG)) {
      return;
    }
    const mine = [...added].filter((id) => minted.has(id) && !records.has(id));
    if (mine.length > 0) {
      queueMicrotask(() => {
        try {
          writeRecords(doc, mine, personId);
        } catch {
          // A record that didn't write leaves the suggestion unattributed.
        }
      });
    }
  };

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

  const apply = (verdict: Verdict, ids: readonly string[]): boolean =>
    ids.length === 0 || applyDecision(doc, verdict, ids);

  const verdictWord = (verdict: Verdict) => (verdict === VERDICT_ACCEPT ? 'accepted' : 'rejected');

  const decide = async (verdict: Verdict, ids: readonly string[]) => {
    const wanted = [...new Set(ids)];
    if (wanted.length === 0) {
      return;
    }
    if (!editor.isEditable()) {
      say('This note is read only.');
      return;
    }
    deciding.value = true;
    const results: DecisionResult[] = [];
    try {
      for (let i = 0; i < wanted.length; i += MAX_DECISION_IDS) {
        const answer = await channel.decide(
          verdict,
          wanted.slice(i, i + MAX_DECISION_IDS),
          DECISION_TIMEOUT_MS,
        );
        results.push(...answer.results);
      }
    } catch (error) {
      say(
        error instanceof DecisionUnavailable && error.reason === 'offline'
          ? 'Deciding a suggestion needs a connection. Try again once the note is online.'
          : "The note didn't answer. Try again.",
      );
      deciding.value = false;
      return;
    }
    deciding.value = false;
    const allowed = results.filter((r) => r.outcome === DECISION_ALLOW).map((r) => r.id);
    const denied = results.filter((r) => r.outcome === DECISION_DENY);
    const refused = results.length - allowed.length - denied.length;
    if (!editor.isEditable()) {
      say('This note turned read only before the decision could be applied.');
      return;
    }
    // One write for every allowed id: the batch functions decide insertions
    // before deletions, as the previews show.
    if (!apply(verdict, allowed)) {
      say("The decision couldn't be applied here. Reload, and decide it again.");
      return;
    }
    if (denied.length > 0) {
      const other = verdictWord(denied[0]!.verdict);
      say(
        denied.length === 1 && wanted.length === 1
          ? `Someone already ${other} this suggestion, so it was left as it is.`
          : `${denied.length} suggestions were already decided the other way and were left as they are.`,
      );
    } else if (refused > 0) {
      say("The note couldn't record this decision. Try again after a reload.");
    } else {
      say(
        allowed.length === 1
          ? `Suggestion ${verdictWord(verdict)}.`
          : `${allowed.length} suggestions ${verdictWord(verdict)}.`,
      );
    }
  };

  const decideAll = (verdict: Verdict) => decide(verdict, pending.peek());

  const next = () => editor.dispatchCommand(SELECT_NEXT_SUGGESTION_COMMAND, undefined);
  const previous = () => editor.dispatchCommand(SELECT_PREVIOUS_SUGGESTION_COMMAND, undefined);

  const caretIds = () => atSelection.peek()?.ids ?? [];

  // ⌘⌥ (Ctrl+Alt elsewhere) with S: switch mode; N / P: next / previous;
  // A / R: accept / reject the suggestion at the caret. By key code, since
  // Option changes the character on a Mac.
  const onKeyDown = (event: KeyboardEvent) => {
    const primary = IS_APPLE ? event.metaKey : event.ctrlKey;
    if (!primary || !event.altKey || event.shiftKey) {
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
    // Tab while Suggesting: TabIndentationExtension handles INDENT_CONTENT_COMMAND
    // at critical priority itself, so the library's refusal of it can lose and
    // the block is indented for real (a library issue, reported). jot refuses
    // the key first, and says so, rather than let an unrecorded edit through.
    editor.registerCommand(
      KEY_TAB_COMMAND,
      (event) => {
        if (!suggesting.peek()) {
          return false;
        }
        event.preventDefault();
        say("Indenting and tabs can't be suggested yet. Switch to Editing for those.");
        return true;
      },
      COMMAND_PRIORITY_CRITICAL,
    ),
    registerSuggestionAtSelectionListener(editor, (current) => {
      atSelection.value = current;
    }),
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
      target?.removeEventListener('keydown', onKeyDown as EventListener, true);
      people.unobserve(onPeople);
      unregister();
      channel.dispose();
    },
  };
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
