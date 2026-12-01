import * as stylex from '@stylexjs/stylex';
import { useCallback, useEffect, useRef, useState } from 'react';

import { colors } from '../theme/tokens.stylex';
import { MenuItem, popoverProps } from './menu';
import { infoStyles } from './NoteInfo';
import { clearLocalCopies, countLocalCopies, type LocalCopies, offlineStore } from './offline';
import type { NoteSession } from './session';

/**
 * ⋯ → Local copies (D38): what this browser keeps of notes whose edits the
 * server hasn't taken, and a way to clear all of it, for a shared computer.
 * Local copies already expire 90 days after they were written.
 */

/** How many notes hold unsynced edits on this device; null while it is read, or if it can't be. */
function useLocalCopies(): [LocalCopies | null, () => void] {
  const [copies, setCopies] = useState<LocalCopies | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let cancelled = false;
    void offlineStore().then(async ({ store }) => {
      const counted = store === null ? null : await countLocalCopies(store);
      if (!cancelled) {
        setCopies(counted);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [round]);
  const again = useCallback(() => setRound((n) => n + 1), []);
  return [copies, again];
}

function notes(count: number): string {
  return `${count} ${count === 1 ? 'note' : 'notes'}`;
}

/** The ⋯ item, where this browser keeps local copies at all. */
export function LocalCopiesMenuItem({ session, open }: { session: NoteSession; open: () => void }) {
  const [copies] = useLocalCopies();
  if (session.offline.stage === 'off') {
    return null;
  }
  return (
    <MenuItem
      icon="device"
      label="Local copies"
      hint={copies === null ? undefined : copies.notes === 0 ? 'None' : notes(copies.notes)}
      onSelect={open}
      testId="local-copies-item"
    />
  );
}

const styles = stylex.create({
  text: {
    marginTop: 8,
    marginInline: 0,
    marginBottom: 0,
    lineHeight: 1.5,
  },
  warn: {
    color: colors['--bad'],
  },
  clear: {
    marginTop: 12,
    paddingBlock: 6,
    paddingInline: 10,
    borderRadius: 8,
    backgroundColor: {
      default: `color-mix(in srgb, ${colors['--bad']} 10%, ${colors['--bg']})`,
      ':hover': `color-mix(in srgb, ${colors['--bad']} 16%, ${colors['--bg']})`,
    },
    color: colors['--bad'],
    fontSize: 13,
    fontWeight: 600,
    cursor: { default: 'pointer', ':disabled': 'default' },
    opacity: { default: 1, ':disabled': 0.6 },
  },
});

type Clearing = 'idle' | 'clearing' | 'cleared' | 'failed';

/** The panel: how many notes hold unsynced edits here, a warning, and Clear local copies. */
export function LocalCopiesPanel({
  session,
  viaKeyboard,
}: {
  session: NoteSession;
  viaKeyboard: boolean;
}) {
  const [copies, again] = useLocalCopies();
  const [clearing, setClearing] = useState<Clearing>('idle');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (viaKeyboard) {
      ref.current?.focus();
    }
  }, [viaKeyboard]);
  const count = copies?.notes ?? 0;
  const clear = () => {
    setClearing('clearing');
    void offlineStore().then(async ({ store }) => {
      // Every open note, this one included, hears of it and starts over.
      const ok = store !== null && (await clearLocalCopies(store));
      setClearing(ok ? 'cleared' : 'failed');
      again();
    });
  };

  return (
    <div
      ref={ref}
      {...popoverProps(infoStyles.panel)}
      role="dialog"
      aria-label="Local copies"
      tabIndex={-1}
      data-testid="local-copies-panel"
    >
      <h2 {...stylex.props(infoStyles.title)}>Local copies</h2>
      <p {...stylex.props(styles.text)}>
        Edits that haven&rsquo;t reached the server yet are kept in this browser until they do, so a
        reload, a closed tab or a lost connection doesn&rsquo;t lose them. They&rsquo;re removed
        after 90 days.
      </p>
      <p {...stylex.props(styles.text)} data-testid="local-copies-count">
        {copies === null
          ? 'Counting…'
          : count === 0
            ? 'No note has unsynced edits on this device.'
            : `${notes(count)} ${count === 1 ? 'has' : 'have'} unsynced edits on this device.`}
      </p>
      {count > 0 && (
        <p {...stylex.props(styles.text, styles.warn)}>
          Clearing removes them from this device. Unsynced edits are lost, unless a tab still open
          sends them.
        </p>
      )}
      {session.unsaved.peek() && (
        <p {...stylex.props(styles.text, infoStyles.muted)}>
          This note&rsquo;s unsynced edits then stay only in this tab, and leaving asks first, until
          you type again: this device then keeps them until they sync.
        </p>
      )}
      <button
        type="button"
        {...stylex.props(styles.clear)}
        onClick={clear}
        disabled={clearing === 'clearing' || copies === null}
        data-testid="local-copies-clear"
      >
        {clearing === 'clearing' ? 'Clearing…' : 'Clear local copies'}
      </button>
      {clearing === 'cleared' && (
        <p {...stylex.props(styles.text, infoStyles.muted)} role="status">
          Local copies cleared.
        </p>
      )}
      {clearing === 'failed' && (
        <p {...stylex.props(styles.text, styles.warn)} role="status">
          Some local copies couldn&rsquo;t be cleared. Try again, or clear this site&rsquo;s data in
          the browser.
        </p>
      )}
    </div>
  );
}
