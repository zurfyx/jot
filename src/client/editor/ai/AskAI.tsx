import { signal, type Signal } from '@lexical/extension';
import * as stylex from '@stylexjs/stylex';
import {
  type FormEvent,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { colors, motion } from '../../theme/tokens.stylex';
import { highlightsSupported } from '../blame/highlights';
import { dockButton, dockTooltip, panelButton } from '../dock.styles';
import { Icon } from '../icons';
import { meterStyles } from '../NoteInfo';
import type { NoteSession } from '../session';
import { useEditable, useSignal } from '../useSignal';
import { aiModels } from './choice';
import { type AiPhase, type AiState, aiState, MESSAGES, type TargetInfo } from './controller';
import { consentLine, metaLine, MOBILE_DATA_WARNING } from './copy';
import { $targetBetween } from './markdown';

/** The highlight that marks the blocks a request applies to. */
export const TARGET_HIGHLIGHT = 'jot-ai-target';

const MAX_INSTRUCTION = 500;

const IS_APPLE = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
export const ASK_KEYS = IS_APPLE ? '⌘J' : 'Ctrl+J';
export const ASK_ARIA_KEYS = IS_APPLE ? 'Meta+J' : 'Control+J';

export function isBusy(phase: AiPhase): boolean {
  return phase.kind === 'downloading' || phase.kind === 'thinking';
}

/** Per-session Ask AI dock chrome state (D44): inline morph open/closed and last instruction. */
interface AskUiState {
  open: Signal<boolean>;
  instruction: Signal<string>;
  setInstruction(text: string): void;
}

const askUiMap = new WeakMap<NoteSession, AskUiState>();

export function askUi(session: NoteSession): AskUiState {
  let state = askUiMap.get(session);
  if (state === undefined) {
    const open = signal(false);
    const instruction = signal('');
    state = {
      open,
      instruction,
      setInstruction(text: string) {
        instruction.value = text;
      },
    };
    askUiMap.set(session, state);
  }
  return state;
}

/** Opens the inline morph Ask AI dock, capturing the current selection as target. */
export function openAsk(session: NoteSession): void {
  const ui = askUi(session);
  const ai = aiState(session);
  if (!ui.open.peek()) {
    ai.capture();
    void ai.refresh();
  }
  ui.open.value = true;
}

/** Collapses the inline morph Ask AI dock and releases the target if idle. */
export function closeAsk(session: NoteSession, focusEditor = false): void {
  const ui = askUi(session);
  if (!ui.open.peek()) {
    return;
  }
  aiState(session).release();
  ui.open.value = false;
  if (focusEditor) {
    session.editor.focus();
  }
}

const fadeIn = stylex.keyframes({ from: { opacity: 0 } });
const rise = stylex.keyframes({ from: { opacity: 0, transform: 'translateY(6px)' } });

const styles = stylex.create({
  spark: {
    color: colors['--ai'],
  },
  aiBusy: {
    backgroundColor: {
      default: colors['--ai-tint'],
      ':not(:disabled):hover': colors['--ai-tint'],
    },
    color: colors['--ai'],
  },
  /* Inline morph prompt bar inside the dock (D44). */
  inline: {
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    width: '100%',
    minWidth: 0,
    animationName: fadeIn,
    animationDuration: motion['--pop'],
    animationTimingFunction: motion['--ease'],
  },
  box: {
    display: 'flex',
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: '0%',
    minWidth: 0,
    alignItems: 'center',
    gap: 10,
    height: 36,
    paddingBlock: 0,
    paddingLeft: 10,
    paddingRight: 3,
    borderRadius: 10,
    backgroundColor: colors['--bg'],
  },
  input: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: '0%',
    minWidth: 0,
    height: '100%',
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: colors['--ink'],
    fontFamily: 'inherit',
    fontSize: 15,
    fontWeight: 'inherit',
    fontStyle: 'inherit',
    fontStretch: 'inherit',
    fontVariantNumeric: 'inherit',
    lineHeight: 'inherit',
    outlineStyle: 'none',
    '::placeholder': {
      color: colors['--muted'],
    },
  },
  unavailableBar: {
    flexGrow: 1,
    minWidth: 0,
    color: colors['--muted'],
    fontSize: 14,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  close: {
    flexShrink: 0,
    color: colors['--muted'],
  },
  /* Card rising above the morphed dock ONLY when consent, progress, error or unavailable applies. */
  card: {
    position: 'absolute',
    right: 0,
    bottom: 'calc(100% + 10px)',
    left: 0,
    zIndex: 30,
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    paddingBlock: 8,
    paddingInline: 10,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: colors['--rule'],
    borderRadius: 12,
    backgroundColor: colors['--bg'],
    boxShadow: `0 10px 30px ${colors['--shadow-soft']}`,
    fontSize: 14,
    animationName: rise,
    animationDuration: motion['--pop'],
    animationTimingFunction: motion['--ease'],
  },
  meta: {
    marginBlock: 2,
    marginInline: 4,
    color: colors['--muted'],
    fontSize: 12,
    lineHeight: 1.4,
  },
  error: {
    color: colors['--bad'],
  },
  meter: {
    marginTop: 6,
    marginInline: 4,
    marginBottom: 2,
  },
  unavailable: {
    marginBlock: 4,
    marginInline: 4,
    color: colors['--body'],
    fontSize: 13.5,
    lineHeight: 1.45,
  },
  consent: {
    marginBlock: 2,
    marginInline: 4,
    color: colors['--body'],
    fontSize: 13,
    lineHeight: 1.45,
  },
  consentText: {
    margin: 0,
  },
  consentNote: {
    marginTop: 4,
    marginInline: 0,
    marginBottom: 0,
    color: colors['--muted'],
    fontSize: 12,
  },
  consentActions: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
    marginTop: 8,
  },
  consentHint: {
    color: colors['--muted'],
    fontSize: 12,
  },
  /* Floating live card above the collapsed dock while jot AI runs or reports an error. */
  live: {
    position: 'absolute',
    bottom: 'calc(100% + 10px)',
    left: '50%',
    zIndex: 24,
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    width: 'max-content',
    maxWidth: 'min(440px, calc(100vw - 24px))',
    height: 40,
    paddingLeft: 12,
    paddingRight: 5,
    overflow: 'hidden',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: colors['--rule'],
    borderRadius: 12,
    backgroundColor: colors['--bg'],
    boxShadow: `0 8px 24px ${colors['--shadow-soft']}`,
    color: colors['--body'],
    fontSize: 13,
    transform: 'translateX(-50%)',
    animationName: rise,
    animationDuration: motion['--pop'],
    animationTimingFunction: motion['--ease'],
  },
  liveText: {
    overflow: 'hidden',
    whiteSpace: 'nowrap',
    textOverflow: 'ellipsis',
    backgroundColor: 'transparent',
    borderWidth: 0,
    padding: 0,
    color: 'inherit',
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
  },
  liveName: {
    color: colors['--ai'],
    fontWeight: 650,
  },
  liveError: {
    color: colors['--bad'],
    cursor: 'default',
  },
  liveLine: {
    position: 'absolute',
    left: 0,
    bottom: 0,
    height: 2,
    width: '100%',
    backgroundColor: colors['--ai'],
    transformOrigin: 'left',
    transitionProperty: 'transform',
    transitionDuration: motion['--enter'],
  },
  liveStop: {
    flexShrink: 0,
    paddingBlock: 6,
    paddingInline: 10,
    fontSize: 12,
  },
});

