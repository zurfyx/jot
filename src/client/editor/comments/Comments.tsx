/**
 * Comments UI (D45):
 * - `CommentsSurface`: floating "Comment" button near non-empty selections
 *   (clear of Suggesting's review card and Ask AI; hides on collapse, blur,
 *   and Suggesting refusals), editor-mark click -> open thread, active thread
 *   CSS Custom Highlight (`::highlight(jot-comment-active)`), and status notices.
 * - `CommentsTab`: the side panel's first tab (`Comments · Suggestions · AI`),
 *   with Open / Resolved filter, focused new-comment composer, document-ordered
 *   thread cards, orphaned-anchor label, inline reply box, idempotent `+1` pill,
 *   Resolve / Reopen, and clean empty state.
 */
import { getExtensionDependencyFromEditor, signal } from '@lexical/extension';
import { MarkStateExtension, SUGGESTION_REFUSED_COMMAND } from '@lexical/mark';
import * as stylex from '@stylexjs/stylex';
import { COMMAND_PRIORITY_NORMAL } from 'lexical';
import {
  type FormEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { colors, motion } from '../../theme/tokens.stylex';
import { askUi } from '../ai/AskAI';
import { highlightsSupported } from '../blame/highlights';
import { dockButton, panelButton } from '../dock.styles';
import { ago } from '../format';
import { Icon } from '../icons';
import { initial, peerStyle } from '../people';
import type { NoteSession } from '../session';
import { PANEL_WIDTH, useDesktopPanel } from '../SidePanel';
import { SUGGESTION_CARD_ID } from '../suggestions/controller';
import { useEditable, useSignal } from '../useSignal';
import {
  COMMENT_ARIA_KEY,
  COMMENT_KEY_HINT,
  type CommentDraft,
  type CommentThreadView,
} from './controller';
import { MAX_BODY_CHARS } from './store';

/** The CSS Custom Highlight name for the currently focused comment thread. */
export const ACTIVE_COMMENT_HIGHLIGHT = 'jot-comment-active';

const TOP_BAR = 60;
const EDGE = 8;
const GAP = 8;

interface ChipBox {
  top: number;
  left: number;
}

/** Places the floating Comment chip below the selection (flipping above near the dock). */
export function placeSelectionChip({
  selection,
  chipWidth,
  chipHeight,
  viewportWidth,
  viewportHeight,
  dockTop,
}: {
  selection: { top: number; bottom: number; left: number; right: number; width: number };
  chipWidth: number;
  chipHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  dockTop: number;
}): ChipBox {
  const maxLeft = Math.max(EDGE, viewportWidth - chipWidth - EDGE);
  const centeredLeft = Math.max(
    EDGE,
    Math.min(selection.left + selection.width / 2 - chipWidth / 2, maxLeft),
  );
  const bottomLimit = Math.min(viewportHeight - EDGE, dockTop - GAP);

  const aboveTop = selection.top - chipHeight - GAP;
  const belowTop = selection.bottom + GAP;

  const fitsAbove = aboveTop >= TOP_BAR;
  const fitsBelow = belowTop + chipHeight <= bottomLimit;

  // Prefer below the selection: clear of the previous line (e.g. a title) and
  // clear of native touch callouts that appear above selected text on phones.
  const top = fitsBelow
    ? belowTop
    : fitsAbove
      ? aboveTop
      : Math.max(TOP_BAR, Math.min(belowTop, bottomLimit - chipHeight));
  return { top, left: centeredLeft };
}

const fadeIn = stylex.keyframes({ from: { opacity: 0 } });
const rise = stylex.keyframes({ from: { opacity: 0, transform: 'translateY(4px)' } });

const surfaceStyles = stylex.create({
  chipWrap: {
    position: 'fixed',
    zIndex: 27,
    display: 'flex',
    alignItems: 'center',
    padding: 3,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: colors['--rule'],
    borderRadius: 10,
    backgroundColor: colors['--bg'],
    boxShadow: `0 8px 24px ${colors['--shadow-soft']}`,
    animationName: fadeIn,
    animationDuration: motion['--enter'],
    animationTimingFunction: motion['--ease'],
  },
  chipButton: {
    height: 30,
    gap: 6,
    paddingInline: 9,
    fontSize: 13,
    whiteSpace: 'nowrap',
  },
  chipKeys: {
    display: { default: 'inline', '@media (max-width: 640px)': 'none' },
    color: colors['--muted'],
    fontSize: 12,
    fontWeight: 500,
  },
  noticeWrap: {
    position: 'fixed',
    right: 0,
    bottom: 'calc(max(18px, env(safe-area-inset-bottom)) + 58px)',
    left: 0,
    zIndex: 26,
    display: 'flex',
    justifyContent: 'center',
    paddingInline: 12,
    pointerEvents: 'none',
  },
  noticeWrapPanel: {
    right: 360,
  },
  notice: {
    maxWidth: 440,
    paddingBlock: 7,
    paddingInline: 12,
    borderRadius: 10,
    backgroundColor: colors['--btn'],
    color: colors['--btn-ink'],
    fontSize: '13px',
    lineHeight: 1.4,
    boxShadow: `0 8px 24px ${colors['--shadow-soft']}`,
    animationName: rise,
    animationDuration: motion['--enter'],
    animationTimingFunction: motion['--ease'],
  },
});

/**
 * Over the note's surface: selection Comment button, editor mark click
 * navigation, active thread highlight, and status notices.
 */
const NEVER_ASK = signal(false);

export function CommentsSurface({ session }: { session: NoteSession }) {
  const { comments, editor } = session;
  const editable = useEditable(editor);
  const cap = useSignal(session.cap);
  const askOpen = useSignal(session.snapshot ? NEVER_ASK : askUi(session).open);
  const draft = useSignal(comments.draft);
  const focusedId = useSignal(comments.focusedId);
  const threads = useSignal(comments.threads);
  const notice = useSignal(comments.notice);
  const desktopPanel = useDesktopPanel();

  const chipRef = useRef<HTMLDivElement>(null);
  const pressingChipRef = useRef(false);
  const suppressedRef = useRef(false);
  const [chipPos, setChipPos] = useState<ChipBox | null>(null);
  const [hiddenNotice, setHiddenNotice] = useState(0);

  const canComment = !session.snapshot && editable && cap !== 'full' && !askOpen && draft === null;

  // Hide the floating chip immediately if Suggesting mode refuses an edit.
  useEffect(
    () =>
      editor.registerCommand(
        SUGGESTION_REFUSED_COMMAND,
        () => {
          suppressedRef.current = true;
          setChipPos(null);
          return false;
        },
        COMMAND_PRIORITY_NORMAL,
      ),
    [editor],
  );

  // Measure and place the floating Comment button whenever selection moves.
  const updateChip = useCallback(() => {
    if (!canComment || suppressedRef.current) {
      setChipPos(null);
      return;
    }
    // Step out of the way whenever a dock menu, dialog, modal sheet, or
    // Suggesting review card is open (Ask AI is gated by `canComment`; ⌘⌥M and
    // ⌘K → Add comment still work).
    if (
      document.querySelector(
        `[data-side-panel="sheet"], [data-command-scrim], [role="menu"], [role="dialog"], #${SUGGESTION_CARD_ID}`,
      ) !== null
    ) {
      setChipPos(null);
      return;
    }
    const root = editor.getRootElement();
    const active = document.activeElement;
    // Keep the chip hidden whenever focus is outside the editor (e.g. blurred to the dock).
    if (
      root === null ||
      active === null ||
      (!root.contains(active) && !(chipRef.current?.contains(active) ?? false))
    ) {
      setChipPos(null);
      return;
    }
    const sel = window.getSelection();
    if (sel === null || sel.isCollapsed || sel.rangeCount === 0 || sel.toString().trim() === '') {
      setChipPos(null);
      return;
    }
    const range = sel.getRangeAt(0);
    if (!root.contains(range.commonAncestorContainer)) {
      setChipPos(null);
      return;
    }
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setChipPos(null);
      return;
    }
    const dockRect = document.querySelector('[data-dock]')?.getBoundingClientRect();
    const chipWidth = chipRef.current?.offsetWidth ?? 138;
    const chipHeight = chipRef.current?.offsetHeight ?? 38;
    const availableWidth = document.documentElement.clientWidth - (desktopPanel ? PANEL_WIDTH : 0);
    const next = placeSelectionChip({
      selection: rect,
      chipWidth,
      chipHeight,
      viewportWidth: availableWidth,
      viewportHeight: window.innerHeight,
      dockTop: dockRect?.top ?? window.innerHeight,
    });
    setChipPos((prev) =>
      prev !== null && Math.abs(prev.top - next.top) < 1 && Math.abs(prev.left - next.left) < 1
        ? prev
        : next,
    );
  }, [canComment, editor, desktopPanel]);

  useLayoutEffect(() => {
    if (!canComment) {
      return;
    }
    let frame = 0;
    const schedule = () => {
      if (frame === 0) {
        frame = requestAnimationFrame(() => {
          frame = 0;
          updateChip();
        });
      }
    };
    const onSelectionChange = () => {
      suppressedRef.current = false;
      schedule();
    };
    const onFocusOut = (event: FocusEvent) => {
      const next = event.relatedTarget;
      if (pressingChipRef.current || (next instanceof Node && chipRef.current?.contains(next))) {
        return;
      }
      setChipPos(null);
    };
    const stopUpdates = editor.registerUpdateListener(schedule);
    const stopRoot = editor.registerRootListener((root, previous) => {
      previous?.removeEventListener('focusout', onFocusOut);
      root?.addEventListener('focusout', onFocusOut);
    });
    document.addEventListener('selectionchange', onSelectionChange);
    document.addEventListener('focusin', schedule);
    document.addEventListener('click', schedule, true);
    window.addEventListener('scroll', schedule, { capture: true, passive: true });
    window.addEventListener('resize', schedule);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      stopUpdates();
      stopRoot();
      editor.getRootElement()?.removeEventListener('focusout', onFocusOut);
      document.removeEventListener('selectionchange', onSelectionChange);
      document.removeEventListener('focusin', schedule);
      document.removeEventListener('click', schedule, true);
      window.removeEventListener('scroll', schedule, true);
      window.removeEventListener('resize', schedule);
    };
  }, [canComment, editor, updateChip]);

  // Once the chip mounts, re-measure with its real rendered width so placement is exact.
  const chipShown = canComment && chipPos !== null;
  useLayoutEffect(() => {
    if (!chipShown) {
      return;
    }
    const id = requestAnimationFrame(() => updateChip());
    return () => cancelAnimationFrame(id);
  }, [chipShown, updateChip]);

  // Clicking highlighted comment text in the editor opens the Comments tab on that thread.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) {
        return;
      }
      const sel = window.getSelection();
      if (sel !== null && !sel.isCollapsed) {
        return;
      }
      const target = event.target;
      const marked = target instanceof Element ? target.closest('[data-lexical-mark-ids]') : null;
      if (marked === null) {
        return;
      }
      const ids = (marked.getAttribute('data-lexical-mark-ids') ?? '').split(/\s+/).filter(Boolean);
      const openThreads = comments.threads.peek().filter((t) => !t.resolved);
      const openSet = new Set(openThreads.map((t) => t.id));
      const matching = ids.filter((id) => openSet.has(id));
      if (matching.length === 0) {
        return;
      }
      const current = comments.focusedId.peek();
      const chosen =
        matching.length > 1 && current !== null && matching.includes(current)
          ? matching[(matching.indexOf(current) + 1) % matching.length]!
          : matching[0]!;
      comments.setFocused(chosen);
      comments.requestOpen('thread');
    };
    const stopRoot = editor.registerRootListener((root, previous) => {
      previous?.removeEventListener('click', onClick);
      root?.addEventListener('click', onClick);
    });
    return () => {
      stopRoot();
      editor.getRootElement()?.removeEventListener('click', onClick);
    };
  }, [editor, comments]);

  // Paint the focused comment thread's active highlight without touching Lexical's DOM.
  useEffect(() => {
    if (!highlightsSupported()) {
      return;
    }
    const markOutput = getExtensionDependencyFromEditor(editor, MarkStateExtension).output;
    const paint = () => {
      const id = comments.focusedId.peek();
      const thread = id === null ? undefined : comments.threads.peek().find((t) => t.id === id);
      if (id === null || thread === undefined || thread.resolved) {
        CSS.highlights.delete(ACTIVE_COMMENT_HIGHLIGHT);
        return;
      }
      const keys = markOutput.markIDNodeKeys.peek().get(id) ?? [];
      const ranges: Range[] = [];
      for (const key of keys) {
        const element = editor.getElementByKey(key);
        if (element !== null && element.isConnected) {
          const range = document.createRange();
          range.selectNodeContents(element);
          ranges.push(range);
        }
      }
      if (ranges.length === 0) {
        CSS.highlights.delete(ACTIVE_COMMENT_HIGHLIGHT);
      } else {
        CSS.highlights.set(ACTIVE_COMMENT_HIGHLIGHT, new Highlight(...ranges));
      }
    };
    paint();
    const stopFocus = comments.focusedId.subscribe(paint);
    const stopThreads = comments.threads.subscribe(paint);
    const stopMarks = markOutput.markIDNodeKeys.subscribe(paint);
    const stopUpdates = editor.registerUpdateListener(paint);
    return () => {
      stopFocus();
      stopThreads();
      stopMarks();
      stopUpdates();
      CSS.highlights.delete(ACTIVE_COMMENT_HIGHLIGHT);
    };
  }, [editor, comments, focusedId, threads]);

  // Auto-hide comment notices after 4 s.
  useEffect(() => {
    if (notice === null) {
      return;
    }
    const timer = setTimeout(() => setHiddenNotice(notice.seq), 4000);
    return () => clearTimeout(timer);
  }, [notice]);
  const shownNotice = notice !== null && notice.seq !== hiddenNotice ? notice : null;

  return (
    <>
      {canComment && chipPos !== null && (
        <div
          ref={chipRef}
          {...stylex.props(surfaceStyles.chipWrap)}
          style={{ top: chipPos.top, left: chipPos.left }}
          data-own-press=""
          data-testid="selection-comment-wrap"
        >
          <button
            type="button"
            {...stylex.props(dockButton.base, surfaceStyles.chipButton)}
            aria-keyshortcuts={COMMENT_ARIA_KEY}
            data-testid="selection-comment"
            onMouseDown={(event) => event.preventDefault()}
            onPointerDown={() => {
              pressingChipRef.current = true;
            }}
            onPointerUp={() => {
              pressingChipRef.current = false;
            }}
            onPointerCancel={() => {
              pressingChipRef.current = false;
            }}
            onClick={() => {
              pressingChipRef.current = false;
              if (comments.startDraft()) {
                setChipPos(null);
                comments.requestOpen('draft');
              }
            }}
          >
            <Icon name="comment" />
            Comment
            <span {...stylex.props(surfaceStyles.chipKeys)}>{COMMENT_KEY_HINT}</span>
          </button>
        </div>
      )}
      <div
        {...stylex.props(surfaceStyles.noticeWrap, desktopPanel && surfaceStyles.noticeWrapPanel)}
        role="status"
        data-testid="comment-status"
      >
        {shownNotice !== null && (
          <p
            key={shownNotice.seq}
            {...stylex.props(surfaceStyles.notice)}
            data-testid="comment-notice"
          >
            {shownNotice.text}
          </p>
        )}
      </div>
    </>
  );
}

