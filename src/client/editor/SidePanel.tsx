/**
 * The note's right side panel on desktop (>= 960px) and modal bottom sheet on
 * narrower screens (< 960px, phones included; D44). Carries two tabs in PR 1
 * (Suggestions and AI), structured for a third tab (Comments) beside
 * Suggestions. 100% real data; no fake placeholders or status footer.
 */
import { signal } from '@lexical/extension';
import * as stylex from '@stylexjs/stylex';
import {
  createContext,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';

import type { Verdict } from '../../shared/decisions';
import { VERDICT_ACCEPT, VERDICT_REJECT } from '../../shared/protocol';
import { colors, motion } from '../theme/tokens.stylex';
import {
  ASK_KEYS,
  AskConsent,
  AskMeta,
  AskUnavailable,
  askUi,
  isBusy,
  openAsk,
  useAskForm,
} from './ai/AskAI';
import { aiModels } from './ai/choice';
import { aiState, type AiPhase } from './ai/controller';
import { activeModel, MODELS } from './ai/models';
import { ModelPicker } from './ai/ModelPanel';
import { CommentsTab } from './comments/Comments';
import { dockButton, dockTooltip, panelButton } from './dock.styles';
import { ago } from './format';
import { Icon } from './icons';
import { peerStyle } from './people';
import type { NoteSession } from './session';
import { type DecidedEntry, plural, type SuggestionDetails } from './suggestions/controller';
import { decisionName } from './suggestions/Suggestions';
import { useEditable, useSignal } from './useSignal';

/** Width of the docked desktop right side panel, in px. */
export const PANEL_WIDTH = 360;

/** Breakpoint at which the panel docks beside the note instead of opening as a sheet. */
export const DESKTOP_PANEL_QUERY = '(min-width: 960px)';

/** Tabs supported by the side panel (D44, D45): Comments first, then Suggestions and AI. */
export type SidePanelTab = 'comments' | 'suggestions' | 'ai';

interface TabSpec {
  id: SidePanelTab;
  label: string;
}

const TABS: readonly TabSpec[] = [
  { id: 'comments', label: 'Comments' },
  { id: 'suggestions', label: 'Suggestions' },
  { id: 'ai', label: 'AI' },
];

/** True while the docked desktop side panel reserves `PANEL_WIDTH` on the right. */
export const DesktopPanelContext = createContext(false);

export function useDesktopPanel(): boolean {
  return useContext(DesktopPanelContext);
}

const fadeIn = stylex.keyframes({ from: { opacity: 0 } });
const slideIn = stylex.keyframes({ from: { opacity: 0, transform: 'translateX(16px)' } });
const sheetUp = stylex.keyframes({ from: { transform: 'translateY(24px)', opacity: 0 } });

const styles = stylex.create({
  /* Dock toggle button + indicator dot. */
  toggleOn: {
    backgroundColor: {
      default: colors['--hover'],
      ':not(:disabled):hover': colors['--hover'],
    },
  },
  indicator: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 8,
    height: 8,
    borderWidth: 2,
    borderStyle: 'solid',
    borderColor: colors['--bg'],
    borderRadius: '50%',
    boxSizing: 'content-box',
    backgroundColor: colors['--accent'],
    transform: 'translate(3px, -3px)',
    pointerEvents: 'none',
  },
  indicatorAi: {
    backgroundColor: colors['--ai'],
  },
  badge: {
    position: 'absolute',
    top: -6,
    right: -7,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 14,
    height: 14,
    paddingInline: 3,
    borderWidth: 2,
    borderStyle: 'solid',
    borderColor: colors['--bg'],
    borderRadius: 999,
    boxSizing: 'content-box',
    backgroundColor: colors['--accent'],
    color: colors['--bg'],
    fontSize: '9.5px',
    fontWeight: 700,
    lineHeight: 1,
    fontVariantNumeric: 'tabular-nums',
    pointerEvents: 'none',
    animationName: fadeIn,
    animationDuration: motion['--enter'],
  },
  badgeAi: {
    backgroundColor: colors['--ai'],
  },
  /* Desktop docked right side panel (>= 960px). */
  panel: {
    position: 'fixed',
    top: 0,
    right: 0,
    bottom: 0,
    zIndex: 30,
    display: 'flex',
    flexDirection: 'column',
    width: PANEL_WIDTH,
    borderLeftWidth: 1,
    borderLeftStyle: 'solid',
    borderLeftColor: colors['--rule'],
    backgroundColor: colors['--bg'],
    animationName: slideIn,
    animationDuration: motion['--pop'],
    animationTimingFunction: motion['--ease'],
  },
  panelHead: {
    display: 'flex',
    alignItems: 'center',
    gap: 2,
    height: 56,
    flexShrink: 0,
    paddingInline: 12,
    borderBottomWidth: 1,
    borderBottomStyle: 'solid',
    borderBottomColor: colors['--rule'],
  },
  /* Phone / narrow modal bottom sheet (< 960px). */
  scrim: {
    position: 'fixed',
    inset: 0,
    zIndex: 39,
    backgroundColor: colors['--scrim'],
    animationName: fadeIn,
    animationDuration: motion['--enter'],
  },
  sheet: {
    position: 'fixed',
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 40,
    display: 'flex',
    flexDirection: 'column',
    maxHeight: '78svh',
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    backgroundColor: colors['--bg'],
    boxShadow: `0 -10px 40px ${colors['--shadow']}`,
    paddingBottom: 'env(safe-area-inset-bottom)',
    animationName: sheetUp,
    animationDuration: motion['--pop'],
    animationTimingFunction: motion['--ease'],
  },
  handle: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    marginTop: 8,
    borderRadius: 2,
    backgroundColor: colors['--rule-strong'],
  },
  sheetHead: {
    display: 'flex',
    alignItems: 'center',
    gap: 2,
    flexShrink: 0,
    paddingTop: 8,
    paddingBottom: 8,
    paddingInline: 12,
    borderBottomWidth: 1,
    borderBottomStyle: 'solid',
    borderBottomColor: colors['--rule'],
  },
  /* Tabs + close button. */
  tablist: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 2,
  },
  tab: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    height: 30,
    paddingInline: 10,
    borderRadius: 7,
    color: { default: colors['--muted'], ':hover': colors['--ink'] },
    backgroundColor: { default: 'transparent', ':hover': colors['--hover'] },
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
  },
  tabOn: {
    color: { default: colors['--accent'], ':hover': colors['--accent'] },
    backgroundColor: { default: colors['--select'], ':hover': colors['--select'] },
  },
  tabCount: {
    fontWeight: 500,
    opacity: 0.75,
    fontVariantNumeric: 'tabular-nums',
  },
  tabDot: {
    width: 6,
    height: 6,
    borderRadius: '50%',
    backgroundColor: colors['--ai'],
  },
  close: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 30,
    height: 30,
    marginLeft: 'auto',
    borderRadius: 7,
    color: { default: colors['--muted'], ':hover': colors['--ink'] },
    backgroundColor: { default: 'transparent', ':hover': colors['--hover'] },
    cursor: 'pointer',
  },
  /* Scroll body. */
  scroll: {
    flexGrow: 1,
    flexShrink: 1,
    minHeight: 0,
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column',
    gap: 18,
    paddingBlock: 12,
    paddingInline: 10,
  },
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
  },
  sectionHead: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    margin: 0,
    paddingTop: 2,
    paddingBottom: 6,
    paddingInline: 6,
    color: colors['--ink'],
    fontSize: 13,
    fontWeight: 650,
  },
  count: {
    color: colors['--muted'],
    fontWeight: 500,
    fontVariantNumeric: 'tabular-nums',
  },
  bulkBar: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    marginLeft: 'auto',
  },
  headAction: {
    paddingBlock: 3,
    paddingInline: 6,
    borderRadius: 6,
    color: { default: colors['--muted'], ':hover': colors['--ink'] },
    backgroundColor: { default: 'transparent', ':hover': colors['--hover'] },
    fontSize: '12px',
    fontWeight: 500,
    cursor: { default: 'pointer', ':disabled': 'default' },
    opacity: { default: 1, ':disabled': 0.45 },
  },
  confirmBox: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    marginInline: 2,
    marginBottom: 4,
    paddingBlock: 10,
    paddingInline: 12,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: colors['--rule'],
    borderRadius: 10,
    backgroundColor: colors['--hover'],
    fontSize: 13,
    lineHeight: 1.4,
    color: colors['--ink'],
  },
  confirmActions: {
    display: 'flex',
    gap: 6,
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    margin: 0,
    padding: 0,
    listStyleType: 'none',
  },
  row: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    paddingBlock: 10,
    paddingInline: 10,
    borderRadius: 10,
    backgroundColor: { default: 'transparent', ':hover': colors['--hover'] },
  },
  rowActive: {
    backgroundColor: { default: colors['--hover'], ':hover': colors['--hover'] },
  },
  jumpButton: {
    display: 'flex',
    flexDirection: 'column',
    gap: 5,
    width: '100%',
    padding: 0,
    textAlign: 'left',
    cursor: 'pointer',
  },
  rowLine: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    minWidth: 0,
    fontSize: 13,
    color: colors['--body'],
  },
  dot: {
    flexShrink: 0,
    width: 8,
    height: 8,
    borderRadius: '50%',
    backgroundColor: 'var(--peer, var(--muted))',
  },
  name: {
    color: colors['--ink'],
    fontWeight: 650,
  },
  meta: {
    color: colors['--muted'],
    fontSize: '12.5px',
  },
  seq: {
    marginLeft: 'auto',
    flexShrink: 0,
    color: colors['--muted'],
    fontSize: 12,
    fontVariantNumeric: 'tabular-nums',
  },
  change: {
    display: '-webkit-box',
    overflow: 'hidden',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 3,
    paddingLeft: 16,
    color: colors['--body'],
    fontSize: 13,
    lineHeight: 1.4,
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
  decideActions: {
    display: 'flex',
    gap: 6,
    paddingLeft: 16,
  },
  smallButton: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    paddingBlock: 6,
    paddingInline: 9,
    fontSize: 12,
  },
  empty: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 10,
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
  /* AI tab. */
  aiCard: {
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
    paddingBlock: 12,
    paddingInline: 12,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: colors['--rule'],
    borderRadius: 12,
    fontSize: 13.5,
  },
  aiRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    color: colors['--body'],
  },
  spark: {
    color: colors['--ai'],
  },
  aiModel: {
    fontWeight: 650,
    color: colors['--ink'],
  },
  aiChange: {
    marginLeft: 'auto',
    paddingBlock: 3,
    paddingInline: 6,
    borderRadius: 6,
    color: { default: colors['--accent'], ':hover': colors['--ink'] },
    backgroundColor: { default: 'transparent', ':hover': colors['--hover'] },
    fontSize: 12.5,
    fontWeight: 500,
    cursor: 'pointer',
  },
  aiMuted: {
    margin: 0,
    color: colors['--muted'],
    fontSize: 12.5,
    lineHeight: 1.45,
  },
  aiPickerWrap: {
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopStyle: 'solid',
    borderTopColor: colors['--rule'],
  },
  aiLive: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopStyle: 'solid',
    borderTopColor: colors['--rule'],
    color: colors['--ai'],
    fontSize: 13,
  },
  aiStatusWrap: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopStyle: 'solid',
    borderTopColor: colors['--rule'],
  },
  aiTriggerRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    paddingTop: 4,
  },
  aiTriggerButton: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
  },
  aiKeys: {
    color: colors['--muted'],
    fontSize: 12,
  },
  aiTip: {
    paddingInline: 6,
  },
});

