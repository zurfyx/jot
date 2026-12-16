import * as stylex from '@stylexjs/stylex';

import { colors, motion } from '../theme/tokens.stylex';
import { copyNoteLink, linkCopied } from './actions';
import { buttonSmall, swap } from './chrome.styles';
import { initial, peerStyle, usePeople } from './people';
import type { NoteSession } from './session';
import { useMediaQuery } from './useMediaQuery';
import { useSignal } from './useSignal';

const fadeIn = stylex.keyframes({ from: { opacity: 0 } });

const PHONE_QUERY = '(max-width: 640px)';

const styles = stylex.create({
  share: {
    gap: '8px',
    fontWeight: 500,
    backgroundColor: { default: null, ':hover': colors['--hover'] },
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: colors['--rule'],
  },
  withFaces: {
    paddingLeft: '6px',
  },
  faces: {
    display: 'inline-flex',
    paddingLeft: '5px',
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
    paddingInline: '4px',
    borderRadius: '999px',
  },
});

/**
 * Copies the note's link and confirms in place, carrying the people here inside
 * the button (up to three faces then +N on desktop, two then +N on phones, D44).
 */
export function ShareButton({ session }: { session: NoteSession }) {
  const copied = useSignal(linkCopied);
  const people = usePeople(session);
  const phone = useMediaQuery(PHONE_QUERY);
  const label = copied ? 'Link copied' : 'Share';
  const maxFaces = phone ? 2 : 3;
  const shown = people.slice(0, maxFaces);
  const more = people.length - shown.length;
  const names = people.map((person) => (person.self ? `${person.name} (you)` : person.name));
  const accessibleName = copied
    ? 'Link copied'
    : people.length > 1
      ? `Share (${people.length} people here)`
      : 'Share';

  return (
    <button
      type="button"
      {...stylex.props(buttonSmall.base, styles.share, shown.length > 0 && styles.withFaces)}
      aria-label={accessibleName}
      title={names.length > 0 ? `Copy link · Here now: ${names.join(', ')}` : 'Copy link'}
      data-testid="share-button"
      onClick={() => void copyNoteLink(session)}
    >
      {shown.length > 0 && (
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
      )}
      <span key={label} {...stylex.props(swap.label)} aria-live="polite">
        {label}
      </span>
    </button>
  );
}
