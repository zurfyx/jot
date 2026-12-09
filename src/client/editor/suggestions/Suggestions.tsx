/**
 * Suggesting mode's chrome (D39): the mode switch in the dock, the
 * suggestions chip with Next, Previous, Accept all and Reject all, and over
 * the note the review card for the suggestion at the caret (or under the
 * pointer), the live region that announces it, and the short notices
 * (refusals, decisions).
 */
import {
  $getNodeMarkIDs,
  SuggestedDeletionExtension,
  SuggestedInsertionExtension,
} from '@lexical/mark';
import * as stylex from '@stylexjs/stylex';
import { $getNearestNodeFromDOMNode } from 'lexical';
import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type { Verdict } from '../../../shared/decisions';
import { VERDICT_ACCEPT, VERDICT_REJECT } from '../../../shared/protocol';
import { colors, motion } from '../../theme/tokens.stylex';
import { dockButton, panelButton } from '../dock.styles';
import { ago } from '../format';
import { Icon } from '../icons';
import {
  MenuItem,
  MenuSeparator,
  moveMenuFocus,
  popoverProps,
  useFocusFirstItem,
  usePopover,
} from '../menu';
import { peerStyle } from '../people';
import type { NoteSession } from '../session';
import { useEditable, useSignal } from '../useSignal';
import {
  SUGGESTION_ARIA_KEYS,
  SUGGESTION_CARD_ID,
  SUGGESTION_KEYS,
  type SuggestionDetails,
  plural,
} from './controller';
import { CARD_WIDTH, type CardPlace, placeCard } from './place';

/** The top bar's height: a card above a line stays under it. */
const TOP_BAR = 60;

const fadeIn = stylex.keyframes({ from: { opacity: 0 } });
const rise = stylex.keyframes({ from: { opacity: 0, transform: 'translateY(4px)' } });