const SNAPSHOT_TABS: readonly TabSpec[] = TABS.filter((t) => t.id !== 'ai');
const IDLE_AI_PHASE = signal<AiPhase>({ kind: 'idle' });

function panelLabel(session: NoteSession): string {
  return session.snapshot ? 'Comments and Suggestions' : 'Comments, Suggestions, and AI';
}

/** Side panel toggle button inside the dock (D44). */
export function SidePanelToggle({
  session,
  open,
  onToggle,
  buttonRef,
}: {
  session: NoteSession;
  open: boolean;
  onToggle: (detail: number) => void;
  buttonRef: RefObject<HTMLButtonElement | null>;
}) {
  const openComments = useSignal(session.comments.openCount);
  const pending = useSignal(session.suggestions.pending);
  const phase = useSignal(session.snapshot ? IDLE_AI_PHASE : aiState(session).phase);
  const aiBusy = isBusy(phase);
  const totalCount = openComments + pending.length;
  const [tip, setTip] = useState(false);
  const label = panelLabel(session);

  const details: string[] = [];
  if (openComments > 0) {
    details.push(plural(openComments, 'open comment', 'open comments'));
  }
  if (pending.length > 0) {
    details.push(`${pending.length} pending`);
  }
  if (aiBusy) {
    details.push('jot AI is writing');
  }
  const description = details.length > 0 ? details.join(', ') : undefined;
  const indicatorKind = aiBusy
    ? 'ai'
    : openComments > 0 && pending.length === 0
      ? 'comments'
      : 'suggestions';

  return (
    <span
      {...stylex.props(dockTooltip.wrap)}
      onPointerEnter={() => setTip(true)}
      onPointerLeave={() => setTip(false)}
    >
      <button
        ref={buttonRef}
        type="button"
        {...stylex.props(dockButton.base, dockButton.icon, open && styles.toggleOn)}
        aria-expanded={open}
        aria-controls="jot-side-panel"
        aria-label={label}
        aria-description={description}
        data-testid="panel-toggle"
        onFocus={(event) => setTip(event.target.matches(':focus-visible'))}
        onBlur={() => setTip(false)}
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          setTip(false);
          onToggle(event.detail);
        }}
      >
        <Icon name="comment" />
      </button>
      {totalCount > 0 ? (
        <span
          {...stylex.props(styles.badge, aiBusy && styles.badgeAi)}
          aria-hidden="true"
          data-testid="panel-indicator"
          data-kind={indicatorKind}
        >
          {totalCount > 99 ? '99+' : totalCount}
        </span>
      ) : aiBusy ? (
        <span
          {...stylex.props(styles.indicator, styles.indicatorAi)}
          aria-hidden="true"
          data-testid="panel-indicator"
          data-kind="ai"
        />
      ) : null}
      {tip && (
        <span {...stylex.props(dockTooltip.pill)} role="tooltip">
          {open ? 'Hide panel' : label}
        </span>
      )}
    </span>
  );
}

