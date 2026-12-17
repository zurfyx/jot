import * as stylex from '@stylexjs/stylex';
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import { NOTE_MAX_BYTES } from '../../shared/limits';
import { colors, motion } from '../theme/tokens.stylex';
import { copyNoteLink, copyText, linkCopied, readNoteTitle } from './actions';
import { isBusy } from './ai/AskAI';
import { aiState, JOT_AI_COLOR, JOT_AI_NAME } from './ai/controller';
import { COPY_LINK_HINT } from './Dock';
import { formatBytes } from './format';
import { Icon } from './icons';
import { MenuSeparator } from './menu';
import { facepileLabel, initial, peerStyle, type Person, usePeople, visibleFaces } from './people';
import { jumpToCollaboratorCaret } from './RemoteCarets';
import type { NoteSession } from './session';
import { buildSnapshotUrl, downloadJotBytes, encodeJotFile } from './snapshot';
import { useMediaQuery } from './useMediaQuery';
import { useSignal } from './useSignal';

const PHONE_QUERY = '(max-width: 640px)';

const fadeIn = stylex.keyframes({ from: { opacity: 0 } });
const popDown = stylex.keyframes({
  from: { opacity: 0, transform: 'translateY(-4px)' },
});

const styles = stylex.create({
  anchor: {
    position: 'relative',
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
  },
  copiedChip: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '5px',
    height: '28px',
    paddingBlock: 0,
    paddingInline: '9px',
    borderRadius: '999px',
    backgroundColor: colors['--hover'],
    color: colors['--ink'],
    fontSize: '12.5px',
    fontWeight: 500,
    whiteSpace: 'nowrap',
    animationName: fadeIn,
    animationDuration: motion['--enter'],
    animationTimingFunction: motion['--ease'],
  },
  trigger: {
    display: 'inline-flex',
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: 'auto',
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: '30px',
    height: '30px',
    paddingBlock: 0,
    paddingInline: '5px',
    borderRadius: '999px',
    backgroundColor: {
      default: 'transparent',
      ':hover': colors['--hover'],
      '[aria-expanded="true"]': colors['--hover'],
    },
    transitionProperty: 'background-color',
    transitionDuration: '150ms',
    transitionTimingFunction: 'ease-out',
  },
  faces: {
    display: 'inline-flex',
    alignItems: 'center',
    paddingLeft: '4px',
  },
  face: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '20px',
    height: '20px',
    marginLeft: '-4px',
    borderRadius: '50%',
    backgroundColor: 'var(--peer)',
    boxShadow: `0 0 0 2px ${colors['--bg']}`,
    color: colors['--peer-ink'],
    fontSize: '10px',
    fontWeight: 650,
    lineHeight: 1,
    animationName: fadeIn,
    animationDuration: motion['--enter'],
    animationTimingFunction: motion['--ease'],
  },
  more: {
    backgroundColor: colors['--hover'],
    color: colors['--muted'],
    width: 'auto',
    minWidth: '20px',
    paddingInline: '5px',
    borderRadius: '999px',
  },
  popover: {
    position: 'absolute',
    top: 'calc(100% + 8px)',
    right: 0,
    zIndex: 40,
    width: 'min(312px, calc(100vw - 20px))',
    maxHeight: 'calc(100dvh - 76px)',
    overflowY: 'auto',
    paddingBlock: '8px',
    paddingInline: '6px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors['--rule'],
    borderRadius: '14px',
    backgroundColor: colors['--bg'],
    boxShadow: `0 14px 40px ${colors['--shadow']}`,
    animationName: popDown,
    animationDuration: motion['--pop'],
    animationTimingFunction: motion['--ease'],
    outlineStyle: { default: null, ':focus': 'none' },
  },
  sectionHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '8px',
    paddingTop: '2px',
    paddingBottom: '6px',
    paddingInline: '10px',
  },
  sectionTitle: {
    margin: 0,
    fontSize: '11.5px',
    fontWeight: 600,
    color: colors['--muted'],
  },
  sectionCount: {
    fontSize: '11.5px',
    color: colors['--muted'],
  },
  peopleList: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    margin: 0,
    padding: 0,
    listStyleType: 'none',
  },
  personRow: {
    display: 'flex',
    width: '100%',
    alignItems: 'center',
    gap: '9px',
    paddingBlock: '6px',
    paddingInline: '10px',
    borderRadius: '8px',
    color: colors['--ink'],
    fontSize: '13.5px',
    lineHeight: 1.35,
    textAlign: 'left',
  },
  personJump: {
    backgroundColor: {
      default: 'transparent',
      ':hover': colors['--hover'],
      ':focus-visible': colors['--hover'],
    },
    transitionProperty: 'background-color',
    transitionDuration: '120ms',
    transitionTimingFunction: 'ease-out',
  },
  personAvatar: {
    display: 'inline-flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    width: '22px',
    height: '22px',
    borderRadius: '50%',
    backgroundColor: 'var(--peer)',
    color: colors['--peer-ink'],
    fontSize: '10.5px',
    fontWeight: 650,
    lineHeight: 1,
  },
  personNameWrap: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    minWidth: 0,
    flexGrow: 1,
  },
  personName: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontWeight: 500,
    color: colors['--ink'],
  },
  aiWritingText: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontWeight: 550,
    color: colors['--ai'],
  },
  youBadge: {
    flexShrink: 0,
    paddingBlock: '1px',
    paddingInline: '6px',
    borderRadius: '999px',
    backgroundColor: colors['--hover'],
    color: colors['--muted'],
    fontSize: '11px',
    fontWeight: 550,
    lineHeight: 1.4,
  },
  personMeta: {
    display: 'inline-flex',
    flexShrink: 0,
    alignItems: 'center',
    gap: '4px',
    marginLeft: 'auto',
    fontSize: '12px',
    color: colors['--muted'],
    whiteSpace: 'nowrap',
  },
  soloCopy: {
    margin: 0,
    paddingTop: '4px',
    paddingBottom: '4px',
    paddingInline: '10px',
    fontSize: '12.5px',
    lineHeight: 1.45,
    color: colors['--muted'],
  },
  actions: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
  },
  action: {
    display: 'flex',
    width: '100%',
    alignItems: 'flex-start',
    gap: '10px',
    paddingBlock: '8px',
    paddingInline: '10px',
    borderRadius: '8px',
    color: colors['--ink'],
    textAlign: 'left',
    backgroundColor: {
      default: 'transparent',
      ':hover': colors['--hover'],
      ':focus-visible': colors['--hover'],
    },
    transitionProperty: 'background-color',
    transitionDuration: '120ms',
    transitionTimingFunction: 'ease-out',
  },
  actionPrimary: {
    backgroundColor: {
      default: colors['--hover'],
      ':hover': colors['--select'],
      ':focus-visible': colors['--select'],
    },
  },
  actionIconWrap: {
    display: 'inline-flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    height: '19px',
  },
  actionBody: {
    display: 'flex',
    flexDirection: 'column',
    flexGrow: 1,
    minWidth: 0,
    gap: '2px',
  },
  actionHead: {
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: '8px',
  },
  actionTitle: {
    fontSize: '13.5px',
    fontWeight: 500,
    lineHeight: 1.35,
    color: colors['--ink'],
  },
  actionTitlePrimary: {
    fontWeight: 600,
  },
  actionHint: {
    flexShrink: 0,
    fontSize: '12px',
    color: colors['--muted'],
    whiteSpace: 'nowrap',
  },
  actionSub: {
    fontSize: '12px',
    lineHeight: 1.35,
    color: colors['--muted'],
  },
  actionSubError: {
    color: colors['--bad'],
  },
  footer: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '8px',
    paddingTop: '2px',
    paddingBottom: '2px',
    paddingInline: '10px',
    fontSize: '12px',
    color: colors['--muted'],
  },
  footerWarn: {
    color: colors['--warn'],
  },
  footerFull: {
    color: colors['--bad'],
  },
  icon12: {
    width: '12px',
    height: '12px',
  },
  icon13: {
    width: '13px',
    height: '13px',
  },
  icon15: {
    width: '15px',
    height: '15px',
  },
  iconOk: {
    color: colors['--ok'],
  },
  iconBad: {
    color: colors['--bad'],
  },
  iconMuted: {
    color: colors['--muted'],
  },
});

