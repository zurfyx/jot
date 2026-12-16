import * as stylex from '@stylexjs/stylex';
import { type DragEvent, type RefObject, useEffect, useRef, useState } from 'react';

import { loadImportFromFile, prefetchNotePage } from '../loadNote';
import { colors, fonts, landing } from '../theme/tokens.stylex';
import { Avatars, By, Caret, Check, FileIcon, OpenIcon, who } from './bits';
import { cardMarker, exampleMarker, fanMarker, importMarker } from './markers.stylex';
import { MotionFrames } from './MotionFrames';
import { useOnScreen, useReducedMotion } from './motion';
import { NEW_NOTE_PATH } from '../notes';
import { EXAMPLE_PATH, plainClick } from './open';

const TYPED = ' with demos';
/** Ticks per loop: type the words, Ana adds her line, then a pause. */
const LOOP = TYPED.length + 14;
const ANA_AT = TYPED.length + 3;
const TICK_MS = 170;

const NARROW = '@media (max-width: 760px)';

const blink = stylex.keyframes({ '50%': { opacity: 0 } });
const drift = stylex.keyframes({
  '0%': { transform: 'translate(0, 0) scale(1)' },
  '50%': { transform: 'translate(-8%, 6%) scale(1.15)' },
  '100%': { transform: 'translate(6%, -5%) scale(0.95)' },
});
const swayLeft = stylex.keyframes({ to: { rotate: '-1.5deg' } });
const swayRight = stylex.keyframes({ to: { rotate: '1.5deg' } });

/*
 * Relational conditions (stylex.when.*) are written in place: the compiler
 * resolves them there, and a constant would be left to run in the browser.
 * The fan's cards (fanMarker) spread when hovered or focused inside; the
 * example card (exampleMarker) tilts the New note card in front; a card you
 * can open (cardMarker) shows its Open button.
 */

const SHADOW_REST = `0 1px 0 ${landing['--card-highlight']} inset, 0 1px 2px ${landing['--card-shadow-near']}, 0 12px 28px -10px ${landing['--card-shadow-mid']}, 0 40px 80px -30px ${landing['--card-shadow-far']}`;
const SHADOW_LIFT = `0 1px 0 ${landing['--card-highlight']} inset, 0 50px 90px -30px ${landing['--card-shadow-lift']}`;
const NEW_TILTED_LEFT = 'rotate(-3deg) translateX(2%)';
const NEW_TILTED_RIGHT = 'rotate(3deg) translateX(-2%)';
const LIFTED = 'translateY(-22px)';