/**
 * The side panel (docked right on desktop >= 960px, modal bottom sheet below
 * 960px). Focus moves into the sheet on open (and into the desktop panel when
 * opened from the keyboard), and returns to `toggleRef` on close.
 */
export function SidePanel({
  session,
  open,
  desktop,
  tab,
  viaKeyboard,
  onSelectTab,
  onClose,
}: {
  session: NoteSession;
  open: boolean;
  desktop: boolean;
  tab: SidePanelTab;
  viaKeyboard: boolean;
  onSelectTab: (tab: SidePanelTab) => void;
  onClose: (returnFocus?: boolean) => void;
}) {
  const containerRef = useRef<HTMLElement>(null);
  const tabRefs = useRef<Record<SidePanelTab, HTMLButtonElement | null>>({
    comments: null,
    suggestions: null,
    ai: null,
  });
  const activeTabRef = useRef(tab);
  useEffect(() => {
    activeTabRef.current = tab;
  }, [tab]);

  // Move focus into the panel on open when modal (phone sheet) or keyboard-opened,
  // unless a comment draft composer is active and taking focus itself.
  useEffect(() => {
    if (!open) {
      return;
    }
    if (activeTabRef.current === 'comments' && session.comments.draft.peek() !== null) {
      return;
    }
    if (!desktop || viaKeyboard) {
      tabRefs.current[activeTabRef.current]?.focus();
    }
  }, [open, desktop, viaKeyboard, session]);

  // Escape closes (always for the modal phone sheet; on desktop when focus is inside the panel),
  // and Tab / Shift+Tab wrap inside the modal phone sheet so focus never leaks behind the scrim.
  useEffect(() => {
    if (!open) {
      return;
    }
    const FOCUSABLE =
      'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (!desktop || containerRef.current?.contains(document.activeElement)) {
          event.preventDefault();
          event.stopPropagation();
          onClose(true);
        }
        return;
      }
      if (!desktop && event.key === 'Tab') {
        const container = containerRef.current;
        if (container === null) {
          return;
        }
        const focusables = [...container.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
          (element) => element.tabIndex >= 0 && element.getClientRects().length > 0,
        );
        if (focusables.length === 0) {
          event.preventDefault();
          return;
        }
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        const active = document.activeElement as HTMLElement | null;
        if (active === null || !container.contains(active)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        } else if (event.shiftKey && active === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, desktop, onClose]);

  if (!open) {
    return null;
  }

  const handleClose = () => {
    onClose(true);
  };

  const tabs = <TabBar session={session} tab={tab} tabRefs={tabRefs} onSelectTab={onSelectTab} />;

  const closeButton = (
    <button
      type="button"
      {...stylex.props(styles.close)}
      aria-label="Close panel"
      data-testid="panel-close"
      onClick={handleClose}
    >
      <Icon name="cross" />
    </button>
  );

  const body = (
    <div
      id={`jot-panel-tab-${tab}`}
      role="tabpanel"
      aria-labelledby={`jot-tab-${tab}`}
      {...stylex.props(styles.scroll)}
    >
      {tab === 'comments' && (
        <CommentsTab
          session={session}
          desktop={desktop}
          onJumped={() => {
            if (!desktop) {
              onClose(false);
            }
          }}
        />
      )}
      {tab === 'suggestions' && (
        <SuggestionsTab
          session={session}
          onJumped={() => {
            if (!desktop) {
              onClose(false);
            }
          }}
        />
      )}
      {tab === 'ai' && !session.snapshot && (
        <AiTab
          session={session}
          onAskTriggered={() => {
            if (!desktop) {
              onClose(false);
            }
          }}
        />
      )}
    </div>
  );

  const label = panelLabel(session);

  if (!desktop) {
    return (
      <>
        <div
          {...stylex.props(styles.scrim)}
          data-own-press=""
          data-testid="panel-scrim"
          onClick={() => onClose(true)}
        />
        <section
          ref={containerRef}
          id="jot-side-panel"
          {...stylex.props(styles.sheet)}
          role="dialog"
          aria-modal="true"
          aria-label={label}
          data-side-panel="sheet"
          data-own-press=""
          data-testid="side-panel"
        >
          <span {...stylex.props(styles.handle)} aria-hidden="true" />
          <div {...stylex.props(styles.sheetHead)}>
            {tabs}
            {closeButton}
          </div>
          {body}
        </section>
      </>
    );
  }

  return (
    <aside
      ref={containerRef}
      id="jot-side-panel"
      {...stylex.props(styles.panel)}
      aria-label={label}
      data-side-panel="rail"
      data-own-press=""
      data-testid="side-panel"
    >
      <div {...stylex.props(styles.panelHead)}>
        {tabs}
        {closeButton}
      </div>
      {body}
    </aside>
  );
}