function placeholderFor(info: TargetInfo | null, modelName: string | null): string {
  const base =
    info === null || info.problem !== 'none'
      ? 'Ask jot AI to change this block'
      : info.empty
        ? 'Ask jot AI to write here'
        : info.list
          ? 'Ask jot AI to rewrite this list'
          : info.blocks > 1
            ? `Ask jot AI to rewrite ${info.blocks} blocks`
            : 'Ask jot AI to change this block';
  return modelName ? `${base} · ${modelName}` : base;
}

/** Shared Ask AI form state, used by the inline morphed dock and the side panel's AI tab. */
export function useAskForm(session: NoteSession) {
  const ai = aiState(session);
  const ui = askUi(session);
  const availability = useSignal(ai.availability);
  const model = useSignal(ai.model);
  const reason = useSignal(ai.reason);
  const phase = useSignal(ai.phase);
  const info = useSignal(ai.targetInfo);
  const device = useSignal(aiModels().device);
  const [text, setText] = useState(() => ui.instruction.peek());
  const inputRef = useRef<HTMLInputElement>(null);
  const busy = isBusy(phase);
  const unavailable = availability === 'missing' || availability === 'unavailable';

  const consent = phase.kind === 'consent' ? phase : null;
  const chosen = useSignal(aiModels().chosen);
  const downloadRef = useRef<HTMLButtonElement>(null);
  // The question is for one model: a change in the setting withdraws it.
  const asked = useRef(chosen);
  useEffect(() => {
    if (asked.current !== chosen) {
      asked.current = chosen;
      ai.dismiss();
    }
  }, [chosen, ai]);

  const canAsk =
    availability !== 'checking' &&
    consent === null &&
    text.trim() !== '' &&
    info !== null &&
    info.problem === 'none' &&
    !busy;
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (canAsk) {
      ui.setInstruction(text.trim());
      void ai.ask(text);
    }
  };
  return {
    ai,
    ui,
    availability,
    model,
    reason,
    phase,
    info,
    device,
    text,
    setText,
    inputRef,
    busy,
    unavailable,
    consent,
    downloadRef,
    canAsk,
    submit,
  };
}