type SnapFlash =
  'idle' | 'copied' | 'copy-failed' | 'fallback-large' | 'fallback-unsupported' | 'fallback-failed';

function useFlashValue<T>(idle: T, ms = 1800): [T, (next: T) => void] {
  const [value, setValue] = useState<T>(idle);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) {
        clearTimeout(timer.current);
      }
    },
    [],
  );
  const flash = useCallback(
    (next: T) => {
      setValue(next);
      if (timer.current !== null) {
        clearTimeout(timer.current);
      }
      timer.current = setTimeout(() => {
        timer.current = null;
        setValue(idle);
      }, ms);
    },
    [idle, ms],
  );
  return [value, flash];
}

function movePopoverFocus(event: ReactKeyboardEvent<HTMLElement>): void {
  const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End'];
  if (!keys.includes(event.key)) {
    return;
  }
  const items = [
    ...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
  ];
  if (items.length === 0) {
    return;
  }
  event.preventDefault();
  const index = items.indexOf(document.activeElement as HTMLButtonElement);
  let next: number;
  if (event.key === 'End') {
    next = items.length - 1;
  } else if (event.key === 'Home') {
    next = 0;
  } else if (event.key === 'ArrowDown') {
    next = index < 0 ? 0 : (index + 1) % items.length;
  } else {
    next = index < 0 ? items.length - 1 : (index - 1 + items.length) % items.length;
  }
  items[next]?.focus();
}

