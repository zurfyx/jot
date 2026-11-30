import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSaveIndicator, SAVED_AFTER_MS } from './saveState';

describe('createSaveIndicator', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts saved', () => {
    const save = createSaveIndicator();
    expect(save.unsaved.peek()).toBe(false);
    expect(save.saving.peek()).toBe(false);
  });

  it('shows saving the moment an update is unacknowledged', () => {
    const save = createSaveIndicator();
    save.update(true);
    expect(save.unsaved.peek()).toBe(true);
    expect(save.saving.peek()).toBe(true);
  });

  it('shows saved once everything has been acknowledged for a moment', () => {
    const save = createSaveIndicator();
    save.update(true);
    vi.advanceTimersByTime(40);
    save.update(false);
    expect(save.unsaved.peek()).toBe(false);
    expect(save.saving.peek()).toBe(true);
    vi.advanceTimersByTime(SAVED_AFTER_MS - 1);
    expect(save.saving.peek()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(save.saving.peek()).toBe(false);
  });

  it('waits the same moment after a slow acknowledgement', () => {
    const save = createSaveIndicator();
    save.update(true);
    vi.advanceTimersByTime(SAVED_AFTER_MS * 5);
    expect(save.saving.peek()).toBe(true);
    save.update(false);
    // Reports in between change nothing.
    save.update(false);
    vi.advanceTimersByTime(SAVED_AFTER_MS - 1);
    expect(save.saving.peek()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(save.saving.peek()).toBe(false);
  });

  it('keeps saving through a run of fast keystrokes, then shows saved once', () => {
    const save = createSaveIndicator();
    const seen: boolean[] = [];
    const stop = save.saving.subscribe((saving) => seen.push(saving));
    // A person typing: each keystroke acknowledged 30 ms later, the next 70 ms after that.
    for (let i = 0; i < 20; i++) {
      save.update(true);
      vi.advanceTimersByTime(30);
      save.update(false);
      vi.advanceTimersByTime(70);
    }
    // Saving the whole time: no flicker to saved between keystrokes.
    expect(seen).toEqual([false, true]);
    vi.advanceTimersByTime(SAVED_AFTER_MS);
    expect(seen).toEqual([false, true, false]);
    stop();
  });

  it('never shows saved while an update is unacknowledged, however long', () => {
    const save = createSaveIndicator();
    save.update(true);
    vi.advanceTimersByTime(SAVED_AFTER_MS * 10);
    expect(save.saving.peek()).toBe(true);
  });

  it('a pending hold does not end saving after a new unacknowledged update', () => {
    const save = createSaveIndicator();
    save.update(true);
    save.update(false);
    vi.advanceTimersByTime(SAVED_AFTER_MS / 2);
    save.update(true);
    vi.advanceTimersByTime(SAVED_AFTER_MS);
    expect(save.saving.peek()).toBe(true);
    save.update(false);
    vi.advanceTimersByTime(SAVED_AFTER_MS);
    expect(save.saving.peek()).toBe(false);
  });

  it('dispose cancels the hold', () => {
    const save = createSaveIndicator();
    save.update(true);
    save.update(false);
    save.dispose();
    vi.advanceTimersByTime(SAVED_AFTER_MS * 2);
    expect(vi.getTimerCount()).toBe(0);
  });
});