const styles = stylex.create({
  /** Suggesting: the accent on --select, like a chosen format. */
  modeOn: {
    backgroundColor: {
      default: colors['--select'],
      ':not(:disabled):hover': colors['--select'],
    },
    color: colors['--accent'],
  },
  // On a phone the switch is the pen alone (its colour and aria-pressed say the
  // mode), so the dock keeps one line beside Ask AI and the chip.
  // On a phone the label is read but not shown: the pen says the mode by its
  // shape (a pen, or a pen with a plus while suggesting), not by colour alone.
  modeLabel: {
    whiteSpace: 'nowrap',
    '@media (max-width: 480px)': {
      position: 'absolute',
      width: 1,
      height: 1,
      overflow: 'hidden',
      clipPath: 'inset(100%)',
    },
  },
  chip: {
    backgroundColor: {
      default: colors['--hover'],
      ':not(:disabled):hover': colors['--rule'],
      '[aria-expanded="true"]': colors['--rule'],
    },
    animationName: fadeIn,
    animationDuration: motion['--enter'],
    animationTimingFunction: motion['--ease'],
  },
  count: {
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  },
  /** "suggestions" after the number: hidden on a phone, still read. */
  countWord: {
    '@media (max-width: 480px)': {
      position: 'absolute',
      width: 1,
      height: 1,
      overflow: 'hidden',
      clipPath: 'inset(100%)',
      whiteSpace: 'nowrap',
    },
  },
  menu: {
    minWidth: 240,
  },
  confirm: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    paddingBlock: 8,
    paddingInline: 10,
    fontSize: '13px',
    lineHeight: 1.4,
  },
  confirmActions: {
    display: 'flex',
    gap: 6,
  },
  card: {
    position: 'absolute',
    zIndex: 20,
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
    paddingBlock: 10,
    paddingInline: 12,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: colors['--rule'],
    borderRadius: 12,
    backgroundColor: colors['--bg'],
    boxShadow: `0 10px 28px ${colors['--shadow-soft']}`,
    color: colors['--ink'],
    fontSize: '13px',
    lineHeight: 1.4,
    animationName: rise,
    animationDuration: motion['--enter'],
    animationTimingFunction: motion['--ease'],
  },
  /** Placed over text (no room anywhere else): presses reach the text, but for its buttons. */
  cardOver: {
    pointerEvents: 'none',
  },
  /** Measured before it is placed. */
  cardUnplaced: {
    visibility: 'hidden',
  },
  entry: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
  },
  who: {
    display: 'flex',
    alignItems: 'center',
    gap: 7,
    minWidth: 0,
  },
  dot: {
    flexShrink: 0,
    width: 8,
    height: 8,
    borderRadius: '50%',
    backgroundColor: 'var(--peer, var(--muted))',
  },
  name: {
    fontWeight: 650,
  },
  meta: {
    color: colors['--muted'],
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  change: {
    display: '-webkit-box',
    overflow: 'hidden',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 3,
    color: colors['--body'],
    overflowWrap: 'anywhere',
  },
  del: {
    color: colors['--suggest-del'],
    backgroundColor: colors['--suggest-del-bg'],
    textDecorationLine: 'line-through',
  },
  ins: {
    color: colors['--suggest-ins'],
    backgroundColor: colors['--suggest-ins-bg'],
    textDecorationLine: 'underline',
    textUnderlineOffset: '0.2em',
  },
  arrow: {
    color: colors['--muted'],
    paddingInline: 4,
  },
  actions: {
    display: 'flex',
    gap: 6,
  },
  action: {
    pointerEvents: 'auto',
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
  },
  rule: {
    height: 1,
    borderWidth: 0,
    margin: 0,
    backgroundColor: colors['--rule'],
  },
  hidden: {
    position: 'absolute',
    width: 1,
    height: 1,
    overflow: 'hidden',
    clipPath: 'inset(100%)',
    whiteSpace: 'nowrap',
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

/** The dock's Editing / Suggesting switch. */
export function SuggestModeToggle({ session }: { session: NoteSession }) {
  const { suggestions } = session;
  const suggesting = useSignal(suggestions.suggesting);
  const editable = useEditable(session.editor);
  // The visible word is the name (label in name): "Editing" or "Suggesting",
  // the mode the note is in; the title says what a press does.
  const label = suggesting ? 'Suggesting' : 'Editing';
  return (
    <button
      type="button"
      {...stylex.props(dockButton.base, suggesting && styles.modeOn)}
      data-mode={suggesting ? 'suggesting' : 'editing'}
      aria-keyshortcuts={SUGGESTION_ARIA_KEYS.mode}
      title={
        editable
          ? `${suggesting ? 'Suggesting: your edits are suggestions. Switch to Editing' : 'Editing: your edits change the note. Switch to Suggesting'} (${SUGGESTION_KEYS.mode})`
          : 'Suggesting mode (this note is read only)'
      }
      disabled={!editable}
      data-testid="suggest-toggle"
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => suggestions.setSuggesting(!suggesting)}
    >
      <Icon name={suggesting ? 'suggesting' : 'suggest'} />
      <span {...stylex.props(styles.modeLabel)}>{label}</span>
    </button>
  );
}

/** "3 suggestions" in the dock while there are any: review them all from here. */
export function SuggestionsChip({ session }: { session: NoteSession }) {
  const { suggestions } = session;
  const pending = useSignal(suggestions.pending);
  const deciding = useSignal(suggestions.deciding);
  const editable = useEditable(session.editor);
  const slotRef = useRef<HTMLSpanElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // Accept all and Reject all are final (D39): they ask first, with the count.
  const [confirming, setConfirming] = useState<Verdict | null>(null);
  const { open, viaKeyboard, close, toggle } = usePopover<'review'>(slotRef, () => {
    setConfirming(null);
    if (slotRef.current?.contains(document.activeElement)) {
      session.editor.focus();
    }
  });
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (confirming !== null) {
      confirmRef.current?.focus();
    }
  }, [confirming]);
  useFocusFirstItem(menuRef, open === 'review' && viaKeyboard);
  useEffect(() => {
    if (pending.length === 0 && open !== null) {
      close();
    }
  }, [pending.length, open, close]);
  if (pending.length === 0) {
    return null;
  }
  const run = (fn: () => unknown) => {
    close();
    fn();
  };
  return (
    <span ref={slotRef}>
      <button
        type="button"
        {...stylex.props(dockButton.base, styles.chip)}
        aria-haspopup="menu"
        aria-expanded={open === 'review'}
        title="Review suggestions"
        data-testid="suggestions-chip"
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => toggle('review', event.detail)}
      >
        <span {...stylex.props(styles.count)}>
          {pending.length}
          <span {...stylex.props(styles.countWord)}>
            {pending.length === 1 ? ' suggestion' : ' suggestions'}
          </span>
        </span>
      </button>
      {open === 'review' && (
        <div
          ref={menuRef}
          {...popoverProps(styles.menu)}
          role="menu"
          aria-label="Suggestions"
          onKeyDown={moveMenuFocus}
          onMouseDown={(event) => event.preventDefault()}
        >
          <MenuItem
            icon="down"
            label="Next suggestion"
            hint={SUGGESTION_KEYS.next}
            onSelect={() =>
              run(() => {
                session.editor.focus();
                suggestions.next();
              })
            }
          />
          <MenuItem
            icon="up"
            label="Previous suggestion"
            hint={SUGGESTION_KEYS.previous}
            onSelect={() =>
              run(() => {
                session.editor.focus();
                suggestions.previous();
              })
            }
          />
          <MenuSeparator />
          {confirming === null ? (
            <>
              <MenuItem
                icon="check"
                label="Accept all"
                disabled={!editable || deciding}
                testId="accept-all"
                onSelect={() => setConfirming(VERDICT_ACCEPT)}
              />
              <MenuItem
                icon="cross"
                label="Reject all"
                disabled={!editable || deciding}
                testId="reject-all"
                onSelect={() => setConfirming(VERDICT_REJECT)}
              />
            </>
          ) : (
            <div {...stylex.props(styles.confirm)} role="group" aria-labelledby="jot-confirm-all">
              <span id="jot-confirm-all">
                {confirming === VERDICT_ACCEPT ? 'Accept' : 'Reject'} all{' '}
                {plural(pending.length, 'suggestion', 'suggestions')}? This can't be undone.
              </span>
              <span {...stylex.props(styles.confirmActions)}>
                <button
                  ref={confirmRef}
                  type="button"
                  {...stylex.props(panelButton.go)}
                  data-testid="confirm-all"
                  onClick={() => {
                    const verdict = confirming;
                    setConfirming(null);
                    run(() => void suggestions.decideAll(verdict));
                  }}
                >
                  {confirming === VERDICT_ACCEPT ? 'Accept all' : 'Reject all'}
                </button>
                <button
                  type="button"
                  {...stylex.props(panelButton.quiet)}
                  onClick={() => setConfirming(null)}
                >
                  Cancel
                </button>
              </span>
            </div>
          )}
        </div>
      )}
    </span>
  );
}