export type AskForm = ReturnType<typeof useAskForm>;

/** Where no model can run: only why. */
export function AskUnavailable({ form }: { form: AskForm }) {
  return (
    <p {...stylex.props(styles.unavailable)} data-testid="ask-unavailable">
      {form.reason ?? MESSAGES.unavailable}
    </p>
  );
}

/** Before a WebLLM download: the question, Download and Not now. */
export function AskConsent({
  form,
  autoFocus = false,
  instruction,
  showHint = true,
  announce = true,
}: {
  form: AskForm;
  autoFocus?: boolean;
  instruction?: string;
  showHint?: boolean;
  announce?: boolean;
}) {
  const { ai, consent, device, downloadRef, text, inputRef } = form;
  const textId = useId();
  const questionShown = consent !== null;
  useEffect(() => {
    if (autoFocus && questionShown) {
      downloadRef.current?.focus();
    }
  }, [autoFocus, questionShown, downloadRef]);

  if (consent === null) {
    return null;
  }
  const promptText = instruction ?? (text || form.ui.instruction.peek());
  return (
    <div
      {...stylex.props(styles.consent)}
      role="group"
      aria-labelledby={textId}
      data-testid="ask-consent"
    >
      <p
        id={textId}
        {...stylex.props(styles.consentText)}
        aria-live={announce ? 'assertive' : undefined}
      >
        {consentLine(consent.model, consent.size)}
      </p>
      {device?.small === true && (
        <p {...stylex.props(styles.consentNote)} data-testid="ask-mobile-data">
          {MOBILE_DATA_WARNING}
        </p>
      )}
      <div {...stylex.props(styles.consentActions)}>
        <button
          ref={downloadRef}
          type="button"
          {...stylex.props(panelButton.go)}
          aria-describedby={textId}
          data-testid="ask-download"
          onClick={() => void ai.ask(promptText, { consent: consent.ask })}
        >
          Download
        </button>
        <button
          type="button"
          {...stylex.props(panelButton.quiet)}
          data-testid="ask-decline"
          onClick={() => {
            ai.cancel();
            inputRef.current?.focus();
          }}
        >
          Not now
        </button>
        {showHint && (
          <span {...stylex.props(styles.consentHint)}>Or pick another in ⋯ → AI model</span>
        )}
      </div>
    </div>
  );
}

/** What happens: target problem, download/thinking progress, or error; plus download meter. */
export function AskMeta({ form, announce = true }: { form: AskForm; announce?: boolean }) {
  const { phase, availability, info, model, consent } = form;
  return (
    <>
      {consent === null && (
        <p
          {...stylex.props(styles.meta, phase.kind === 'error' && styles.error)}
          aria-live={announce ? 'polite' : undefined}
          data-testid="ask-meta"
        >
          {metaLine(phase, availability, info, model)}
        </p>
      )}
      {phase.kind === 'downloading' && (
        <div
          {...stylex.props(meterStyles.track, styles.meter)}
          aria-hidden="true"
          data-testid="ask-meter"
        >
          <span
            {...stylex.props(meterStyles.fill, meterStyles.ai)}
            style={{ transform: `scaleX(${phase.progress ?? 0})` }}
          />
        </div>
      )}
    </>
  );
}

