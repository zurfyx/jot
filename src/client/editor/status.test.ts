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
  saving: false,
  edited: false,
};

function label(change: Partial<NoteStatusInput>): string {
  return noteStatus({ ...SYNCED, ...change }).label;
}

describe('noteStatus', () => {
  it('says Synced with the size before this page edits', () => {
    expect(noteStatus(SYNCED)).toEqual({ label: 'Synced · 4.2 KB', tone: 'ok' });
  });

  it('says Saving… while an edit waits for the server, then Saved', () => {
    expect(noteStatus({ ...SYNCED, edited: true, saving: true })).toEqual({
      label: 'Saving…',
      tone: 'muted',
    });
    expect(noteStatus({ ...SYNCED, edited: true })).toEqual({
      label: 'Saved · 4.2 KB',
      tone: 'ok',
    });
  });

  it('says Offline with the edits waiting when the network is gone', () => {
    const offline = { connection: 'offline', edited: true, saving: true } as const;
    expect(label({ ...offline, confirmed: false, pending: 3 })).toBe('Offline · 3 edits waiting');
    expect(label({ ...offline, confirmed: false, pending: 1 })).toBe('Offline · 1 edit waiting');
    expect(label({ workOffline: true, connection: 'offline' })).toBe('Offline · no edits waiting');
  });

  it('counts the offline spell’s edits while the server confirms them', () => {
    expect(label({ confirmed: false, pending: 3, saving: true, edited: true })).toBe(
      'Saving 3 edits…',
    );
    expect(label({ confirmed: false, pending: 1, saving: true, edited: true })).toBe(
      'Saving 1 edit…',
    );
  });

  it('says Back online · merged after an offline spell, unless an edit waits', () => {
    expect(label({ merged: true, edited: true })).toBe('Back online · merged');
    expect(label({ merged: true, edited: true, saving: true })).toBe('Saving…');
  });

  it('says Connecting… before the first sync', () => {
    expect(label({ status: 'pending', everSynced: false, confirmed: false })).toBe('Connecting…');
    expect(
      label({ connection: 'connecting', everSynced: false, confirmed: false, saving: true }),
    ).toBe('Connecting…');
  });

  it('keeps the cap and fence states first', () => {
    expect(label({ cap: 'full', saving: true })).toBe('Full · 4.2 KB');
    expect(noteStatus({ ...SYNCED, cap: 'warn', edited: true }).tone).toBe('warn');
    expect(label({ status: 'readonly', saving: true })).toBe('Read only');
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
      expect(label({ ...state, saving: true })).not.toMatch(/^(Saved|Synced)\b/);
    }
  });
});
