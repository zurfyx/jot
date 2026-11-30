import { type ReadonlySignal, signal } from '@lexical/extension';

/**
 * How long every update must have been acknowledged before the pill says
 * "Saved", so typing doesn't flicker it between "Saving…" and "Saved" on every
 * keystroke. Only "Saved" waits: the pill says "Saving…" the moment an update
 * is unacknowledged.
 */
export const SAVED_AFTER_MS = 600;

export interface SaveIndicator {
  /** The server has not acknowledged every local update (the truth). */
  unsaved: ReadonlySignal<boolean>;
  /** What the pill shows: on with `unsaved`, off once it has been off for `SAVED_AFTER_MS`. */
  saving: ReadonlySignal<boolean>;
  /** Report whether any local update is unacknowledged now. */
  update(unsaved: boolean): void;
  dispose(): void;
}

/**
 * The save state the pill shows. `saving` turns on as soon as `unsaved` does,
 * and off only once `unsaved` has stayed off for `quietMs`, so the pill never
 * says "Saved" while an update waits for the server.
 */
export function createSaveIndicator(quietMs: number = SAVED_AFTER_MS): SaveIndicator {
  const unsaved = signal(false);
  const saving = signal(false);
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
        saving.value = true;
        return;
      }
      if (!saving.peek() || timer !== null) {
        return;
      }
      timer = setTimeout(() => {
        timer = null;
        if (!unsaved.peek()) {
          saving.value = false;
        }
      }, quietMs);
    },
    dispose: clear,
  };
}