/** Icon-only sparkle (`✦`) Ask AI button in the dock (D44). No "AI" text label. */
export function AskAIDockItem({ session }: { session: NoteSession }) {
  const ai = aiState(session);
  const ui = askUi(session);
  const open = useSignal(ui.open);
  const phase = useSignal(ai.phase);
  // jot AI writes directly, as a collaborator: not while this page suggests (D39).
  const suggesting = useSignal(session.suggestions.suggesting);
  const editable = useEditable(session.editor) && !suggesting;
  const busy = isBusy(phase);
  const [tip, setTip] = useState(false);

  const tipLabel = busy
    ? 'jot AI is writing'
    : suggesting
      ? 'Ask AI waits for Editing'
      : !editable
        ? 'Ask AI (read only)'
        : 'Ask AI';

  return (
    <span
      {...stylex.props(dockTooltip.wrap)}
      onPointerEnter={() => setTip(true)}
      onPointerLeave={() => setTip(false)}
    >
      <button
        type="button"
        {...stylex.props(dockButton.base, dockButton.icon, busy && styles.aiBusy)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={busy ? 'Ask AI: jot AI is writing' : 'Ask AI'}
        aria-keyshortcuts={ASK_ARIA_KEYS}
        disabled={!editable && !busy}
        data-testid="ask-ai"
        data-busy={busy ? 'true' : undefined}
        onFocus={(event) => setTip(event.target.matches(':focus-visible'))}
        onBlur={() => setTip(false)}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          setTip(false);
          if (open) {
            closeAsk(session, true);
          } else {
            openAsk(session);
          }
        }}
      >
        <Icon name="spark" xstyle={!busy && editable && styles.spark} />
      </button>
      {tip && !open && (
        <span {...stylex.props(dockTooltip.pill)} role="tooltip">
          {tipLabel}
          {editable && <span {...stylex.props(dockTooltip.keys)}>{ASK_KEYS}</span>}
        </span>
      )}
    </span>
  );
}

/**
 * The dock's content while morphed into the single-line Ask AI prompt (D44).
 * The card rises above the morphed dock ONLY when Ask AI needs consent,
 * shows progress, reports an error/target problem, or is unavailable.
 */
export function AskInline({ session }: { session: NoteSession }) {
  const form = useAskForm(session);
  const { ai, phase, unavailable, busy, canAsk, submit, text, setText, inputRef, info, model } =
    form;
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (unavailable) {
      closeRef.current?.focus();
    } else {
      inputRef.current?.focus();
    }
  }, [unavailable, inputRef]);

  const showCard =
    unavailable ||
    phase.kind === 'consent' ||
    phase.kind === 'downloading' ||
    phase.kind === 'thinking' ||
    phase.kind === 'error' ||
    (info !== null && info.problem !== 'none');

  return (
    <div
      {...stylex.props(styles.inline)}
      data-testid="ask-panel"
      data-popover=""
      role="dialog"
      aria-label="Ask AI"
    >
      {showCard && (
        <div {...stylex.props(styles.card)} data-testid="ask-card">
          {unavailable ? (
            <AskUnavailable form={form} />
          ) : (
            <>
              <AskConsent form={form} autoFocus />
              <AskMeta form={form} />
            </>
          )}
        </div>
      )}
      {unavailable ? (
        <div {...stylex.props(styles.box)}>
          <Icon name="spark" xstyle={styles.spark} />
          <span {...stylex.props(styles.unavailableBar)}>Ask AI unavailable on this device</span>
        </div>
      ) : (
        <form
          {...stylex.props(styles.box)}
          onSubmit={submit}
          onKeyDown={(event) => {
            // Suppress held-Enter auto-repeat so holding Enter on Stop never
            // resubmits through the newly focused field.
            if (event.key === 'Enter' && event.repeat) {
              event.preventDefault();
            }
          }}
        >
          <Icon name="spark" xstyle={styles.spark} />
          <input
            ref={inputRef}
            {...stylex.props(styles.input)}
            type="text"
            value={text}
            maxLength={MAX_INSTRUCTION}
            placeholder={placeholderFor(info, model?.name ?? null)}
            aria-label="Instruction for jot AI"
            readOnly={busy}
            autoComplete="off"
            enterKeyHint="send"
            data-testid="ask-input"
            onChange={(event) => {
              setText(event.target.value);
              ai.dismiss();
            }}
          />
          {busy ? (
            <button
              type="button"
              {...stylex.props(panelButton.go)}
              data-testid="ask-stop"
              onClick={(event) => {
                // Keep one button element so Ask -> Stop keeps focus inside the
                // dock, and cancel this click's default action so flipping back
                // to type="submit" never submits the form as Ask.
                event.preventDefault();
                ai.cancel();
                inputRef.current?.focus();
              }}
            >
              Stop
            </button>
          ) : (
            <button
              type="submit"
              {...stylex.props(panelButton.go)}
              disabled={!canAsk}
              data-testid="ask-submit"
              onClick={(event) => {
                // Ignore the second click of a double-click (for example, a
                // double-click on Stop whose second click lands on Ask).
                if (event.detail > 1) {
                  event.preventDefault();
                }
              }}
            >
              Ask
            </button>
          )}
        </form>
      )}
      <button
        ref={closeRef}
        type="button"
        {...stylex.props(dockButton.base, dockButton.icon, styles.close)}
        aria-label="Close Ask AI"
        title="Close (Esc)"
        data-testid="ask-close"
        onClick={() => closeAsk(session, true)}
      >
        <Icon name="cross" />
      </button>
    </div>
  );
}