const styles = stylex.create({
  fan: {
    position: 'relative',
  },
  glow: {
    position: 'absolute',
    top: '6%',
    right: '-6%',
    zIndex: 0,
    width: '62%',
    height: '90%',
    opacity: landing['--glow-opacity'],
    filter: 'blur(60px)',
    pointerEvents: 'none',
  },
  blob: {
    position: 'absolute',
    width: '55%',
    height: '55%',
    borderRadius: '50%',
    animationName: drift,
    animationDuration: '20s',
    animationTimingFunction: 'ease-in-out',
    animationIterationCount: 'infinite',
    animationDirection: 'alternate',
  },
  blobYou: {
    top: '30%',
    left: '4%',
    backgroundColor: landing['--you'],
  },
  blobAi: {
    top: '4%',
    left: '34%',
    backgroundColor: colors['--ai'],
    animationDelay: '-7s',
  },
  blobAna: {
    top: '44%',
    left: '44%',
    backgroundColor: landing['--ana'],
    animationDelay: '-13s',
  },
  /* Off screen or in a hidden tab, the hero's loops hold still. */
  paused: {
    animationPlayState: 'paused',
  },
  cards: {
    '--card-w': {
      default: 'min(320px, 74%)',
      [NARROW]: 'min(270px, 68%)',
    },
    position: 'relative',
    zIndex: 1,
    height: {
      default: 440,
      [NARROW]: 390,
    },
  },
  card: {
    position: 'absolute',
    top: 34,
    left: '54%',
    display: 'block',
    width: 'var(--card-w)',
    height: 340,
    marginLeft: 'calc(var(--card-w) / -2)',
    paddingBlock: 18,
    paddingInline: 20,
    overflow: 'hidden',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: landing['--card-rule'],
    borderRadius: 20,
    backgroundColor: landing['--card'],
    color: colors['--ink'],
    boxShadow: SHADOW_REST,
    transformOrigin: '50% 135%',
    transitionProperty: 'transform',
    transitionDuration: '0.8s',
    transitionTimingFunction: 'cubic-bezier(0.22, 0.8, 0.2, 1)',
  },
  /* The three cards are interactive (import button + two links). */
  link: {
    color: 'inherit',
    textDecorationLine: 'none',
    textAlign: 'left',
    cursor: 'pointer',
    outlineOffset: {
      default: null,
      ':focus-visible': 4,
    },
  },
  importCard: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'stretch',
    justifyContent: 'flex-start',
    zIndex: {
      default: null,
      ':hover': 4,
      ':focus-visible': 4,
    },
    transform: {
      default: 'rotate(-10deg) translateX(4%)',
      [stylex.when.ancestor(':hover', fanMarker)]: 'rotate(-14deg) translateX(2%)',
      [stylex.when.ancestor(':focus-within', fanMarker)]: 'rotate(-14deg) translateX(2%)',
      ':hover': 'rotate(-12deg) translateX(2%) translateY(-22px)',
      ':focus-visible': 'rotate(-12deg) translateX(2%) translateY(-22px)',
    },
    boxShadow: {
      default: SHADOW_REST,
      ':hover': SHADOW_LIFT,
      ':focus-visible': SHADOW_LIFT,
    },
    animationName: swayLeft,
    animationDuration: '7s',
    animationTimingFunction: 'ease-in-out',
    animationIterationCount: 'infinite',
    animationDirection: 'alternate',
  },
  importDragging: {
    zIndex: 4,
    borderColor: colors['--accent'],
    backgroundColor: `color-mix(in srgb, ${colors['--accent']} 6%, ${landing['--card']})`,
    transform: 'rotate(-12deg) translateX(2%) translateY(-22px)',
    boxShadow: `0 0 0 2px ${colors['--accent']}, ${SHADOW_LIFT}`,
  },
  fileIcon: {
    width: 15,
    height: 15,
    marginLeft: 'auto',
    color: colors['--muted'],
    flexShrink: 0,
  },
  importSub: {
    marginTop: 10,
    fontSize: 13,
    lineHeight: 1.5,
  },
  importError: {
    marginTop: 12,
    marginInline: 0,
    marginBottom: 0,
    color: colors['--bad'],
    fontSize: '12.5px',
    fontWeight: 550,
    lineHeight: 1.45,
  },
  hiddenInput: {
    display: 'none',
  },
  example: {
    zIndex: {
      default: null,
      ':hover': 4,
      ':focus-visible': 4,
    },
    transform: {
      default: 'rotate(10deg) translateX(4%)',
      [stylex.when.ancestor(':hover', fanMarker)]: 'rotate(15deg) translateX(10%)',
      [stylex.when.ancestor(':focus-within', fanMarker)]: 'rotate(15deg) translateX(10%)',
      ':hover': 'rotate(12deg) translateX(10%) translateY(-22px)',
      ':focus-visible': 'rotate(12deg) translateX(10%) translateY(-22px)',
    },
    boxShadow: {
      default: SHADOW_REST,
      ':hover': SHADOW_LIFT,
      ':focus-visible': SHADOW_LIFT,
    },
    animationName: swayRight,
    animationDuration: '7s',
    animationTimingFunction: 'ease-in-out',
    animationIterationCount: 'infinite',
    animationDirection: 'alternate',
  },
  /*
   * The New note card lifts when hovered, and tilts aside whenever either
   * flanking card (Import .jot on the left, Example on the right) is hovered
   * or focused, even while it is hovered itself.
   */
  new: {
    zIndex: 3,
    transform: {
      default: null,
      [stylex.when.ancestor(':hover', fanMarker)]: 'translateY(-6px)',
      [stylex.when.ancestor(':focus-within', fanMarker)]: 'translateY(-6px)',
      [stylex.when.siblingBefore(':hover', importMarker)]: NEW_TILTED_RIGHT,
      [stylex.when.siblingBefore(':focus-visible', importMarker)]: NEW_TILTED_RIGHT,
      [stylex.when.siblingBefore(':hover', exampleMarker)]: NEW_TILTED_LEFT,
      [stylex.when.siblingBefore(':focus-visible', exampleMarker)]: NEW_TILTED_LEFT,
      ':hover': {
        default: LIFTED,
        [stylex.when.siblingBefore(':hover', importMarker)]: NEW_TILTED_RIGHT,
        [stylex.when.siblingBefore(':focus-visible', importMarker)]: NEW_TILTED_RIGHT,
        [stylex.when.siblingBefore(':hover', exampleMarker)]: NEW_TILTED_LEFT,
        [stylex.when.siblingBefore(':focus-visible', exampleMarker)]: NEW_TILTED_LEFT,
      },
      ':focus-visible': {
        default: LIFTED,
        [stylex.when.siblingBefore(':hover', importMarker)]: NEW_TILTED_RIGHT,
        [stylex.when.siblingBefore(':focus-visible', importMarker)]: NEW_TILTED_RIGHT,
        [stylex.when.siblingBefore(':hover', exampleMarker)]: NEW_TILTED_LEFT,
        [stylex.when.siblingBefore(':focus-visible', exampleMarker)]: NEW_TILTED_LEFT,
      },
    },
    boxShadow: {
      default: SHADOW_REST,
      ':hover': SHADOW_LIFT,
      ':focus-visible': SHADOW_LIFT,
    },
  },
  newTiltedRight: {
    transform: NEW_TILTED_RIGHT,
  },
  head: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    marginBottom: 14,
    color: colors['--muted'],
    fontSize: 12,
    fontWeight: 600,
  },
  tag: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    height: 24,
    paddingBlock: 0,
    paddingInline: 9,
    borderRadius: 999,
    backgroundColor: colors['--hover'],
    color: colors['--ink'],
    whiteSpace: 'nowrap',
    '::before': {
      content: "''",
      width: 7,
      height: 7,
      borderRadius: '50%',
      backgroundColor: 'var(--who, var(--ink))',
    },
  },
  tagLink: {
    marginLeft: 'auto',
    fontWeight: 500,
    whiteSpace: 'nowrap',
  },
  title: {
    marginTop: 0,
    marginInline: 0,
    marginBottom: 8,
    fontSize: 21,
    fontWeight: 750,
    letterSpacing: '-0.015em',
    lineHeight: 1.3,
  },
  muted: {
    color: colors['--muted'],
  },
  text: {
    margin: 0,
    fontSize: 14,
    lineHeight: 1.6,
  },
  list: {
    marginTop: 4,
    marginInline: 0,
    marginBottom: 8,
    paddingLeft: 20,
  },
  sub: {
    marginTop: 12,
    marginInline: 0,
    marginBottom: 4,
    color: colors['--muted'],
    fontSize: '11.5px',
    fontWeight: 650,
    letterSpacing: '0.05em',
    textTransform: 'uppercase',
  },
  blink: {
    animationName: blink,
    animationDuration: '1.1s',
    animationTimingFunction: 'steps(1)',
    animationIterationCount: 'infinite',
  },
  keys: {
    position: 'absolute',
    right: 20,
    bottom: 18,
    left: 20,
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    color: colors['--muted'],
    fontSize: '12.5px',
  },
  key: {
    paddingBlock: 2,
    paddingInline: 6,
    borderWidth: 1,
    borderBottomWidth: 2,
    borderStyle: 'solid',
    borderColor: colors['--rule'],
    borderRadius: 6,
    backgroundColor: landing['--card'],
    color: colors['--ink'],
    fontFamily: fonts['--sans'],
    fontSize: 11,
    fontWeight: 600,
  },
  open: {
    position: 'absolute',
    right: 14,
    bottom: 14,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    height: 32,
    paddingBlock: 0,
    paddingInline: 12,
    borderRadius: 10,
    backgroundColor: colors['--btn'],
    color: colors['--btn-ink'],
    fontSize: 13,
    fontWeight: 650,
    opacity: {
      default: 0,
      [stylex.when.ancestor(':hover', cardMarker)]: 1,
      [stylex.when.ancestor(':focus-visible', cardMarker)]: 1,
    },
    transform: {
      default: 'translateY(6px)',
      [stylex.when.ancestor(':hover', cardMarker)]: 'none',
      [stylex.when.ancestor(':focus-visible', cardMarker)]: 'none',
    },
    transitionProperty: 'opacity, transform',
    transitionDuration: '0.25s',
    transitionTimingFunction: 'ease-out',
  },
  openShown: {
    opacity: 1,
    transform: 'none',
  },
  openIcon: {
    width: 12,
    height: 12,
  },
});

