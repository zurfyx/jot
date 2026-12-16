import * as stylex from '@stylexjs/stylex';

import { colors, motion } from '../theme/tokens.stylex';
import { buttonSmall } from './chrome.styles';
import type { NoteSession } from './session';
import { type NoteStatus, noteStatus } from './status';
import { useSignal } from './useSignal';

const fadeIn = stylex.keyframes({ from: { opacity: 0 } });

const styles = stylex.create({
  pill: {
    display: 'inline-flex',
    minWidth: 0,
    alignItems: 'center',
    gap: '7px',
    height: '30px',
    paddingBlock: 0,
    paddingInline: '10px',
    borderRadius: '999px',
    color: colors['--muted'],
    fontSize: '13px',
    whiteSpace: 'nowrap',
    transitionProperty: 'background-color, color',
    transitionDuration: '150ms',
    transitionTimingFunction: 'ease-out',
    backgroundColor: { default: null, ':hover': { default: null, ':enabled': colors['--hover'] } },
    cursor: { default: null, ':disabled': 'default' },
  },
  pressed: {
    backgroundColor: colors['--hover'],
  },
  warn: {
    color: colors['--warn'],
  },
  bad: {
    color: colors['--bad'],
  },
  dot: {
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: 'auto',
    width: '7px',
    height: '7px',
    borderRadius: '50%',
    backgroundColor: colors['--muted'],
    transitionProperty: 'background-color',
    transitionDuration: motion['--enter'],
    transitionTimingFunction: motion['--ease'],
  },
  dotOk: {
    backgroundColor: colors['--ok'],
  },
  dotWarn: {
    backgroundColor: colors['--warn'],
  },
  dotBad: {
    backgroundColor: colors['--bad'],
  },
  label: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    animationName: fadeIn,
    animationDuration: motion['--enter'],
    animationTimingFunction: motion['--ease'],
  },
  reconnect: {
    height: '28px',
    paddingInline: '10px',
    fontSize: '12.5px',
    backgroundColor: { default: colors['--btn'], ':hover': colors['--accent'] },
    color: colors['--btn-ink'],
  },
});

/** What the pill says, its tooltip detail and its tone (the dot repeats it): `status.ts`. */
export function useNoteStatus(session: NoteSession): NoteStatus {
  return noteStatus({
    status: useSignal(session.status),
    connection: useSignal(session.connection),
    everSynced: useSignal(session.everSynced),
    confirmed: useSignal(session.confirmed),
    cap: useSignal(session.cap),
    bytes: useSignal(session.bytes),
    workOffline: useSignal(session.workOffline),
    pending: useSignal(session.pendingEdits),
    merged: useSignal(session.merged),
    fence: useSignal(session.fence),
    unsaved: useSignal(session.unsaved),
    saving: useSignal(session.saving),
    edited: useSignal(session.edited),
    onDevice: useSignal(session.offline.onDevice),
  });
}

/**
 * The note's concise state (D44); its Yjs size lives in the tooltip and Note
 * info. A click toggles Work offline; a Reconnect button sits beside it while
 * offline is on.
 */
export function StatusPill({ session }: { session: NoteSession }) {
  const { label, detail, tone } = useNoteStatus(session);
  const status = useSignal(session.status);
  const workOffline = useSignal(session.workOffline);
  const canToggle = status !== 'readonly';
  const title = canToggle
    ? `${detail} · Click to ${workOffline ? 'reconnect' : 'work offline'}`
    : detail;

  return (
    <>
      <button
        type="button"
        {...stylex.props(
          styles.pill,
          canToggle && workOffline && styles.pressed,
          tone === 'warn' && styles.warn,
          tone === 'bad' && styles.bad,
        )}
        data-testid="status-pill"
        data-tone={tone}
        aria-pressed={canToggle ? workOffline : undefined}
        title={title}
        disabled={!canToggle}
        onClick={() => session.setWorkOffline(!workOffline)}
      >
        <span
          {...stylex.props(
            styles.dot,
            tone === 'ok' && styles.dotOk,
            tone === 'warn' && styles.dotWarn,
            tone === 'bad' && styles.dotBad,
          )}
          aria-hidden="true"
        />
        <span key={label} {...stylex.props(styles.label)} aria-live="polite">
          {label}
        </span>
      </button>
      {workOffline && (
        <button
          type="button"
          {...stylex.props(buttonSmall.base, styles.reconnect)}
          onClick={() => session.setWorkOffline(false)}
        >
          Reconnect
        </button>
      )}
    </>
  );
}