function kindPhrase(kind: SuggestionDetails['kind']): string {
  return kind === 'replacement'
    ? 'suggested a replacement'
    : kind === 'deletion'
      ? 'suggested a deletion'
      : 'suggested an insertion';
}

/**
 * A decision button's name: its word first (label in name), then whose
 * suggestion and what it changes, so stacked suggestions' buttons differ.
 */
export function decisionName(word: 'Accept' | 'Reject', d: SuggestionDetails): string {
  const whose = d.author === 'You' ? 'your' : `${d.author}'s`;
  const text = (d.kind === 'deletion' ? d.deletedText : d.insertedText || d.deletedText).trim();
  const snippet = text.length > 40 ? `${text.slice(0, 40)}…` : text;
  return `${word} ${whose} suggested ${d.kind}${snippet === '' ? '' : `: "${snippet}"`}`;
}

/** What the live region says when the caret enters a suggestion. */
export function announcement(details: readonly SuggestionDetails[]): string {
  const first = details[0];
  if (first === undefined) {
    return '';
  }
  const quote = (text: string) => `"${text.length > 80 ? `${text.slice(0, 80)}…` : text}"`;
  const change =
    first.kind === 'replacement'
      ? `${quote(first.deletedText)} with ${quote(first.insertedText)}`
      : quote(first.kind === 'deletion' ? first.deletedText : first.insertedText);
  const who = first.author === 'You' ? 'You' : first.author;
  const more = details.length > 1 ? ` ${details.length - 1} more here.` : '';
  return `${who} ${kindPhrase(first.kind)}: ${change}. Accept ${SUGGESTION_KEYS.accept}, reject ${SUGGESTION_KEYS.reject}.${more}`;
}

interface CardAt {
  ids: readonly string[];
  source: 'caret' | 'pointer';
}

/**
 * Over the note: the review card for the suggestions at the caret, or under
 * the pointer when the caret is in none; the live region; the notices.
 */
