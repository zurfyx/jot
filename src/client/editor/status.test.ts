import { describe, expect, it } from 'vitest';

import { noteStatus, type NoteStatusInput } from './status';

/** A synced note nobody here has edited yet. */
const SYNCED: NoteStatusInput = {
  status: 'active',
  connection: 'connected',
  everSynced: true,
  confirmed: true,
  cap: 'ok',
  bytes: 4200,
  workOffline: false,
  pending: 0,
  merged: false,
  fence: 'ok',
  unsaved: false,
  saving: false,
  edited: false,
  onDevice: true,
};

/** An edit of this page's, not yet acknowledged. */
const WAITING = { unsaved: true, saving: true, edited: true } as const;

function label(change: Partial<NoteStatusInput>): string {
  return noteStatus({ ...SYNCED, ...change }).label;
}

function detail(change: Partial<NoteStatusInput>): string {
  return noteStatus({ ...SYNCED, ...change }).detail;
}

describe('noteStatus', () => {
  it('says Synced without the size in the pill, keeping the size in the detail (D44)', () => {
    expect(noteStatus(SYNCED)).toEqual({
      label: 'Synced',
      detail: 'Synced · 4.2 KB',
      tone: 'ok',
    });
  });

  it('says Saving… while an edit waits for the server, then Saved', () => {
    expect(noteStatus({ ...SYNCED, ...WAITING })).toEqual({
      label: 'Saving…',
      detail: 'Saving… · 4.2 KB',
      tone: 'muted',
    });
    // Acknowledged, and "Saving…" still held for its minimum.
    expect(label({ edited: true, saving: true })).toBe('Saving…');
    expect(noteStatus({ ...SYNCED, edited: true })).toEqual({
      label: 'Saved',
      detail: 'Saved · 4.2 KB',
      tone: 'ok',
    });
  });

  it('reads the binding’s first write into an empty note as connecting', () => {
    // The seed is written at the first sync, so the note is not confirmed yet.
    expect(label({ unsaved: true, saving: true, confirmed: false })).toBe('Connecting…');
  });

  it('says Saving… for a write that is not an edit, without holding it', () => {
    // The people registry's entry, written before jot AI's edit.
    expect(label({ unsaved: true, saving: true })).toBe('Saving…');
    expect(label({ saving: true })).toBe('Synced');
  });

  it('says Offline when edits are kept on this device or none wait, with detail in the tooltip (D38, D44)', () => {
    const offline = { ...WAITING, connection: 'offline' } as const;
    expect(label({ ...offline, confirmed: false, pending: 3 })).toBe('Offline');
    expect(detail({ ...offline, confirmed: false, pending: 3 })).toBe(
      'Offline · saved on this device · 4.2 KB',
    );
    expect(label({ workOffline: true, connection: 'offline' })).toBe('Offline');
    expect(detail({ workOffline: true, connection: 'offline' })).toBe(
      'Offline · no edits waiting · 4.2 KB',
    );
  });

  it('counts the edits waiting in the pill where this device keeps none of them', () => {
    const offline = { ...WAITING, connection: 'offline', onDevice: false } as const;
    expect(label({ ...offline, confirmed: false, pending: 3 })).toBe('Offline · 3 waiting');
    expect(detail({ ...offline, confirmed: false, pending: 3 })).toBe(
      'Offline · 3 edits waiting · 4.2 KB',
    );
    expect(label({ ...offline, confirmed: false, pending: 1 })).toBe('Offline · 1 waiting');
    expect(detail({ ...offline, confirmed: false, pending: 1 })).toBe(
      'Offline · 1 edit waiting · 4.2 KB',
    );
  });

  it('counts the offline spell’s edits while the server confirms them', () => {
    expect(label({ ...WAITING, confirmed: false, pending: 3 })).toBe('Saving 3 edits…');
    expect(label({ ...WAITING, confirmed: false, pending: 1 })).toBe('Saving 1 edit…');
  });

  it('says Back online · merged after an offline spell, unless an edit waits', () => {
    expect(label({ merged: true, edited: true })).toBe('Back online · merged');
    expect(label({ ...WAITING, merged: true })).toBe('Saving…');
  });

  it('says Connecting… before the first sync', () => {
    expect(label({ status: 'pending', everSynced: false, confirmed: false })).toBe('Connecting…');
    expect(
      label({ ...WAITING, connection: 'connecting', everSynced: false, confirmed: false }),
    ).toBe('Connecting…');
  });

  it('keeps the cap and fence states first, preserving warn/bad tones and size detail', () => {
    expect(noteStatus({ ...SYNCED, cap: 'full', saving: true })).toEqual({
      label: 'Note full',
      detail: 'Note full · 4.2 KB',
      tone: 'bad',
    });
    expect(noteStatus({ ...SYNCED, cap: 'warn', edited: true })).toEqual({
      label: 'Saved',
      detail: 'Saved · 4.2 KB · almost full',
      tone: 'warn',
    });
    expect(noteStatus({ ...SYNCED, status: 'readonly', saving: true })).toEqual({
      label: 'Read only',
      detail: 'Read only · 4.2 KB',
      tone: 'warn',
    });
    expect(label({ fence: 'handing-off', saving: true })).toBe('Saving offline edits…');
    expect(label({ fence: 'failed' })).toBe('Offline edits not saved');
    expect(label({ fence: 'reload' })).toBe('Reload to edit');
  });

  it('never says Saved or Synced while an edit waits for the server', () => {
    const states: Partial<NoteStatusInput>[] = [];
    for (const connection of ['connecting', 'connected', 'offline'] as const) {
      for (const everSynced of [false, true]) {
        for (const confirmed of [false, true]) {
          for (const workOffline of [false, true]) {
            for (const pending of [0, 2]) {
              for (const merged of [false, true]) {
                for (const edited of [false, true]) {
                  for (const status of ['pending', 'active'] as const) {
                    states.push({
                      connection,
                      everSynced,
                      confirmed,
                      workOffline,
                      pending,
                      merged,
                      edited,
                      status,
                    });
                  }
                }
              }
            }
          }
        }
      }
    }
    for (const state of states) {
      // Unacknowledged (saving is on whenever unsaved is).
      expect(label({ ...state, unsaved: true, saving: true })).not.toMatch(/^(Saved|Synced)\b/);
      // Acknowledged, with "Saving…" still held after an edit.
      if (state.edited === true) {
        expect(label({ ...state, saving: true })).not.toMatch(/^(Saved|Synced)\b/);
      }
    }
  });
});