/**
 * Floating live status pill above the collapsed dock while jot AI runs or
 * reports an error after the morphed dock closed (D44).
 */
export function AskLiveCard({ session }: { session: NoteSession }) {
  const ai = aiState(session);
  const ui = askUi(session);
  const open = useSignal(ui.open);
  const phase = useSignal(ai.phase);
  const instruction = useSignal(ui.instruction);
  if (open) {
    return null;
  }
  if (phase.kind === 'error') {
    return (
      <div {...stylex.props(styles.live)} role="status" data-testid="ask-live">
        <Icon name="spark" xstyle={styles.spark} />
        <span {...stylex.props(styles.liveText, styles.liveError)}>{phase.message}</span>
        <button
          type="button"
          {...stylex.props(panelButton.quiet, styles.liveStop)}
          onClick={() => ai.dismiss()}
        >
          Dismiss
        </button>
      </div>
    );
  }
  if (!isBusy(phase)) {
    return null;
  }
  const progress = phase.kind === 'downloading' ? (phase.progress ?? 0) : null;
  return (
    <div {...stylex.props(styles.live)} role="status" data-testid="ask-live">
      <Icon name="spark" xstyle={styles.spark} />
      <button
        type="button"
        {...stylex.props(styles.liveText)}
        onClick={() => openAsk(session)}
        title="Open Ask AI"
      >
        {phase.kind === 'downloading' ? (
          <>
            {phase.loading ? 'Loading' : 'Downloading'} {phase.model}
            {phase.progress === null ? '' : ` · ${Math.round(phase.progress * 100)}%`}
          </>
        ) : (
          <>
            <span {...stylex.props(styles.liveName)}>jot AI</span> is writing
            {instruction ? ` · “${instruction}”` : ''}
          </>
        )}
      </button>
      <button
        type="button"
        {...stylex.props(panelButton.quiet, styles.liveStop)}
        data-testid="ask-live-stop"
        onClick={() => ai.cancel()}
        title="Stop (Esc)"
      >
        Stop
      </button>
      {progress !== null && (
        <span {...stylex.props(styles.liveLine)} style={{ transform: `scaleX(${progress})` }} />
      )}
    </div>
  );
}

/**
 * Coordinates the inline morph dock: animates the dock's pill background width
 * between the calm row and the single-line input (leaving the buttons stationary
 * so clicks never miss mid-morph; instant under prefers-reduced-motion), wires
 * ⌘J / Ctrl+J, Escape and outside-click dismissal, closes on write, and cancels
 * when Suggesting turns on.
 */