function TabBar({
  session,
  tab,
  tabRefs,
  onSelectTab,
}: {
  session: NoteSession;
  tab: SidePanelTab;
  tabRefs: RefObject<Record<SidePanelTab, HTMLButtonElement | null>>;
  onSelectTab: (tab: SidePanelTab) => void;
}) {
  const visibleTabs = session.snapshot ? SNAPSHOT_TABS : TABS;
  const openComments = useSignal(session.comments.openCount);
  const pendingCount = useSignal(session.suggestions.pending).length;
  const aiBusy = isBusy(useSignal(session.snapshot ? IDLE_AI_PHASE : aiState(session).phase));

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = visibleTabs.findIndex((t) => t.id === tab);
    let next: number | null = null;
    if (event.key === 'ArrowRight') {
      next = (index + 1) % visibleTabs.length;
    } else if (event.key === 'ArrowLeft') {
      next = (index - 1 + visibleTabs.length) % visibleTabs.length;
    } else if (event.key === 'Home') {
      next = 0;
    } else if (event.key === 'End') {
      next = visibleTabs.length - 1;
    }
    if (next !== null) {
      event.preventDefault();
      const target = visibleTabs[next]!.id;
      onSelectTab(target);
      tabRefs.current[target]?.focus();
    }
  };

  return (
    <div
      role="tablist"
      aria-label="Panel sections"
      {...stylex.props(styles.tablist)}
      onKeyDown={onKeyDown}
    >
      {visibleTabs.map((item) => {
        const selected = tab === item.id;
        return (
          <button
            key={item.id}
            ref={(element) => {
              tabRefs.current[item.id] = element;
            }}
            id={`jot-tab-${item.id}`}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={`jot-panel-tab-${item.id}`}
            tabIndex={selected ? 0 : -1}
            data-testid={`panel-tab-${item.id}`}
            {...stylex.props(styles.tab, selected && styles.tabOn)}
            onClick={() => onSelectTab(item.id)}
          >
            {item.label}
            {item.id === 'comments' && openComments > 0 && (
              <span {...stylex.props(styles.tabCount)}>{openComments}</span>
            )}
            {item.id === 'suggestions' && pendingCount > 0 && (
              <span {...stylex.props(styles.tabCount)}>{pendingCount}</span>
            )}
            {item.id === 'ai' && aiBusy && (
              <span {...stylex.props(styles.tabDot)} aria-label="running" />
            )}
          </button>
        );
      })}
    </div>
  );
}