/**
 * The example card's loop position: it holds while `running` is false, and
 * shows the final state under reduced motion.
 */
function useTypingTick(reduced: boolean, running: boolean): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (reduced || !running) {
      return;
    }
    const timer = window.setInterval(() => setTick((t) => (t + 1) % (LOOP + 1)), TICK_MS);
    return () => window.clearInterval(timer);
  }, [reduced, running]);
  return reduced ? ANA_AT : tick;
}

/** Ana's to-do on the example card, the loop's last step. */
function AnaLine() {
  return (
    <p {...stylex.props(styles.text)}>
      <By who="ana">
        <Check />
        Send the agenda
      </By>
      <Caret who="ana" name="Ana" />
    </p>
  );
}

type FanProps = {
  newCard: RefObject<HTMLAnchorElement | null>;
  exampleCard: RefObject<HTMLAnchorElement | null>;
  onNew: () => void;
  onExample: () => void;
  onImport: (path: string, card: HTMLElement | null) => void;
};

/** The hero's three fanned notes: .jot import, the live example and a new note in front. */
export function Fan({ newCard, exampleCard, onNew, onExample, onImport }: FanProps) {
  const fan = useRef<HTMLDivElement>(null);
  const importCard = useRef<HTMLButtonElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const active = useOnScreen(fan);
  const tick = useTypingTick(useReducedMotion(), active);
  const typed = TYPED.slice(0, Math.min(tick, TYPED.length));
  const anaHere = tick >= ANA_AT;
  // Off screen or in a hidden tab, the hero's loops hold still.
  const paused = !active && styles.paused;

  const handleFile = async (file: File) => {
    setImportError(null);
    try {
      const { importJotFile } = await loadImportFromFile();
      const result = await importJotFile(file);
      if (!result.ok) {
        setImportError(result.message);
        return;
      }
      onImport(result.path, importCard.current);
    } catch {
      setImportError("This file couldn't be opened.");
    }
  };

  const onDragOver = (event: DragEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    if (!dragging) {
      setDragging(true);
    }
  };

  const onDragLeave = (event: DragEvent<HTMLButtonElement>) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) {
      return;
    }
    setDragging(false);
  };

  const onDrop = (event: DragEvent<HTMLButtonElement>) => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files[0];
    if (file !== undefined) {
      void handleFile(file);
    }
  };

  return (
    <div
      ref={fan}
      {...stylex.props(styles.fan)}
      data-active={active ? 'true' : 'false'}
      onPointerEnter={prefetchNotePage}
    >
      <input
        ref={fileInput}
        type="file"
        accept=".jot,application/octet-stream"
        {...stylex.props(styles.hiddenInput)}
        tabIndex={-1}
        aria-hidden="true"
        data-testid="landing-import-input"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file !== undefined) {
            void handleFile(file);
          }
        }}
      />
      <div {...stylex.props(styles.glow)} aria-hidden="true">
        <b {...stylex.props(styles.blob, styles.blobYou, paused)} />
        <b {...stylex.props(styles.blob, styles.blobAi, paused)} />
        <b {...stylex.props(styles.blob, styles.blobAna, paused)} />
      </div>
      <div {...stylex.props(styles.cards, fanMarker)} data-fan-cards="">
        <button
          ref={importCard}
          type="button"
          {...stylex.props(
            styles.card,
            styles.link,
            styles.importCard,
            dragging && styles.importDragging,
            paused,
            cardMarker,
            importMarker,
          )}
          aria-label="Open a .jot file"
          data-testid="import-card"
          data-dragging={dragging ? 'true' : undefined}
          onClick={() => {
            setImportError(null);
            fileInput.current?.click();
          }}
          onDragEnter={onDragOver}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
        >
          <div {...stylex.props(styles.head)}>
            <span {...stylex.props(styles.tag, who.ana)}>Import · .jot</span>
            <FileIcon xstyle={styles.fileIcon} />
          </div>
          <h4 {...stylex.props(styles.title)}>Open a .jot file</h4>
          <p {...stylex.props(styles.text)}>Drop a backup here, or click to choose.</p>
          <p {...stylex.props(styles.text, styles.muted, styles.importSub)}>
            Keeps text, blame, comments and suggestions.
          </p>
          {importError !== null && (
            <p {...stylex.props(styles.importError)} role="alert" data-testid="import-error">
              {importError}
            </p>
          )}
          <span {...stylex.props(styles.open, dragging && styles.openShown)} aria-hidden="true">
            {dragging ? 'Drop to open' : 'Open'} <OpenIcon xstyle={styles.openIcon} />
          </span>
        </button>

        <a
          ref={exampleCard}
          {...stylex.props(
            styles.card,
            styles.link,
            styles.example,
            paused,
            cardMarker,
            exampleMarker,
          )}
          href={EXAMPLE_PATH}
          rel="nofollow"
          aria-label="Open the example"
          onClick={plainClick(onExample)}
          data-testid="example-card"
        >
          <div {...stylex.props(styles.head)}>
            <span {...stylex.props(styles.tag, who.ai)}>Example · live</span>
            <Avatars
              people={[
                ['you', 'G'],
                ['ana', 'A'],
                ['ai', '✦'],
              ]}
            />
          </div>
          <h4 {...stylex.props(styles.title)}>Team offsite</h4>
          <div {...stylex.props(styles.sub)}>Agenda</div>
          <ul {...stylex.props(styles.list)}>
            <li {...stylex.props(styles.text)}>
              <By who="ai">Morning: roadmap review</By>
              {/* Under reduced motion the words are typed, from the first paint (D31). */}
              <By who="you">
                <MotionFrames moving={typed} still={TYPED} />
              </By>
              <Caret />
            </li>
            <li {...stylex.props(styles.text)}>
              <By who="ai">Afternoon: hack session</By>
              <Caret who="ai" name="jot AI" />
            </li>
          </ul>
          <div {...stylex.props(styles.sub)}>To do</div>
          <p {...stylex.props(styles.text)}>
            <Check done />
            Book the room
          </p>
          <MotionFrames block moving={anaHere && <AnaLine />} still={<AnaLine />} />
          <span {...stylex.props(styles.open)} aria-hidden="true">
            Open <OpenIcon xstyle={styles.openIcon} />
          </span>
        </a>

        <a
          ref={newCard}
          {...stylex.props(
            styles.card,
            styles.link,
            styles.new,
            dragging && styles.newTiltedRight,
            cardMarker,
          )}
          href={NEW_NOTE_PATH}
          rel="nofollow"
          aria-label="Open a new note"
          onClick={plainClick(onNew)}
          data-testid="new-note-card"
        >
          <div {...stylex.props(styles.head)}>
            <span {...stylex.props(styles.tag)}>New note</span>
            <span {...stylex.props(styles.tagLink)}>its own link</span>
          </div>
          <h4 {...stylex.props(styles.title, styles.muted)}>
            Untitled
            <Caret xstyle={[styles.blink, paused]} />
          </h4>
          <p {...stylex.props(styles.text, styles.muted)}>
            Write anything. # for a heading, - for a list.
          </p>
          <div {...stylex.props(styles.keys)}>
            Press <kbd {...stylex.props(styles.key)}>any key</kbd> to start
          </div>
          <span {...stylex.props(styles.open)} aria-hidden="true">
            Open <OpenIcon xstyle={styles.openIcon} />
          </span>
        </a>
      </div>
    </div>
  );
}