/**
 * Bare top-right facepile button and People & Share popover (D47).
 *
 * At rest, only the borderless avatar stack shows beside the status pill;
 * pressing ⌘⇧C while closed shows a brief quiet "Link copied" chip beside it.
 * Clicking or pressing Enter/Space opens the People & Share popover with live
 * presence (Figma-style jump to collaborator caret), live link, permanent
 * snapshot link, .jot export, and note size against the 2 MB cap.
 */
export function Facepile({ session, inert = false }: { session: NoteSession; inert?: boolean }) {
  const copied = useSignal(linkCopied);
  const bytes = useSignal(session.bytes);
  const cap = useSignal(session.cap);
  const aiPhase = useSignal(aiState(session).phase);
  const aiBusy = isBusy(aiPhase);
  const phone = useMediaQuery(PHONE_QUERY);

  const [open, setOpen] = useState(false);
  const [prevInert, setPrevInert] = useState(inert);
  if (inert !== prevInert) {
    setPrevInert(inert);
    if (inert) {
      setOpen(false);
    }
  }
  const [viaKeyboard, setViaKeyboard] = useState(false);
  const [liveError, flashLiveError] = useFlashValue<boolean>(false, 3000);
  const [snapFlash, flashSnap] = useFlashValue<SnapFlash>('idle', 2400);
  const [exported, flashExport] = useFlashValue<boolean>(false, 1800);

  const isOpen = open && !inert;
  const people = usePeople(session, { checkCarets: isOpen });

  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const returnFocusRef = useRef(false);

  const close = useCallback((returnFocus: boolean) => {
    returnFocusRef.current = returnFocus;
    setOpen(false);
  }, []);

  // Restore focus to the facepile button after closing via Esc, jump, or blank-page click.
  useEffect(() => {
    if (!isOpen && returnFocusRef.current) {
      returnFocusRef.current = false;
      if (!inert) {
        triggerRef.current?.focus({ preventScroll: true });
      }
    }
  }, [isOpen, inert]);

  // Focus inside the popover on open: first button via keyboard, dialog container via pointer.
  useEffect(() => {
    if (!isOpen) {
      return;
    }
    if (viaKeyboard) {
      const firstButton =
        popoverRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)');
      if (firstButton !== null && firstButton !== undefined) {
        firstButton.focus();
      } else {
        popoverRef.current?.focus({ preventScroll: true });
      }
    } else {
      popoverRef.current?.focus({ preventScroll: true });
    }
  }, [isOpen, viaKeyboard]);

  // Dismiss on Escape or click outside.
  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target !== null && !wrapRef.current?.contains(target)) {
        const clickedControl =
          target.closest('button, a, input, textarea, select, [role="menuitem"]') !== null;
        close(!clickedControl);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && wrapRef.current?.closest('[inert]') === null) {
        event.preventDefault();
        event.stopPropagation();
        close(true);
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [isOpen, close]);

  const { shown, more } = visibleFaces(people, phone);
  const names = people.map((person) => (person.self ? `${person.name} (you)` : person.name));
  const accessibleName = facepileLabel(people.length);

  // Whether jot AI is already represented in awareness while Ask AI runs.
  const hasAiInPeople = people.some(
    (person) => !person.self && person.name === JOT_AI_NAME && person.color === JOT_AI_COLOR,
  );
  const showSyntheticAiRow = aiBusy && !hasAiInPeople;
  const solo = people.length <= 1 && !aiBusy;

  const handleCopyLive = async () => {
    const ok = await copyNoteLink(session);
    if (!ok) {
      flashLiveError(true);
    } else if (liveError) {
      flashLiveError(false);
    }
  };

  const handleCopySnapshot = async () => {
    const result = await buildSnapshotUrl(session.doc, window.location.origin);
    if (result.ok) {
      const ok = await copyText(result.url);
      flashSnap(ok ? 'copied' : 'copy-failed');
      return;
    }
    // Falls back cleanly to a .jot download when over 16 KB, unsupported, or compression fails.
    downloadJotBytes(encodeJotFile(session.doc), readNoteTitle(session));
    if (result.reason === 'too-large') {
      flashSnap('fallback-large');
    } else if (result.reason === 'unsupported') {
      flashSnap('fallback-unsupported');
    } else {
      flashSnap('fallback-failed');
    }
  };

  const handleExport = () => {
    downloadJotBytes(encodeJotFile(session.doc), readNoteTitle(session));
    flashExport(true);
  };

  const handleJump = (clientID: number) => {
    close(true);
    jumpToCollaboratorCaret(session, clientID);
  };

  return (
    <div
      ref={wrapRef}
      {...stylex.props(styles.anchor)}
      onBlur={(event) => {
        if (!isOpen) {
          return;
        }
        const next = event.relatedTarget as Node | null;
        if (
          next !== null &&
          !wrapRef.current?.contains(next) &&
          !(next instanceof HTMLElement && next.dataset.copyHelper !== undefined)
        ) {
          close(false);
        }
      }}
    >
      {copied && !isOpen && (
        <span
          {...stylex.props(styles.copiedChip)}
          role="status"
          aria-live="polite"
          data-testid="link-copied-chip"
        >
          <Icon name="check" xstyle={[styles.icon13, styles.iconOk]} />
          <span>Link copied</span>
        </span>
      )}

      <button
        ref={triggerRef}
        type="button"
        {...stylex.props(styles.trigger)}
        aria-label={accessibleName}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        title={names.length > 0 ? `People and sharing · ${names.join(', ')}` : 'People and sharing'}
        data-testid="facepile-button"
        onClick={(event) => {
          if (isOpen) {
            close(event.detail === 0);
          } else {
            setViaKeyboard(event.detail === 0);
            setOpen(true);
          }
        }}
      >
        <span
          {...stylex.props(styles.faces)}
          aria-hidden="true"
          data-testid="avatars"
          data-count={people.length}
        >
          {shown.map((person) => (
            <span
              key={person.clientID}
              {...stylex.props(styles.face)}
              style={peerStyle(person.color)}
              data-testid="avatar"
            >
              {initial(person.name)}
            </span>
          ))}
          {more > 0 && (
            <span {...stylex.props(styles.face, styles.more)} data-testid="avatar-more">
              +{more}
            </span>
          )}
        </span>
      </button>

      {isOpen && (
        <div
          ref={popoverRef}
          {...stylex.props(styles.popover)}
          role="dialog"
          aria-label="People and sharing"
          tabIndex={-1}
          data-popover=""
          data-testid="facepile-popover"
          onKeyDown={movePopoverFocus}
        >
          <div {...stylex.props(styles.sectionHeader)}>
            <h2 {...stylex.props(styles.sectionTitle)}>Here now</h2>
            {people.length > 1 && (
              <span {...stylex.props(styles.sectionCount)}>{people.length} online</span>
            )}
          </div>

          <ul {...stylex.props(styles.peopleList)} data-testid="popover-people">
            {people.map((person) => (
              <PersonRow
                key={person.clientID}
                person={person}
                aiWriting={
                  aiBusy &&
                  !person.self &&
                  person.name === JOT_AI_NAME &&
                  person.color === JOT_AI_COLOR
                }
                onJump={handleJump}
              />
            ))}
            {showSyntheticAiRow && (
              <li>
                <div
                  {...stylex.props(styles.personRow)}
                  style={peerStyle(JOT_AI_COLOR)}
                  data-testid="popover-person"
                >
                  <span {...stylex.props(styles.personAvatar)} aria-hidden="true">
                    <Icon name="spark" xstyle={styles.icon12} />
                  </span>
                  <span {...stylex.props(styles.personNameWrap)}>
                    <span {...stylex.props(styles.aiWritingText)} data-testid="popover-ai-writing">
                      jot AI · writing
                    </span>
                  </span>
                </div>
              </li>
            )}
          </ul>

          {solo && (
            <p {...stylex.props(styles.soloCopy)} data-testid="popover-solo-copy">
              Just you. Share the link to edit together.
            </p>
          )}

          <MenuSeparator />

          <div {...stylex.props(styles.actions)}>
            <button
              type="button"
              {...stylex.props(styles.action, styles.actionPrimary)}
              data-testid="popover-copy-live-link"
              onClick={() => void handleCopyLive()}
            >
              <span {...stylex.props(styles.actionIconWrap)}>
                <Icon
                  name={copied ? 'check' : liveError ? 'cross' : 'link'}
                  xstyle={[
                    styles.icon15,
                    copied && styles.iconOk,
                    !copied && liveError && styles.iconBad,
                  ]}
                />
              </span>
              <span {...stylex.props(styles.actionBody)}>
                <span {...stylex.props(styles.actionHead)}>
                  <span {...stylex.props(styles.actionTitle, styles.actionTitlePrimary)}>
                    {copied ? 'Link copied' : liveError ? "Couldn't copy link" : 'Copy live link'}
                  </span>
                  <span {...stylex.props(styles.actionHint)}>{COPY_LINK_HINT}</span>
                </span>
                <span
                  {...stylex.props(styles.actionSub, !copied && liveError && styles.actionSubError)}
                  role={!copied && liveError ? 'alert' : undefined}
                  data-testid={!copied && liveError ? 'popover-copy-live-error' : undefined}
                >
                  {!copied && liveError
                    ? 'Check clipboard permission and try again.'
                    : 'Anyone with the link can edit · kept 90 days'}
                </span>
              </span>
            </button>

            <button
              type="button"
              {...stylex.props(styles.action)}
              data-testid="popover-copy-snapshot-link"
              onClick={() => void handleCopySnapshot()}
            >
              <span {...stylex.props(styles.actionIconWrap)}>
                <Icon
                  name={
                    snapFlash === 'copy-failed' ? 'cross' : snapFlash !== 'idle' ? 'check' : 'copy'
                  }
                  xstyle={[
                    styles.icon15,
                    snapFlash === 'copy-failed'
                      ? styles.iconBad
                      : snapFlash !== 'idle'
                        ? styles.iconOk
                        : styles.iconMuted,
                  ]}
                />
              </span>
              <span {...stylex.props(styles.actionBody)}>
                <span {...stylex.props(styles.actionTitle)}>
                  {snapFlash === 'copied'
                    ? 'Snapshot link copied'
                    : snapFlash === 'copy-failed'
                      ? "Couldn't copy snapshot link"
                      : snapFlash === 'fallback-large' ||
                          snapFlash === 'fallback-unsupported' ||
                          snapFlash === 'fallback-failed'
                        ? 'Downloaded .jot instead'
                        : 'Copy snapshot link'}
                </span>
                <span
                  {...stylex.props(
                    styles.actionSub,
                    snapFlash === 'copy-failed' && styles.actionSubError,
                  )}
                  role={snapFlash === 'copy-failed' ? 'alert' : undefined}
                  data-testid={
                    snapFlash === 'copy-failed' ? 'popover-copy-snapshot-error' : undefined
                  }
                >
                  {snapFlash === 'copy-failed'
                    ? 'Check clipboard permission or export .jot.'
                    : snapFlash === 'fallback-large'
                      ? 'Over 16 KB for a link · saved portable backup'
                      : snapFlash === 'fallback-unsupported'
                        ? "Can't compress links here · saved backup"
                        : snapFlash === 'fallback-failed'
                          ? "Couldn't build a snapshot link · saved backup"
                          : 'Permanent, read-only link'}
                </span>
              </span>
            </button>

            <button
              type="button"
              {...stylex.props(styles.action)}
              data-testid="popover-export-jot"
              onClick={handleExport}
            >
              <span {...stylex.props(styles.actionIconWrap)}>
                <Icon
                  name={exported ? 'check' : 'download'}
                  xstyle={[styles.icon15, exported ? styles.iconOk : styles.iconMuted]}
                />
              </span>
              <span {...stylex.props(styles.actionBody)}>
                <span {...stylex.props(styles.actionTitle)}>
                  {exported ? 'Exported .jot' : 'Export .jot'}
                </span>
                <span {...stylex.props(styles.actionSub)}>Download portable backup</span>
              </span>
            </button>
          </div>

          <MenuSeparator />

          <div
            {...stylex.props(
              styles.footer,
              cap === 'warn' && styles.footerWarn,
              cap === 'full' && styles.footerFull,
            )}
            data-testid="popover-size-footer"
          >
            <span>
              {formatBytes(bytes)} of {formatBytes(NOTE_MAX_BYTES)}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

function PersonRow({
  person,
  aiWriting,
  onJump,
}: {
  person: Person;
  aiWriting: boolean;
  onJump: (clientID: number) => void;
}) {
  const isAi = !person.self && person.name === JOT_AI_NAME && person.color === JOT_AI_COLOR;
  const canJump = !person.self && person.hasCaret;

  const content = (
    <>
      <span {...stylex.props(styles.personAvatar)} aria-hidden="true">
        {isAi ? <Icon name="spark" xstyle={styles.icon12} /> : initial(person.name)}
      </span>
      <span {...stylex.props(styles.personNameWrap)}>
        {aiWriting ? (
          <span {...stylex.props(styles.aiWritingText)} data-testid="popover-ai-writing">
            jot AI · writing
          </span>
        ) : (
          <>
            <span {...stylex.props(styles.personName)}>{person.name}</span>
            {person.self && <span {...stylex.props(styles.youBadge)}>You</span>}
          </>
        )}
      </span>
      {!aiWriting && (
        <span {...stylex.props(styles.personMeta)}>
          <span>{person.state}</span>
        </span>
      )}
    </>
  );

  if (canJump) {
    return (
      <li>
        <button
          type="button"
          {...stylex.props(styles.personRow, styles.personJump)}
          style={peerStyle(person.color)}
          aria-label={`Jump to ${person.name}'s caret (${aiWriting ? 'writing' : person.state})`}
          title={`Jump to ${person.name}'s caret`}
          data-testid="popover-person"
          data-jumpable="true"
          data-client-id={person.clientID}
          onClick={() => onJump(person.clientID)}
        >
          {content}
        </button>
      </li>
    );
  }

  return (
    <li>
      <div
        {...stylex.props(styles.personRow)}
        style={peerStyle(person.color)}
        data-testid="popover-person"
        data-client-id={person.clientID}
      >
        {content}
      </div>
    </li>
  );
}
