import { type ReadonlySignal, signal } from '@lexical/extension';

/**
 * How long "Saving…" stays up at least, so typing doesn't flicker the pill
 * between "Saving…" and "Saved" on every keystroke. Only "Saved" waits: the
 * pill shows "Saving…" the moment an update is unacknowledged.
 */
export const SAVING_MIN_MS = 600;

export interface SaveIndicator {
  /** The server has not acknowledged every local update (the truth). */
  unsaved: ReadonlySignal<boolean>;
  /** What the pill shows: `unsaved`, held on for at least `SAVING_MIN_MS`. */
  saving: ReadonlySignal<boolean>;
  /** Report whether any local update is unacknowledged now. */
  update(unsaved: boolean): void;
  dispose(): void;
}

/**
 * The save state the pill shows. `saving` turns on as soon as `unsaved` does,
 * and off only once `unsaved` is off and "Saving…" has shown for its minimum,
 * so the pill never says "Saved" while an update waits for the server.
 */
export function createSaveIndicator(minMs: number = SAVING_MIN_MS): SaveIndicator {
  const unsaved = signal(false);
  const saving = signal(false);
  let since = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clear = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  return {
    unsaved,
    saving,
    update(now) {
      if (unsaved.peek() !== now) {
        unsaved.value = now;
      }
      if (now) {
        clear();
        if (!saving.peek()) {
          since = Date.now();
          saving.value = true;
        }
        return;
      }
      if (!saving.peek() || timer !== null) {
        return;
      }
      const left = minMs - (Date.now() - since);
      if (left <= 0) {
        saving.value = false;
        return;
      }
      timer = setTimeout(() => {
        timer = null;
        if (!unsaved.peek()) {
          saving.value = false;
        }
      }, left);
    },
    dispose: clear,
  };
}
