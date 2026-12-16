/**
 * Comment threads for one note page (D45): `@lexical/mark` (`MarkStateExtension`)
 * text anchors in `lexical-y`, thread data in the `jot-comments` Yjs root,
 * document-ordered thread list, orphaned-anchor handling, two-way navigation,
 * undo isolation (`COMMENTS_ORIGIN`), cap/read-only gating, and `⌘⌥M` /
 * `Ctrl+Alt+M`.
 */
import { getExtensionDependencyFromEditor, type ReadonlySignal, signal } from '@lexical/extension';
import {
  $addMarkID,
  $getMarkIDsAtSelection,
  $getSuggestionPreviewTextContent,
  MarkStateExtension,
} from '@lexical/mark';
import { type YBinding, type YCursor, YCollabExtension } from '@lexical/y';
import type * as Y from '@y/y';
import {
  $createRangeSelection,
  $getNodeByKey,
  $getSelection,
  $isRangeSelection,
  type LexicalEditor,
  type LexicalNode,
} from 'lexical';

import type { CapState } from '../../../shared/limits';
import { PEOPLE_ROOT } from '../../../shared/protocol';
import {
  localIdentity,
  localPersonId,
  ownClientClocks,
  ownClientIds,
  readRegistry,
  recordOwnClientClock,
  type Registry,
  writeLocalEntry,
} from '../blame/registry';
import { localUser, type PeerUser } from '../presence';
import { SUGGESTION_CARD_ID } from '../suggestions/controller';
import {
  COMMENTS_ORIGIN,
  type CommentThreadRecord,
  hasCommentRoom,
  newCommentId,
  normalizeBody,
  normalizeQuote,
  observeComments,
  readComments,
  writeReaction,
  writeReply,
  writeResolved,
  writeThread,
} from './store';

/** A pending new-comment selection captured before focus moves to the composer. */
export interface CommentDraft {
  cursor: YCursor | null;
  quote: string;
}

export interface CommentReplyView {
  id: string;
  author: string;
  avatarName: string;
  color: number | null;
  at: number;
  body: string;
  mine: boolean;
}

export interface CommentThreadView {
  id: string;
  author: string;
  color: number | null;
  at: number;
  quote: string;
  resolved: boolean;
  resolvedAt: number;
  resolvedBy: string | null;
  /** True when no leaf in the document carries this comment id anymore. */
  orphaned: boolean;
  firstKey: string | null;
  replies: readonly CommentReplyView[];
  plusOneCount: number;
  plusOneMine: boolean;
  plusOneNames: readonly string[];
}

export interface CommentNotice {
  seq: number;
  text: string;
}

export type CommentOpenReason = 'draft' | 'thread' | 'panel';

export interface Comments {
  threads: ReadonlySignal<readonly CommentThreadView[]>;
  openCount: ReadonlySignal<number>;
  focusedId: ReadonlySignal<string | null>;
  /** Increments on every explicit thread-focus request, even for the same id. */
  focusSeq: ReadonlySignal<number>;
  draft: ReadonlySignal<CommentDraft | null>;
  notice: ReadonlySignal<CommentNotice | null>;
  revision: ReadonlySignal<number>;
  setFocused(id: string | null): void;
  startDraft(): boolean;
  cancelDraft(): void;
  create(body: string, explicit?: CommentDraft): string | null;
  reply(id: string, body: string): boolean;
  togglePlusOne(id: string): boolean;
  setPlusOne(id: string, active: boolean): boolean;
  setResolved(id: string, resolved: boolean): boolean;
  jumpToAnchor(id: string): boolean;
  /** Returns open comment ids at the current selection (collapsed or range). */
  openIdsAtSelection(): string[];
  onRequestOpen(listener: (reason: CommentOpenReason) => void): () => void;
  requestOpen(reason: CommentOpenReason): void;
  canWrite(payloadText?: string): boolean;
  say(text: string): void;
  dispose(): void;
}

