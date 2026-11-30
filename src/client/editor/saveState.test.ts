import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSaveIndicator, SAVING_MIN_MS } from './saveState';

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

  it('holds saving for its minimum after a fast acknowledgement, then shows saved', () => {
    const save = createSaveIndicator();
    save.update(true);
    vi.advanceTimersByTime(40);
    save.update(false);
    expect(save.unsaved.peek()).toBe(false);
    expect(save.saving.peek()).toBe(true);
    vi.advanceTimersByTime(SAVING_MIN_MS - 41);
    expect(save.saving.peek()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(save.saving.peek()).toBe(false);
  });

  it('shows saved at once when the acknowledgement took longer than the minimum', () => {
    const save = createSaveIndicator();
    save.update(true);
    vi.advanceTimersByTime(SAVING_MIN_MS + 500);
    expect(save.saving.peek()).toBe(true);
    save.update(false);
    expect(save.saving.peek()).toBe(false);
  });

  it('never shows saved while an update is unacknowledged, through any sequence', () => {
    const save = createSaveIndicator();
    // A person typing: each keystroke unacknowledged, then acknowledged 30 ms later.
    for (let i = 0; i < 20; i++) {
      save.update(true);
      expect(save.saving.peek()).toBe(true);
      vi.advanceTimersByTime(30);
      save.update(false);
      vi.advanceTimersByTime(70);
      // A new edit before the hold ran out: still saving, and the old timer
      // must not end it.
    }
    save.update(true);
    vi.advanceTimersByTime(SAVING_MIN_MS * 3);
    expect(save.saving.peek()).toBe(true);
    save.update(false);
    expect(save.saving.peek()).toBe(false);
  });

  it('a pending hold does not end saving after a new unacknowledged update', () => {
    const save = createSaveIndicator();
    save.update(true);
    save.update(false);
    vi.advanceTimersByTime(SAVING_MIN_MS / 2);
    save.update(true);
    vi.advanceTimersByTime(SAVING_MIN_MS);
    expect(save.saving.peek()).toBe(true);
  });

  it('dispose cancels the hold', () => {
    const save = createSaveIndicator();
    save.update(true);
    save.update(false);
    save.dispose();
    vi.advanceTimersByTime(SAVING_MIN_MS * 2);
    expect(vi.getTimerCount()).toBe(0);
  });
});