export function SuggestionSurface({
  session,
  surfaceRef,
}: {
  session: NoteSession;
  surfaceRef: RefObject<HTMLDivElement | null>;
}) {
  const { suggestions, editor } = session;
  const atSelection = useSignal(suggestions.atSelection);
  const revision = useSignal(suggestions.revision);
  const pending = useSignal(suggestions.pending);
  const deciding = useSignal(suggestions.deciding);
  const notice = useSignal(suggestions.notice);
  const editable = useEditable(editor);
  const [hovered, setHovered] = useState<readonly string[] | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const [placed, setPlaced] = useState<CardPlace | null>(null);
  const [hiddenNotice, setHiddenNotice] = useState(0);

  // The pointer over a suggestion's text names its ids (checked once a frame).
  useEffect(() => {
    let frame = 0;
    let target: EventTarget | null = null;
    let leaveTimer: ReturnType<typeof setTimeout> | null = null;
    const check = () => {
      frame = 0;
      const element =
        target instanceof Element ? target.closest('[data-lexical-suggestion]') : null;
      if (element === null) {
        if (target instanceof Node && cardRef.current?.contains(target)) {
          return;
        }
        if (leaveTimer === null) {
          leaveTimer = setTimeout(() => {
            leaveTimer = null;
            setHovered(null);
          }, 250);
        }
        return;
      }
      if (leaveTimer !== null) {
        clearTimeout(leaveTimer);
        leaveTimer = null;
      }
      const ids = editor.getEditorState().read(() => {
        const node = $getNearestNodeFromDOMNode(element);
        if (node === null) {
          return [];
        }
        return [
          ...$getNodeMarkIDs(SuggestedDeletionExtension, node),
          ...$getNodeMarkIDs(SuggestedInsertionExtension, node),
        ];
      });
      const unique = [...new Set(ids)];
      setHovered((previous) =>
        previous !== null && previous.join() === unique.join() ? previous : unique,
      );
    };
    const onMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') {
        return;
      }
      target = event.target;
      if (frame === 0) {
        frame = requestAnimationFrame(check);
      }
    };
    document.addEventListener('pointermove', onMove);
    return () => {
      document.removeEventListener('pointermove', onMove);
      cancelAnimationFrame(frame);
      if (leaveTimer !== null) {
        clearTimeout(leaveTimer);
      }
    };
  }, [editor]);

  const at: CardAt | null =
    atSelection !== null && atSelection.ids.length > 0
      ? { ids: atSelection.ids, source: 'caret' }
      : hovered !== null && hovered.length > 0
        ? { ids: hovered, source: 'pointer' }
        : null;
  // Read on every render: revision and pending change when names or text do.
  void revision;
  void pending;
  const details = (at?.ids ?? [])
    .map((id) => suggestions.details(id))
    .filter((d): d is SuggestionDetails => d !== null)
    .slice(0, 3);
  const firstKey = details[0]?.firstKey ?? null;

  // Place the card where it covers none of the lines after the suggestion
  // (place.ts): beside the text, under its line when nothing follows, or above.
  const shown = details.length > 0;
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    const element = firstKey === null ? null : editor.getElementByKey(firstKey);
    if (!shown || surface === null || element === null) {
      setPlaced(null);
      return;
    }
    let frame = 0;
    const place = () => {
      frame = 0;
      // Read again: an edit above the suggestion moves (or replaces) its element.
      const current = editor.getElementByKey(firstKey!) ?? element;
      const rect = current.getClientRects()[0] ?? current.getBoundingClientRect();
      const dock = document.querySelector('[data-dock]')?.getBoundingClientRect();
      const last = editor.getRootElement()?.lastElementChild?.getBoundingClientRect();
      const next = placeCard({
        line: rect,
        surface: surface.getBoundingClientRect(),
        textBottom: last?.bottom ?? rect.bottom,
        viewportWidth: document.documentElement.clientWidth,
        cardHeight: cardRef.current?.offsetHeight ?? 110,
        topLimit: TOP_BAR,
        bottomLimit: (dock?.top ?? window.innerHeight) - 8,
      });
      setPlaced((previous) =>
        previous !== null &&
        previous.mode === next.mode &&
        previous.top === next.top &&
        previous.left === next.left &&
        previous.width === next.width
          ? previous
          : next,
      );
    };
    const schedule = () => {
      if (frame === 0) {
        frame = requestAnimationFrame(place);
      }
    };
    place();
    // Every edit can move the line (text above it, a collaborator's change).
    const stopUpdates = editor.registerUpdateListener(schedule);
    window.addEventListener('resize', schedule);
    window.addEventListener('scroll', schedule, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      stopUpdates();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('scroll', schedule);
    };
  }, [editor, surfaceRef, firstKey, shown, revision, details.length]);

  // The live region: the suggestion the caret is in (not the pointer's),
  // read again when the caret moves to another one.
  const caretKey = atSelection?.ids.join(',') ?? '';
  const announced = useMemo(
    () =>
      caretKey === ''
        ? ''
        : announcement(
            caretKey
              .split(',')
              .map((id) => suggestions.details(id))
              .filter((d): d is SuggestionDetails => d !== null),
          ),
    [caretKey, suggestions],
  );

  // A notice shows for a few seconds.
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
      <div {...stylex.props(styles.hidden)} aria-live="polite" data-testid="suggestion-live">
        {announced}
      </div>
      {shown && (
        <div
          ref={cardRef}
          id={SUGGESTION_CARD_ID}
          {...stylex.props(
            styles.card,
            placed === null && styles.cardUnplaced,
            placed?.mode === 'over' && styles.cardOver,
          )}
          style={
            placed === null
              ? { top: 0, left: 0, width: CARD_WIDTH }
              : { top: placed.top, left: placed.left, width: placed.width }
          }
          data-placement={placed?.mode}
          role="group"
          aria-label="Suggestion"
          data-testid="suggestion-card"
          data-own-press=""
          onMouseDown={(event) => event.preventDefault()}
        >
          {details.map((d, index) => (
            <div key={d.id} {...stylex.props(styles.entry)} data-suggestion-id={d.id}>
              {index > 0 && <hr {...stylex.props(styles.rule)} />}
              <div {...stylex.props(styles.who)}>
                <i
                  {...stylex.props(styles.dot)}
                  style={d.color === null ? undefined : peerStyle(d.color)}
                  aria-hidden="true"
                />
                <span {...stylex.props(styles.meta)}>
                  <span {...stylex.props(styles.name)}>{d.author}</span> {kindPhrase(d.kind)}
                  {d.at > 0 && ` · ${ago(d.at)}`}
                </span>
              </div>
              <div {...stylex.props(styles.change)}>
                {d.deletedText !== '' && <del {...stylex.props(styles.del)}>{d.deletedText}</del>}
                {d.deletedText !== '' && d.insertedText !== '' && (
                  <span {...stylex.props(styles.arrow)} aria-hidden="true">
                    →
                  </span>
                )}
                {d.insertedText !== '' && <ins {...stylex.props(styles.ins)}>{d.insertedText}</ins>}
              </div>
              <div {...stylex.props(styles.actions)}>
                <button
                  type="button"
                  {...stylex.props(panelButton.go, styles.action)}
                  disabled={!editable || deciding}
                  aria-keyshortcuts={index === 0 ? SUGGESTION_ARIA_KEYS.accept : undefined}
                  title={index === 0 ? `Accept (${SUGGESTION_KEYS.accept})` : 'Accept'}
                  aria-label={decisionName('Accept', d)}
                  data-testid="suggestion-accept"
                  onClick={() => void suggestions.decide(VERDICT_ACCEPT, [d.id])}
                >
                  <Icon name="check" />
                  Accept
                </button>
                <button
                  type="button"
                  {...stylex.props(panelButton.quiet, styles.action)}
                  disabled={!editable || deciding}
                  aria-keyshortcuts={index === 0 ? SUGGESTION_ARIA_KEYS.reject : undefined}
                  title={index === 0 ? `Reject (${SUGGESTION_KEYS.reject})` : 'Reject'}
                  aria-label={decisionName('Reject', d)}
                  data-testid="suggestion-reject"
                  onClick={() => void suggestions.decide(VERDICT_REJECT, [d.id])}
                >
                  <Icon name="cross" />
                  Reject
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      {/* One live region, always there: only its text changes, as screen readers expect. */}
      <div {...stylex.props(styles.noticeWrap)} role="status" data-testid="suggestion-status">
        {shownNotice !== null && (
          <p key={shownNotice.seq} {...stylex.props(styles.notice)} data-testid="suggestion-notice">
            {shownNotice.text}
          </p>
        )}
      </div>
    </>
  );
}