/* ---------- Comments tab inside SidePanel ---------- */

const tabStyles = stylex.create({
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
  },
  filterBar: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    paddingInline: 4,
  },
  filter: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    height: 28,
    paddingInline: 10,
    borderRadius: 7,
    color: { default: colors['--muted'], ':hover': colors['--ink'] },
    backgroundColor: { default: 'transparent', ':hover': colors['--hover'] },
    fontSize: 12.5,
    fontWeight: 600,
    cursor: 'pointer',
  },
  filterOn: {
    color: { default: colors['--ink'], ':hover': colors['--ink'] },
    backgroundColor: { default: colors['--hover'], ':hover': colors['--hover'] },
  },
  filterCount: {
    color: colors['--muted'],
    fontWeight: 500,
    fontVariantNumeric: 'tabular-nums',
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    margin: 0,
    padding: 0,
    listStyleType: 'none',
  },
  composerCard: {
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
    paddingBlock: 12,
    paddingInline: 12,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: colors['--rule-strong'],
    borderRadius: 10,
    backgroundColor: colors['--bg'],
    boxShadow: `0 6px 20px ${colors['--shadow-soft']}`,
  },
  textarea: {
    width: '100%',
    minHeight: 68,
    paddingBlock: 8,
    paddingInline: 10,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: { default: colors['--rule'], ':focus': colors['--rule-strong'] },
    borderRadius: 8,
    backgroundColor: colors['--bg'],
    color: colors['--ink'],
    fontFamily: 'inherit',
    fontSize: 13.5,
    lineHeight: 1.45,
    resize: 'vertical',
    outlineStyle: 'none',
    '::placeholder': { color: colors['--muted'] },
  },
  composerFoot: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 6,
  },
  charCount: {
    marginRight: 'auto',
    color: colors['--muted'],
    fontSize: 11.5,
    fontVariantNumeric: 'tabular-nums',
  },
  thread: {
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
    paddingBlock: 12,
    paddingInline: 12,
    borderRadius: 10,
    backgroundColor: { default: 'transparent', ':hover': colors['--hover'] },
    transitionProperty: 'background-color',
    transitionDuration: '120ms',
    transitionTimingFunction: 'ease-out',
  },
  threadFocused: {
    backgroundColor: { default: colors['--hover'], ':hover': colors['--hover'] },
  },
  threadResolved: {
    opacity: 0.72,
  },
  quoteRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    minWidth: 0,
  },
  quoteButton: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    minWidth: 0,
    flexGrow: 1,
    padding: 0,
    color: { default: colors['--muted'], ':hover': colors['--ink'] },
    fontSize: '12.5px',
    textAlign: 'left',
    cursor: 'pointer',
  },
  quoteStatic: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    minWidth: 0,
    flexGrow: 1,
    color: colors['--muted'],
    fontSize: '12.5px',
  },
  quoteMark: {
    flexShrink: 0,
    width: 2,
    height: 14,
    borderRadius: 1,
    backgroundColor: colors['--peer-5'],
    opacity: 0.85,
  },
  quoteMarkOrphaned: {
    backgroundColor: colors['--rule-strong'],
    opacity: 1,
  },
  quoteText: {
    overflow: 'hidden',
    whiteSpace: 'nowrap',
    textOverflow: 'ellipsis',
  },
  orphaned: {
    margin: 0,
    paddingLeft: 10,
    color: colors['--muted'],
    fontSize: 12,
    fontStyle: 'italic',
  },
  resolveButton: {
    flexShrink: 0,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    paddingBlock: 3,
    paddingInline: 7,
    borderRadius: 6,
    color: { default: colors['--muted'], ':hover': colors['--ink'] },
    backgroundColor: { default: 'transparent', ':hover': colors['--rule'] },
    fontSize: 12,
    fontWeight: 500,
    cursor: { default: 'pointer', ':disabled': 'default' },
    opacity: { default: 1, ':disabled': 0.45 },
  },
  comment: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
  },
  who: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    fontSize: 13,
  },
  avatar: {
    display: 'inline-flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    width: 22,
    height: 22,
    borderRadius: '50%',
    backgroundColor: 'var(--peer, var(--muted))',
    color: colors['--peer-ink'],
    fontSize: 11,
    fontWeight: 650,
    lineHeight: 1,
  },
  name: {
    color: colors['--ink'],
    fontWeight: 650,
  },
  meta: {
    color: colors['--muted'],
    fontSize: '12.5px',
  },
  body: {
    margin: 0,
    paddingLeft: 30,
    color: colors['--body'],
    fontSize: '13.5px',
    lineHeight: 1.45,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  },
  reactions: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    paddingLeft: 30,
  },
  plusOne: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    height: 22,
    paddingInline: 8,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: { default: colors['--rule'], ':not(:disabled):hover': colors['--rule-strong'] },
    borderRadius: 999,
    color: colors['--body'],
    fontSize: 12,
    fontWeight: 600,
    fontVariantNumeric: 'tabular-nums',
    cursor: { default: 'pointer', ':disabled': 'default' },
    opacity: { default: 1, ':disabled': 0.45 },
  },
  plusOneMine: {
    borderColor: { default: 'transparent', ':not(:disabled):hover': 'transparent' },
    backgroundColor: colors['--select'],
    color: colors['--accent'],
  },
  replyForm: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    marginLeft: 30,
    height: 34,
    paddingLeft: 10,
    paddingRight: 4,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: colors['--rule'],
    borderRadius: 9,
    backgroundColor: colors['--bg'],
  },
  replyFormFocused: {
    borderColor: colors['--rule-strong'],
  },
  replyInput: {
    flexGrow: 1,
    minWidth: 0,
    height: '100%',
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: colors['--ink'],
    fontFamily: 'inherit',
    fontSize: 13,
    outlineStyle: 'none',
    '::placeholder': { color: colors['--muted'] },
  },
  replySend: {
    paddingBlock: 6,
    paddingInline: 10,
    borderRadius: 7,
    fontSize: 12,
  },
  empty: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 6,
    paddingBlock: 12,
    paddingInline: 10,
  },
  emptyTitle: {
    margin: 0,
    color: colors['--ink'],
    fontSize: 13.5,
    fontWeight: 600,
  },
  emptyBody: {
    margin: 0,
    color: colors['--muted'],
    fontSize: 13,
    lineHeight: 1.45,
  },
});