export function useDockMorph(
  session: NoteSession,
  dockRef: RefObject<HTMLDivElement | null>,
  pillRef: RefObject<HTMLDivElement | null>,
  onOpen?: () => void,
): boolean {
  const ai = aiState(session);
  const ui = askUi(session);
  const morph = useSignal(ui.open);
  const phase = useSignal(ai.phase);
  const written = useSignal(ai.written);
  const suggesting = useSignal(session.suggestions.suggesting);
  const editable = useEditable(session.editor) && !suggesting;
  const busy = isBusy(phase);
  const last = useRef<number | null>(null);
  const onOpenRef = useRef(onOpen);
  useEffect(() => {
    onOpenRef.current = onOpen;
  });

  // jot AI wrote: the field is done and focus returns to the note.
  const seen = useRef(written);
  useEffect(() => {
    if (written !== seen.current) {
      seen.current = written;
      const hadFocus = dockRef.current?.contains(document.activeElement) ?? false;
      ui.setInstruction('');
      closeAsk(session, hadFocus || ui.open.peek());
    }
  }, [written, session, ui, dockRef]);

  // Switching to Suggesting stops a running request (D39).
  useEffect(() => {
    if (suggesting && busy) {
      ai.cancel();
    }
  }, [suggesting, busy, ai]);

  // A note that turns read only or starts suggesting closes an idle Ask AI dock.
  useEffect(() => {
    if (!editable && morph && !busy) {
      closeAsk(session);
    }
  }, [editable, morph, busy, session]);

  // Closing any Aa / ⋯ popover when morph opens.
  useEffect(() => {
    if (morph) {
      onOpenRef.current?.();
    }
  }, [morph]);

  // ⌘J (Ctrl+J off Apple; never AltGr): toggles the inline morph Ask AI dock.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const primary = IS_APPLE ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (
        !primary ||
        event.altKey ||
        event.shiftKey ||
        event.getModifierState('AltGraph') ||
        event.key.toLowerCase() !== 'j'
      ) {
        return;
      }
      if (document.querySelector('[data-command-scrim], [data-side-panel="sheet"]') !== null) {
        return;
      }
      if (ui.open.peek()) {
        event.preventDefault();
        closeAsk(session, true);
      } else if (editable || busy) {
        event.preventDefault();
        openAsk(session);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [session, ui, editable, busy]);

  // Collapse on Escape (cancelling any running request too via AskAISurface) or outside press.
  // Presses inside the side panel stay coordinated so AI-tab buttons (Download, Not now,
  // Change) run without Ask AI collapsing and clearing consent on pointerdown.
  useEffect(() => {
    if (!morph) {
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (
        target !== null &&
        !dockRef.current?.contains(target) &&
        target.closest('[data-side-panel]') === null
      ) {
        closeAsk(session, false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeAsk(session, true);
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [morph, session, dockRef]);

  // Smoothly morph the dock's background pill width between its calm row and
  // the single-line prompt; controls sit at their final coordinates immediately
  // so fast clicks never miss. Instant under prefers-reduced-motion.
  useLayoutEffect(() => {
    const dock = dockRef.current;
    const pill = pillRef.current;
    if (dock === null || pill === null) {
      return;
    }
    const from = last.current;
    const to = dock.getBoundingClientRect().width;
    last.current = to;
    if (
      from === null ||
      from === to ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      pill.style.transition = '';
      pill.style.width = '';
      return;
    }
    pill.style.transition = 'none';
    pill.style.width = `${from}px`;
    void pill.offsetWidth;
    pill.style.transition = 'width 200ms cubic-bezier(0.2, 0, 0, 1)';
    pill.style.width = `${to}px`;
    const done = () => {
      pill.style.transition = '';
      pill.style.width = '';
    };
    pill.addEventListener('transitionend', done, { once: true });
    return () => {
      pill.removeEventListener('transitionend', done);
      pill.style.transition = '';
      pill.style.width = '';
    };
  }, [morph, dockRef, pillRef]);

  return morph;
}

/**
 * On the note's surface: tints the blocks a request applies to, makes Esc
 * cancel a running request anywhere on the page, and has jot AI leave the
 * note with the page.
 */
export function AskAISurface({ session }: { session: NoteSession }) {
  const ai = aiState(session);
  useEffect(() => () => ai.stop(), [ai]);
  // A handoff (D34) stops every writer of the page's document first.
  useEffect(() => session.onBeforeHandoff(() => ai.stop()), [session, ai]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && isBusy(ai.phase.peek())) {
        ai.cancel();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [ai]);
  useEffect(() => paintTarget(session, ai), [session, ai]);
  return null;
}

function paintTarget(session: NoteSession, ai: AiState): () => void {
  if (!highlightsSupported()) {
    return () => undefined;
  }
  const { editor, binding } = session;
  const paint = () => {
    const cursor = ai.target.peek();
    let range: Range | null = null;
    if (cursor !== null) {
      try {
        range = editor.getEditorState().read(() => {
          const points = binding.$resolveCursor(cursor);
          const found = points && $targetBetween(points.anchor, points.focus);
          const first = found?.blocks[0];
          const last = found?.blocks[found.blocks.length - 1];
          const start = first && editor.getElementByKey(first.getKey());
          const end = last && editor.getElementByKey(last.getKey());
          if (!start || !end) {
            return null;
          }
          const span = document.createRange();
          span.setStart(start, 0);
          span.setEnd(end, end.childNodes.length);
          return span;
        });
      } catch {
        range = null;
      }
    }
    if (range === null) {
      CSS.highlights.delete(TARGET_HIGHLIGHT);
    } else {
      CSS.highlights.set(TARGET_HIGHLIGHT, new Highlight(range));
    }
  };
  const stops = [ai.target.subscribe(paint), editor.registerUpdateListener(paint)];
  return () => {
    for (const stop of stops) {
      stop();
    }
    CSS.highlights.delete(TARGET_HIGHLIGHT);
  };
}