/* ---------- Suggestions tab (100% real data) ---------- */

function kindWord(kind: SuggestionDetails['kind']): string {
  return kind === 'insertion'
    ? 'an insertion'
    : kind === 'deletion'
      ? 'a deletion'
      : 'a replacement';
}

function useOrderedPending(session: NoteSession): SuggestionDetails[] {
  const pending = useSignal(session.suggestions.pending);
  const revision = useSignal(session.suggestions.revision);
  const [tick, setTick] = useState(0);
  useEffect(
    () => session.editor.registerUpdateListener(() => setTick((n) => n + 1)),
    [session.editor],
  );
  void pending;
  void revision;
  void tick;
  return session.suggestions.orderedPending();
}

function SectionHead({
  title,
  count,
  action,
}: {
  title: string;
  count?: number;
  action?: ReactNode;
}) {
  return (
    <h3 {...stylex.props(styles.sectionHead)}>
      {title}
      {count !== undefined && <span {...stylex.props(styles.count)}>{count}</span>}
      {action}
    </h3>
  );
}

function SuggestionsTab({ session, onJumped }: { session: NoteSession; onJumped: () => void }) {
  const { suggestions } = session;
  const pending = useOrderedPending(session);
  const decided = useSignal(suggestions.decided);
  const atSelection = useSignal(suggestions.atSelection);
  const suggesting = useSignal(suggestions.suggesting);
  const deciding = useSignal(suggestions.deciding);
  const editable = useEditable(session.editor);
  const [confirming, setConfirming] = useState<{ verdict: Verdict; count: number } | null>(null);
  const activeConfirm =
    confirming !== null && pending.length > 1 && confirming.count === pending.length
      ? confirming.verdict
      : null;
  const confirmRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (activeConfirm !== null) {
      confirmRef.current?.focus();
    }
  }, [activeConfirm]);

  return (
    <>
      <section {...stylex.props(styles.section)} data-testid="panel-suggestions-section">
        <SectionHead
          title="Pending"
          count={pending.length}
          action={
            pending.length > 1 ? (
              <span {...stylex.props(styles.bulkBar)}>
                <button
                  type="button"
                  {...stylex.props(styles.headAction)}
                  disabled={!editable || deciding}
                  data-testid="panel-accept-all"
                  onClick={() => setConfirming({ verdict: VERDICT_ACCEPT, count: pending.length })}
                >
                  Accept all
                </button>
                <button
                  type="button"
                  {...stylex.props(styles.headAction)}
                  disabled={!editable || deciding}
                  data-testid="panel-reject-all"
                  onClick={() => setConfirming({ verdict: VERDICT_REJECT, count: pending.length })}
                >
                  Reject all
                </button>
              </span>
            ) : undefined
          }
        />

        {activeConfirm !== null && (
          <div
            {...stylex.props(styles.confirmBox)}
            role="group"
            aria-labelledby="jot-panel-confirm-all"
            data-testid="panel-confirm-box"
          >
            <span id="jot-panel-confirm-all">
              {activeConfirm === VERDICT_ACCEPT ? 'Accept' : 'Reject'} all{' '}
              {plural(pending.length, 'suggestion', 'suggestions')}? This can't be undone.
            </span>
            <span {...stylex.props(styles.confirmActions)}>
              <button
                ref={confirmRef}
                type="button"
                {...stylex.props(panelButton.go)}
                disabled={!editable || deciding}
                data-testid="panel-confirm-all"
                onClick={() => {
                  const verdict = activeConfirm;
                  setConfirming(null);
                  void suggestions.decideAll(verdict);
                }}
              >
                {activeConfirm === VERDICT_ACCEPT ? 'Accept all' : 'Reject all'}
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

        {pending.length === 0 ? (
          <div {...stylex.props(styles.empty)} data-testid="panel-suggestions-empty">
            <p {...stylex.props(styles.emptyTitle)}>No pending suggestions.</p>
            <p {...stylex.props(styles.emptyBody)}>
              {suggesting
                ? 'Suggesting is on. Type in the note to suggest edits.'
                : editable
                  ? 'Switch to Suggesting mode to propose edits without changing the note directly.'
                  : session.snapshot
                    ? 'This snapshot is read only.'
                    : 'This note is read only.'}
            </p>
            {editable && !suggesting && (
              <button
                type="button"
                {...stylex.props(panelButton.go)}
                data-testid="panel-start-suggesting"
                onClick={() => suggestions.setSuggesting(true)}
              >
                Switch to Suggesting
              </button>
            )}
          </div>
        ) : (
          <ul {...stylex.props(styles.list)} data-testid="panel-suggestions-list">
            {pending.map((details) => {
              const active = atSelection?.ids.includes(details.id) ?? false;
              return (
                <li
                  key={details.id}
                  {...stylex.props(styles.row, active && styles.rowActive)}
                  data-testid="panel-suggestion"
                  data-suggestion-id={details.id}
                >
                  <button
                    type="button"
                    {...stylex.props(styles.jumpButton)}
                    data-testid="panel-suggestion-jump"
                    onClick={() => {
                      suggestions.focus(details.id);
                      onJumped();
                    }}
                  >
                    <span {...stylex.props(styles.rowLine)}>
                      <span
                        {...stylex.props(styles.dot)}
                        style={details.color === null ? undefined : peerStyle(details.color)}
                        aria-hidden="true"
                      />
                      <span>
                        <b {...stylex.props(styles.name)}>{details.author}</b>{' '}
                        <span {...stylex.props(styles.meta)}>
                          suggested {kindWord(details.kind)}
                          {details.at > 0 ? ` · ${ago(details.at)}` : ''}
                        </span>
                      </span>
                    </span>
                    <span {...stylex.props(styles.change)}>
                      {details.deletedText !== '' && (
                        <del {...stylex.props(styles.del)}>{details.deletedText}</del>
                      )}
                      {details.kind === 'replacement' && (
                        <span {...stylex.props(styles.arrow)} aria-hidden="true">
                          →
                        </span>
                      )}
                      {details.insertedText !== '' && (
                        <ins {...stylex.props(styles.ins)}>{details.insertedText}</ins>
                      )}
                    </span>
                  </button>
                  <div {...stylex.props(styles.decideActions)}>
                    <button
                      type="button"
                      {...stylex.props(panelButton.go, styles.smallButton)}
                      disabled={!editable || deciding}
                      aria-label={decisionName('Accept', details)}
                      data-testid="panel-suggestion-accept"
                      onClick={() => void suggestions.decide(VERDICT_ACCEPT, [details.id])}
                    >
                      <Icon name="check" />
                      Accept
                    </button>
                    <button
                      type="button"
                      {...stylex.props(panelButton.quiet, styles.smallButton)}
                      disabled={!editable || deciding}
                      aria-label={decisionName('Reject', details)}
                      data-testid="panel-suggestion-reject"
                      onClick={() => void suggestions.decide(VERDICT_REJECT, [details.id])}
                    >
                      <Icon name="cross" />
                      Reject
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {decided.length > 0 && (
        <section {...stylex.props(styles.section)} data-testid="panel-decided-section">
          <SectionHead title="Decided" count={decided.length} />
          <ul {...stylex.props(styles.list)} data-testid="panel-decided-list">
            {decided.map((entry) => (
              <DecidedRow key={entry.seq} entry={entry} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function decisionHeadline(entry: DecidedEntry): string {
  const actor = entry.by !== null ? `${entry.by} ` : '';
  const verb = entry.by !== null ? entry.verdict : capitalize(entry.verdict);
  if (entry.items.length === 1) {
    const item = entry.items[0]!;
    const whose = item.author === 'You' ? 'your' : `${item.author}’s`;
    return `${actor}${verb} ${whose} ${item.kind}`;
  }
  if (entry.items.length > 1) {
    return `${actor}${verb} ${plural(entry.items.length, 'suggestion', 'suggestions')}`;
  }
  return `${actor}${verb} a suggestion`;
}

function capitalize(word: string): string {
  return word.length === 0 ? word : word[0]!.toUpperCase() + word.slice(1);
}

function DecidedRow({ entry }: { entry: DecidedEntry }) {
  const single = entry.items.length === 1 ? entry.items[0]! : null;
  return (
    <li {...stylex.props(styles.row)} data-testid="panel-decision">
      <div {...stylex.props(styles.rowLine)}>
        <span
          {...stylex.props(styles.dot)}
          style={single !== null && single.color !== null ? peerStyle(single.color) : undefined}
          aria-hidden="true"
        />
        <span>
          <span {...stylex.props(styles.name)}>{decisionHeadline(entry)}</span>
          <span {...stylex.props(styles.meta)}> · {ago(entry.at)}</span>
        </span>
        <span
          {...stylex.props(styles.seq)}
          title={`Room decision #${entry.seq}`}
          data-testid="decision-seq"
        >
          #{entry.seq}
        </span>
      </div>
      {single !== null && (single.deletedText !== '' || single.insertedText !== '') && (
        <div {...stylex.props(styles.change)}>
          {single.deletedText !== '' && (
            <del {...stylex.props(styles.del)}>{single.deletedText}</del>
          )}
          {single.kind === 'replacement' && (
            <span {...stylex.props(styles.arrow)} aria-hidden="true">
              →
            </span>
          )}
          {single.insertedText !== '' && (
            <ins {...stylex.props(styles.ins)}>{single.insertedText}</ins>
          )}
        </div>
      )}
    </li>
  );
}

/* ---------- AI tab (100% real data, zero fake collaborator jobs) ---------- */

function AiTab({ session, onAskTriggered }: { session: NoteSession; onAskTriggered: () => void }) {
  const models = aiModels();
  const device = useSignal(models.device);
  const chosen = useSignal(models.chosen);
  const form = useAskForm(session);
  const ui = askUi(session);
  const dockOpen = useSignal(ui.open);
  const instruction = useSignal(ui.instruction);
  const suggesting = useSignal(session.suggestions.suggesting);
  const editable = useEditable(session.editor) && !suggesting;
  const [picking, setPicking] = useState(false);

  const { ai, phase, model, availability, unavailable, consent, busy } = form;

  useEffect(() => {
    void models.probe().then(() => {
      void models.refreshCache();
      void ai.refresh();
    });
  }, [models, ai]);

  // Keep model summary fresh whenever the chosen model changes.
  useEffect(() => {
    void ai.refresh();
  }, [chosen, ai]);

  const activeId = device === null ? null : activeModel(device, chosen);
  const modelName = model?.name ?? (activeId !== null ? MODELS[activeId].name : null);

  return (
    <section {...stylex.props(styles.section)} data-testid="panel-ai-tab">
      <div {...stylex.props(styles.aiCard)}>
        <div {...stylex.props(styles.aiRow)}>
          <Icon name="spark" xstyle={styles.spark} />
          <span>
            {modelName ? (
              <>
                Ask AI uses{' '}
                <span {...stylex.props(styles.aiModel)} data-testid="panel-ai-model">
                  {modelName}
                </span>
              </>
            ) : availability === 'checking' ? (
              'Checking this device…'
            ) : (
              'No AI model on this device'
            )}
          </span>
          <button
            type="button"
            {...stylex.props(styles.aiChange)}
            aria-expanded={picking}
            data-testid="panel-ai-change"
            onClick={() => setPicking((value) => !value)}
          >
            {picking ? 'Done' : 'Change'}
          </button>
        </div>

        {unavailable ? (
          <AskUnavailable form={form} />
        ) : (
          <p {...stylex.props(styles.aiMuted)}>
            {availability === 'available'
              ? 'Runs on this device, so your text never leaves it.'
              : 'Downloads to this device after you agree.'}
          </p>
        )}

        {picking && (
          <div {...stylex.props(styles.aiPickerWrap)} data-testid="panel-ai-picker">
            <ModelPicker session={session} radioName="jot-panel-ai-model" />
          </div>
        )}

        {consent !== null && (
          <div {...stylex.props(styles.aiStatusWrap)}>
            <AskConsent
              form={form}
              instruction={instruction}
              showHint={false}
              announce={!dockOpen}
            />
          </div>
        )}

        {phase.kind === 'thinking' && (
          <div {...stylex.props(styles.aiLive)} data-testid="panel-ai-progress">
            <span>jot AI is writing{instruction ? ` · “${instruction}”` : '…'}</span>
            <button
              type="button"
              {...stylex.props(panelButton.quiet, styles.smallButton)}
              data-testid="panel-ai-stop"
              onClick={() => ai.cancel()}
            >
              Stop
            </button>
          </div>
        )}

        {phase.kind === 'downloading' && (
          <div {...stylex.props(styles.aiStatusWrap)} data-testid="panel-ai-progress">
            <AskMeta form={form} announce={!dockOpen} />
            <div>
              <button
                type="button"
                {...stylex.props(panelButton.quiet, styles.smallButton)}
                data-testid="panel-ai-stop"
                onClick={() => ai.cancel()}
              >
                Stop
              </button>
            </div>
          </div>
        )}

        {phase.kind === 'error' && (
          <div {...stylex.props(styles.aiStatusWrap)}>
            <AskMeta form={form} announce={!dockOpen} />
            <div>
              <button
                type="button"
                {...stylex.props(panelButton.quiet, styles.smallButton)}
                onClick={() => ai.dismiss()}
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {!unavailable && !busy && consent === null && (
          <div {...stylex.props(styles.aiTriggerRow)}>
            <button
              type="button"
              {...stylex.props(panelButton.go, styles.aiTriggerButton)}
              disabled={!editable}
              data-testid="panel-ask-ai"
              onClick={() => {
                onAskTriggered();
                openAsk(session);
              }}
            >
              Ask AI
            </button>
            <span {...stylex.props(styles.aiKeys)}>{ASK_KEYS}</span>
          </div>
        )}
      </div>

      {!unavailable && (
        <p {...stylex.props(styles.aiMuted, styles.aiTip)}>
          {suggesting
            ? 'Ask AI waits for Editing mode. Switch out of Suggesting to ask jot AI.'
            : !editable
              ? 'This note is read only.'
              : `Select text or place the caret in a block, then press ${ASK_KEYS} to ask jot AI to rewrite it.`}
        </p>
      )}
    </section>
  );
}