export interface CommentsOptions {
  editor: LexicalEditor;
  doc: Y.Doc;
  bytes?: ReadonlySignal<number>;
  cap?: ReadonlySignal<CapState>;
  personId?: string;
  user?: () => PeerUser;
  /** Attach the `⌘⌥M` / `Ctrl+Alt+M` window shortcut (true on a note page). */
  shortcuts?: boolean;
}

const IS_APPLE = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export const COMMENT_KEY_HINT = IS_APPLE ? '⌘⌥M' : 'Ctrl+Alt+M';
export const COMMENT_ARIA_KEY = IS_APPLE ? 'Meta+Alt+M' : 'Control+Alt+M';

function $sorted(nodes: LexicalNode[]): LexicalNode[] {
  return nodes.sort((a, b) => (a === b ? 0 : a.isBefore(b) ? -1 : 1));
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) {
    return false;
  }
  for (const item of a) {
    if (!b.has(item)) {
      return false;
    }
  }
  return true;
}

export function createComments({
  editor,
  doc,
  bytes = signal(0),
  cap = signal<CapState>('ok'),
  personId = localPersonId(),
  user = localUser,
  shortcuts = true,
}: CommentsOptions): Comments {
  let binding: YBinding | null = null;
  try {
    binding = getExtensionDependencyFromEditor(editor, YCollabExtension).output.collab.binding;
  } catch {
    // An editor without the binding (isolated unit tests): no YCursor.
  }
  const markOutput = getExtensionDependencyFromEditor(editor, MarkStateExtension).output;

  let disposed = false;
  let records: Map<string, CommentThreadRecord> = readComments(doc);
  let registry: Registry = readRegistry(doc, localIdentity());
  let shownOpenIds = new Set<string>();
  const threads = signal<readonly CommentThreadView[]>([]);
  const openCount = signal(0);
  const focusedId = signal<string | null>(null);
  const focusSeq = signal(0);
  const draft = signal<CommentDraft | null>(null);
  const notice = signal<CommentNotice | null>(null);
  const revision = signal(0);
  const openListeners = new Set<(reason: CommentOpenReason) => void>();
  let noticeSeq = 0;

  const say = (text: string) => {
    notice.value = { seq: ++noticeSeq, text };
  };

  // Track exact local clock bounds written by this browser under `doc.clientID`
  // so another peer reusing a retired client id at higher clocks fails the "You" check (D45).
  const onAfterTransaction = (tr: Y.Transaction) => {
    if (tr.local && tr.insertSet.clients.has(doc.clientID)) {
      const nextClock = tr.afterState.get(doc.clientID);
      if (nextClock !== undefined && nextClock > 0) {
        recordOwnClientClock(doc.clientID, nextClock);
      }
    }
  };
  doc.on('afterTransaction', onAfterTransaction);

  const isOwnClientClock = (client: number, clock: number): boolean => {
    if (clock < 0) {
      return false;
    }
    const bound = ownClientClocks().get(client);
    return bound !== undefined && clock < bound;
  };

  const isMine = (pid: string, client: number, clock: number): boolean =>
    pid === personId && isOwnClientClock(client, clock);

  const resolveAuthor = (
    pid: string,
    client: number,
    clock: number,
  ): { name: string; avatarName: string; color: number | null; mine: boolean } => {
    if (isMine(pid, client, clock)) {
      const myName = registry.people.get(personId)?.name ?? user().name;
      return {
        name: 'You',
        avatarName: myName || 'You',
        color: registry.people.get(personId)?.color ?? user().color,
        mine: true,
      };
    }
    // A stranger claiming this browser's person id under another client id is never "You".
    if (pid === personId) {
      return { name: 'Someone', avatarName: 'Someone', color: null, mine: false };
    }
    const person = registry.people.get(pid);
    const raw = person?.name?.trim() ?? '';
    // Reserve "You" strictly for verified local items so a peer named "You" cannot spoof it.
    const label = raw === '' || raw.toLowerCase() === 'you' ? 'Someone' : raw;
    return { name: label, avatarName: label, color: person?.color ?? null, mine: false };
  };

  const registerAuthor = () => {
    if (!ownClientIds().has(doc.clientID) || !readRegistry(doc).clients.has(doc.clientID)) {
      try {
        writeLocalEntry(doc, personId, user());
      } catch {
        // Never let registry writes block commenting.
      }
    }
  };

  const canWrite = (payloadText = ''): boolean =>
    editor.isEditable() && cap.peek() !== 'full' && hasCommentRoom(bytes.peek(), payloadText);

  const checkWritable = (payloadText = ''): boolean => {
    if (!editor.isEditable()) {
      say(cap.peek() === 'full' ? 'This note is full.' : 'This note is read only.');
      return false;
    }
    if (cap.peek() === 'full' || !hasCommentRoom(bytes.peek(), payloadText)) {
      say('This note is full.');
      return false;
    }
    return true;
  };

  const syncShownMarks = (nextOpenIds: Set<string>) => {
    if (sameSet(shownOpenIds, nextOpenIds)) {
      return;
    }
    shownOpenIds = nextOpenIds;
    markOutput.isMarkIDShown.value = (id: string) => shownOpenIds.has(id);
  };

  const rebuild = () => {
    if (disposed) {
      return;
    }
    records = readComments(doc);
    registry = readRegistry(doc, localIdentity());
    const markMap = markOutput.markIDNodeKeys.peek();

    const nextOpenIds = new Set<string>();
    const built = editor.getEditorState().read(() => {
      const items: { view: CommentThreadView; first: LexicalNode | null }[] = [];
      for (const record of records.values()) {
        if (!record.resolved) {
          nextOpenIds.add(record.id);
        }
        const keys = markMap.get(record.id) ?? [];
        const nodes = $sorted(
          keys
            .map((key) => $getNodeByKey(key))
            .filter((node): node is LexicalNode => node !== null && node.isAttached()),
        );
        const first = nodes[0] ?? null;
        const threadAuthor = resolveAuthor(record.personId, record.client, record.clock);
        const resolvedBy =
          record.resolved && record.resolvedBy !== null
            ? resolveAuthor(record.resolvedBy, record.resolvedByClient, record.resolvedByClock).name
            : null;
        const replies: CommentReplyView[] = record.replies.map((reply) => {
          const author = resolveAuthor(reply.personId, reply.client, reply.clock);
          return {
            id: reply.id,
            author: author.name,
            avatarName: author.avatarName,
            color: author.color,
            at: reply.at,
            body: reply.body,
            mine: author.mine,
          };
        });
        let plusOneMine = false;
        const plusOneNames: string[] = [];
        for (const reaction of record.reactions) {
          const author = resolveAuthor(reaction.personId, reaction.client, reaction.clock);
          if (author.mine) {
            plusOneMine = true;
          }
          plusOneNames.push(author.name);
        }
        items.push({
          first,
          view: {
            id: record.id,
            author: threadAuthor.name,
            color: threadAuthor.color,
            at: record.at,
            quote: record.quote,
            resolved: record.resolved,
            resolvedAt: record.resolvedAt,
            resolvedBy,
            orphaned: first === null,
            firstKey: first?.getKey() ?? null,
            replies,
            plusOneCount: record.reactions.length,
            plusOneMine,
            plusOneNames,
          },
        });
      }

      items.sort((a, b) => {
        if (a.first !== null && b.first !== null) {
          if (a.first !== b.first) {
            return a.first.isBefore(b.first) ? -1 : 1;
          }
        } else if (a.first !== null) {
          return -1;
        } else if (b.first !== null) {
          return 1;
        }
        return a.view.at - b.view.at || a.view.id.localeCompare(b.view.id);
      });

      return items.map((entry) => entry.view);
    });

    // Always keep `isMarkIDShown` synced with open threads (hides resolved threads cleanly).
    syncShownMarks(nextOpenIds);
    threads.value = built;
    openCount.value = nextOpenIds.size;
    if (focusedId.peek() !== null && !records.has(focusedId.peek()!)) {
      focusedId.value = null;
    }
    revision.value++;
  };

  let refreshQueued = false;
  const queueRefresh = () => {
    if (!refreshQueued && !disposed) {
      refreshQueued = true;
      queueMicrotask(() => {
        refreshQueued = false;
        rebuild();
      });
    }
  };

  // Start with explicit open-id filtering so stray/resolved marks never render on first paint.
  markOutput.isMarkIDShown.value = (id: string) => shownOpenIds.has(id);
  rebuild();

  const requestOpen = (reason: CommentOpenReason) => {
    for (const listener of openListeners) {
      listener(reason);
    }
  };

  const setFocused = (id: string | null) => {
    focusedId.value = id;
    if (id !== null) {
      focusSeq.value++;
    }
  };

  const startDraft = (): boolean => {
    if (!checkWritable()) {
      return false;
    }
    const quote = editor.getEditorState().read(() => {
      const selection = $getSelection();
      if (!$isRangeSelection(selection) || selection.isCollapsed()) {
        return '';
      }
      // Omit pending-deletion runs over a Suggesting replacement ("Q4", not "Q3Q4");
      // fall back to raw text if only a pending deletion is selected.
      const preview = normalizeQuote($getSuggestionPreviewTextContent(undefined, selection));
      return preview || normalizeQuote(selection.getTextContent());
    });
    if (quote === '') {
      return false;
    }
    const cursor = binding?.getCursor() ?? null;
    draft.value = { cursor, quote };
    return true;
  };

  const cancelDraft = () => {
    draft.value = null;
  };

  const create = (body: string, explicit?: CommentDraft): string | null => {
    const target = explicit ?? draft.peek();
    const cleaned = normalizeBody(body);
    if (target === null || cleaned === '') {
      return null;
    }
    if (!checkWritable(target.quote + cleaned)) {
      return null;
    }
    registerAuthor();
    const id = newCommentId();
    let written = false;
    // Wrap both the `@lexical/mark` anchor and `jot-comments` thread in ONE
    // transaction under `COMMENTS_ORIGIN`: atomic for remote peers, and outside
    // `@lexical/y`'s UndoManager so text undo is never polluted (D45).
    doc.transact(() => {
      if (target.cursor !== null && binding !== null) {
        editor.update(
          () => {
            const points = binding.$resolveCursor(target.cursor!);
            if (points === null) {
              return;
            }
            const range = $createRangeSelection();
            range.anchor.set(points.anchor.key, points.anchor.offset, points.anchor.type);
            range.focus.set(points.focus.key, points.focus.offset, points.focus.type);
            if (!range.isCollapsed()) {
              $addMarkID(id, range);
            }
          },
          { discrete: true },
        );
      } else if (binding === null) {
        editor.update(
          () => {
            const selection = $getSelection();
            if ($isRangeSelection(selection) && !selection.isCollapsed()) {
              $addMarkID(id, selection);
            }
          },
          { discrete: true },
        );
      }
      written = writeThread(doc, {
        id,
        personId,
        quote: target.quote,
        body: cleaned,
      });
    }, COMMENTS_ORIGIN);

    if (!written) {
      return null;
    }
    draft.value = null;
    focusedId.value = id;
    focusSeq.value++;
    rebuild();
    return id;
  };

  const reply = (id: string, body: string): boolean => {
    const cleaned = normalizeBody(body);
    if (cleaned === '') {
      return false;
    }
    if (!checkWritable(cleaned)) {
      return false;
    }
    registerAuthor();
    const ok = writeReply(doc, { threadId: id, personId, body: cleaned });
    if (ok) {
      rebuild();
    }
    return ok;
  };

  const setPlusOne = (id: string, active: boolean): boolean => {
    if (!checkWritable()) {
      return false;
    }
    registerAuthor();
    const ok = writeReaction(doc, { threadId: id, personId, active });
    if (ok) {
      rebuild();
    }
    return ok;
  };

  const togglePlusOne = (id: string): boolean => {
    const current = threads.peek().find((thread) => thread.id === id);
    if (current === undefined) {
      return false;
    }
    return setPlusOne(id, !current.plusOneMine);
  };

  const setResolved = (id: string, resolved: boolean): boolean => {
    if (!checkWritable()) {
      return false;
    }
    registerAuthor();
    const ok = writeResolved(doc, { threadId: id, resolved, personId });
    if (ok) {
      rebuild();
    }
    return ok;
  };

  const jumpToAnchor = (id: string): boolean => {
    const keys = markOutput.markIDNodeKeys.peek().get(id) ?? [];
    if (keys.length === 0) {
      return false;
    }
    const firstKey = editor.getEditorState().read(() => {
      const nodes = $sorted(
        keys
          .map((key) => $getNodeByKey(key))
          .filter((node): node is LexicalNode => node !== null && node.isAttached()),
      );
      return nodes[0]?.getKey() ?? null;
    });
    if (firstKey === null) {
      return false;
    }
    focusedId.value = id;
    focusSeq.value++;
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

  const openIdsAtSelection = (): string[] =>
    editor
      .getEditorState()
      .read(() => $getMarkIDsAtSelection())
      .filter((id) => shownOpenIds.has(id));

  const focusIsOurs = (): boolean => {
    if (document.querySelector('[data-side-panel="sheet"], [data-command-scrim]') !== null) {
      return false;
    }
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
      active.closest(`#${SUGGESTION_CARD_ID}, [data-dock], [data-side-panel="rail"]`) !== null
    );
  };

  // ⌘⌥M (Ctrl+Alt+M off Apple; AltGr ignored, blocked while modal sheet or ⌘K is open).
  const onKeyDown = (event: KeyboardEvent) => {
    const primary = IS_APPLE ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    if (
      !primary ||
      !event.altKey ||
      event.shiftKey ||
      event.getModifierState('AltGraph') ||
      event.code !== 'KeyM' ||
      !focusIsOurs()
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (!checkWritable()) {
      return;
    }
    if (startDraft()) {
      requestOpen('draft');
      return;
    }
    const atCaret = openIdsAtSelection();
    if (atCaret.length > 0) {
      setFocused(atCaret[0]!);
      requestOpen('thread');
      return;
    }
    say('Select text to comment first.');
    requestOpen('panel');
  };

  const target: EventTarget | null = shortcuts && typeof window !== 'undefined' ? window : null;
  target?.addEventListener('keydown', onKeyDown as EventListener, true);

  const stopComments = observeComments(doc, queueRefresh);
  const people = doc.get(PEOPLE_ROOT);
  const onPeople = () => queueRefresh();
  people.observe(onPeople);
  const stopMarks = markOutput.markIDNodeKeys.subscribe(queueRefresh);
  const stopEditable = editor.registerEditableListener(() => {
    if (!editor.isEditable()) {
      draft.value = null;
    }
    revision.value++;
  });
  const stopCap = cap.subscribe((value) => {
    if (value === 'full') {
      draft.value = null;
    }
    revision.value++;
  });

  return {
    threads,
    openCount,
    focusedId,
    focusSeq,
    draft,
    notice,
    revision,
    setFocused,
    startDraft,
    cancelDraft,
    create,
    reply,
    togglePlusOne,
    setPlusOne,
    setResolved,
    jumpToAnchor,
    openIdsAtSelection,
    onRequestOpen(listener) {
      openListeners.add(listener);
      return () => openListeners.delete(listener);
    },
    requestOpen,
    canWrite,
    say,
    dispose: () => {
      disposed = true;
      doc.off('afterTransaction', onAfterTransaction);
      target?.removeEventListener('keydown', onKeyDown as EventListener, true);
      openListeners.clear();
      stopComments();
      people.unobserve(onPeople);
      stopMarks();
      stopEditable();
      stopCap();
    },
  };
}