export function CommentsTab({
  session,
  desktop,
  onJumped,
}: {
  session: NoteSession;
  desktop: boolean;
  onJumped: () => void;
}) {
  const { comments } = session;
  const threads = useSignal(comments.threads);
  const draft = useSignal(comments.draft);
  const focusedId = useSignal(comments.focusedId);
  const focusSeq = useSignal(comments.focusSeq);
  const editable = useEditable(session.editor);
  const cap = useSignal(session.cap);
  const canWrite = editable && cap !== 'full';

  const [filter, setFilter] = useState<'open' | 'resolved'>('open');
  const [seenFocusSeq, setSeenFocusSeq] = useState(focusSeq);
  // Keep unfinished replies keyed by thread id above the filtered list so
  // concurrent resolution/reopen never discards a reply in progress.
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const threadRefs = useRef<Map<string, HTMLLIElement>>(new Map());

  if (seenFocusSeq !== focusSeq) {
    setSeenFocusSeq(focusSeq);
    if (focusedId !== null) {
      const target = threads.find((t) => t.id === focusedId);
      if (target !== undefined) {
        const needed = target.resolved ? 'resolved' : 'open';
        if (filter !== needed) {
          setFilter(needed);
        }
      }
    }
  }

  const activeFilter = draft !== null ? 'open' : filter;
  const openThreads = threads.filter((t) => !t.resolved);
  const resolvedThreads = threads.filter((t) => t.resolved);
  const shown = activeFilter === 'open' ? openThreads : resolvedThreads;

  // Scroll the focused thread card into view when focused from the editor or list.
  useEffect(() => {
    if (focusedId === null) {
      return;
    }
    const element = threadRefs.current.get(focusedId);
    if (element !== undefined && typeof element.scrollIntoView === 'function') {
      const reduced =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      element.scrollIntoView({ block: 'nearest', behavior: reduced ? 'instant' : 'smooth' });
    }
  }, [focusedId, focusSeq, activeFilter]);

  return (
    <section {...stylex.props(tabStyles.section)} data-testid="panel-comments-section">
      <div {...stylex.props(tabStyles.filterBar)} role="group" aria-label="Filter comments">
        <button
          type="button"
          {...stylex.props(tabStyles.filter, activeFilter === 'open' && tabStyles.filterOn)}
          aria-pressed={activeFilter === 'open'}
          data-testid="comments-filter-open"
          onClick={() => setFilter('open')}
        >
          Open
          {openThreads.length > 0 && (
            <span {...stylex.props(tabStyles.filterCount)}>{openThreads.length}</span>
          )}
        </button>
        <button
          type="button"
          {...stylex.props(tabStyles.filter, activeFilter === 'resolved' && tabStyles.filterOn)}
          aria-pressed={activeFilter === 'resolved'}
          data-testid="comments-filter-resolved"
          onClick={() => {
            if (draft !== null) {
              comments.cancelDraft();
            }
            setFilter('resolved');
          }}
        >
          Resolved
          {resolvedThreads.length > 0 && (
            <span {...stylex.props(tabStyles.filterCount)}>{resolvedThreads.length}</span>
          )}
        </button>
      </div>

      {draft !== null && (
        <CommentComposer
          draft={draft}
          canWrite={canWrite}
          onSubmit={(body) => comments.create(body)}
          onCancel={() => comments.cancelDraft()}
        />
      )}

      {shown.length === 0 && draft === null ? (
        <div {...stylex.props(tabStyles.empty)} data-testid="panel-comments-empty">
          <p {...stylex.props(tabStyles.emptyTitle)}>
            {activeFilter === 'open'
              ? session.snapshot
                ? 'No open comments'
                : 'Select text to comment'
              : 'No resolved comments'}
          </p>
          <p {...stylex.props(tabStyles.emptyBody)}>
            {activeFilter === 'open'
              ? canWrite
                ? `Highlight words in the note and click Comment, or press ${COMMENT_KEY_HINT}.`
                : session.snapshot
                  ? 'This snapshot is read only.'
                  : cap === 'full'
                    ? 'This note is full.'
                    : 'This note is read only.'
              : 'Resolved threads stay here so you can review or reopen them.'}
          </p>
        </div>
      ) : (
        <ul {...stylex.props(tabStyles.list)} data-testid="comments-list">
          {shown.map((thread) => (
            <CommentThreadCard
              key={thread.id}
              thread={thread}
              focused={focusedId === thread.id}
              canWrite={canWrite}
              desktop={desktop}
              setRef={(el) => {
                if (el === null) {
                  threadRefs.current.delete(thread.id);
                } else {
                  threadRefs.current.set(thread.id, el);
                }
              }}
              replyText={replyDrafts[thread.id] ?? ''}
              onReplyTextChange={(value) =>
                setReplyDrafts((prev) => {
                  if (value === '') {
                    if (!(thread.id in prev)) {
                      return prev;
                    }
                    const next = { ...prev };
                    delete next[thread.id];
                    return next;
                  }
                  return { ...prev, [thread.id]: value };
                })
              }
              onFocus={() => comments.setFocused(thread.id)}
              onJump={() => {
                comments.jumpToAnchor(thread.id);
                onJumped();
              }}
              onReply={(body) => comments.reply(thread.id, body)}
              onTogglePlusOne={() => comments.togglePlusOne(thread.id)}
              onResolve={(resolved) => comments.setResolved(thread.id, resolved)}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function CommentComposer({
  draft,
  canWrite,
  onSubmit,
  onCancel,
}: {
  draft: CommentDraft;
  canWrite: boolean;
  onSubmit: (body: string) => string | null;
  onCancel: () => void;
}) {
  const [text, setText] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, [draft]);

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (!canWrite || text.trim() === '') {
      return;
    }
    if (onSubmit(text) !== null) {
      setText('');
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
      return;
    }
    if (event.key === 'Enter' && (!event.shiftKey || event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      submit();
    }
  };

  return (
    <form
      {...stylex.props(tabStyles.composerCard)}
      data-testid="comment-composer"
      onSubmit={submit}
    >
      <div {...stylex.props(tabStyles.quoteStatic)} data-testid="comment-composer-quote">
        <span {...stylex.props(tabStyles.quoteMark)} aria-hidden="true" />
        <span {...stylex.props(tabStyles.quoteText)}>{draft.quote}</span>
      </div>
      <textarea
        ref={inputRef}
        {...stylex.props(tabStyles.textarea)}
        value={text}
        maxLength={MAX_BODY_CHARS}
        placeholder="Add a comment…"
        aria-label="Comment"
        disabled={!canWrite}
        data-testid="comment-composer-input"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div {...stylex.props(tabStyles.composerFoot)}>
        {text.length > MAX_BODY_CHARS - 400 && (
          <span {...stylex.props(tabStyles.charCount)}>
            {text.length}/{MAX_BODY_CHARS}
          </span>
        )}
        <button
          type="button"
          {...stylex.props(panelButton.quiet)}
          data-testid="comment-composer-cancel"
          onClick={onCancel}
        >
          Cancel
        </button>
        <button
          type="submit"
          {...stylex.props(panelButton.go)}
          disabled={!canWrite || text.trim() === ''}
          data-testid="comment-composer-submit"
        >
          Comment
        </button>
      </div>
    </form>
  );
}

function CommentThreadCard({
  thread,
  focused,
  canWrite,
  desktop,
  replyText,
  onReplyTextChange,
  setRef,
  onFocus,
  onJump,
  onReply,
  onTogglePlusOne,
  onResolve,
}: {
  thread: CommentThreadView;
  focused: boolean;
  canWrite: boolean;
  desktop: boolean;
  replyText: string;
  onReplyTextChange: (value: string) => void;
  setRef: (element: HTMLLIElement | null) => void;
  onFocus: () => void;
  onJump: () => void;
  onReply: (body: string) => boolean;
  onTogglePlusOne: () => void;
  onResolve: (resolved: boolean) => void;
}) {
  const [replyFocused, setReplyFocused] = useState(false);

  const submitReply = (event: FormEvent) => {
    event.preventDefault();
    if (!canWrite || replyText.trim() === '') {
      return;
    }
    if (onReply(replyText)) {
      onReplyTextChange('');
    }
  };

  const plusOneTitle = thread.plusOneNames.length > 0 ? thread.plusOneNames.join(', ') : 'Add +1';

  return (
    <li
      ref={setRef}
      {...stylex.props(
        tabStyles.thread,
        focused && tabStyles.threadFocused,
        thread.resolved && tabStyles.threadResolved,
      )}
      data-testid="comment-thread"
      data-comment-id={thread.id}
      data-focused={focused ? 'true' : undefined}
      data-orphaned={thread.orphaned ? 'true' : undefined}
      onClick={() => {
        onFocus();
        if (desktop && !thread.orphaned) {
          onJump();
        }
      }}
    >
      <div {...stylex.props(tabStyles.quoteRow)}>
        {thread.orphaned ? (
          <div {...stylex.props(tabStyles.quoteStatic)}>
            <span
              {...stylex.props(tabStyles.quoteMark, tabStyles.quoteMarkOrphaned)}
              aria-hidden="true"
            />
            <span {...stylex.props(tabStyles.quoteText)}>{thread.quote || 'Comment'}</span>
          </div>
        ) : (
          <button
            type="button"
            {...stylex.props(tabStyles.quoteButton)}
            data-testid="comment-jump"
            title="Jump to commented text"
            onClick={(event) => {
              event.stopPropagation();
              onJump();
            }}
          >
            <span {...stylex.props(tabStyles.quoteMark)} aria-hidden="true" />
            <span {...stylex.props(tabStyles.quoteText)}>{thread.quote || 'Comment'}</span>
          </button>
        )}
        <button
          type="button"
          {...stylex.props(tabStyles.resolveButton)}
          disabled={!canWrite}
          data-testid="comment-resolve"
          aria-label={thread.resolved ? 'Reopen thread' : 'Resolve thread'}
          title={thread.resolved ? 'Reopen' : 'Resolve'}
          onClick={(event) => {
            event.stopPropagation();
            onResolve(!thread.resolved);
          }}
        >
          {!thread.resolved && <Icon name="check" />}
          {thread.resolved ? 'Reopen' : 'Resolve'}
        </button>
      </div>

      {thread.orphaned && (
        <p {...stylex.props(tabStyles.orphaned)} data-testid="comment-orphaned">
          Original text removed
        </p>
      )}

      {thread.replies.map((reply) => (
        <div key={reply.id} {...stylex.props(tabStyles.comment)} data-testid="comment-message">
          <div {...stylex.props(tabStyles.who)}>
            <span
              {...stylex.props(tabStyles.avatar)}
              style={reply.color === null ? undefined : peerStyle(reply.color)}
              aria-hidden="true"
            >
              {initial(reply.avatarName)}
            </span>
            <span {...stylex.props(tabStyles.name)}>{reply.author}</span>
            {reply.at > 0 && <span {...stylex.props(tabStyles.meta)}>{ago(reply.at)}</span>}
          </div>
          <p {...stylex.props(tabStyles.body)}>{reply.body}</p>
        </div>
      ))}

      <div {...stylex.props(tabStyles.reactions)}>
        <button
          type="button"
          {...stylex.props(tabStyles.plusOne, thread.plusOneMine && tabStyles.plusOneMine)}
          aria-pressed={thread.plusOneMine}
          disabled={!canWrite}
          title={plusOneTitle}
          data-testid="comment-plus-one"
          onClick={(event) => {
            event.stopPropagation();
            onTogglePlusOne();
          }}
        >
          +1{thread.plusOneCount > 0 && <span>{thread.plusOneCount}</span>}
        </button>
      </div>

      {canWrite && (
        <form
          {...stylex.props(tabStyles.replyForm, replyFocused && tabStyles.replyFormFocused)}
          data-testid="comment-reply-form"
          onClick={(event) => event.stopPropagation()}
          onSubmit={submitReply}
        >
          <input
            {...stylex.props(tabStyles.replyInput)}
            value={replyText}
            maxLength={MAX_BODY_CHARS}
            placeholder="Reply…"
            aria-label="Reply"
            data-testid="comment-reply-input"
            onChange={(event) => onReplyTextChange(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                (event.nativeEvent.isComposing || event.keyCode === 229)
              ) {
                event.preventDefault();
              }
            }}
            onFocus={() => {
              setReplyFocused(true);
              onFocus();
            }}
            onBlur={() => setReplyFocused(false)}
          />
          <button
            type="submit"
            {...stylex.props(panelButton.go, tabStyles.replySend)}
            disabled={replyText.trim() === ''}
            data-testid="comment-reply-submit"
          >
            Reply
          </button>
        </form>
      )}
    </li>
  );
}
