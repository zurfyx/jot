import type { YBindingStatus } from '@lexical/y';

import type { CapState } from '../../shared/limits';
import { editsWaiting, formatBytes } from './format';
import type { Connection, Fence } from './session';

export type Tone = 'ok' | 'muted' | 'warn' | 'bad';

/** Everything the status pill reads from a note session. */
export interface NoteStatusInput {
  status: YBindingStatus;
  connection: Connection;
  everSynced: boolean;
  confirmed: boolean;
  cap: CapState;
  bytes: number;
  workOffline: boolean;
  pending: number;
  merged: boolean;
  fence: Fence;
  /** Some local update waits for the server's acknowledgement. */
  unsaved: boolean;
  /** `unsaved`, held on for a moment (`saveState.ts`). */
  saving: boolean;
  /** This page has made an edit since it opened. */
  edited: boolean;
  /** Every edit the server lacks is kept on this device (D38). */
  onDevice: boolean;
}

export interface NoteStatus {
  /** Concise state shown inside the top-bar status pill (no KB size, D44). */
  label: string;
  /** Fuller description with the note's formatted Yjs size, for the pill's tooltip. */
  detail: string;
  tone: Tone;
}

/** "Saving 3 edits…", "Saving 1 edit…". */
function savingEdits(count: number): string {
  return `Saving ${count} ${count === 1 ? 'edit' : 'edits'}…`;
}

/**
 * What the pill says, its tooltip detail (with the Yjs size) and its tone
 * (the dot repeats it). It never says "Saved" or "Synced" while a local update
 * waits for the server: those come last (D37, D44).
 */
export function noteStatus(input: NoteStatusInput): NoteStatus {
  const { status, connection, everSynced, confirmed, cap, workOffline, pending, fence } = input;
  const size = formatBytes(input.bytes);
  const withSize = (text: string) => (input.bytes > 0 ? `${text} · ${size}` : text);
  const near = cap === 'warn' ? 'warn' : 'ok';

  if (fence === 'handing-off' || fence === 'saved') {
    return { label: 'Saving offline edits…', detail: 'Saving offline edits…', tone: 'muted' };
  }
  if (fence === 'failed') {
    return { label: 'Offline edits not saved', detail: 'Offline edits not saved', tone: 'bad' };
  }
  if (fence === 'reload') {
    return { label: 'Reload to edit', detail: 'Reload to edit', tone: 'warn' };
  }
  if (status === 'readonly') {
    return { label: 'Read only', detail: withSize('Read only'), tone: 'warn' };
  }
  if (cap === 'full') {
    return { label: 'Note full', detail: `Note full · ${size}`, tone: 'bad' };
  }
  if (workOffline || (connection === 'offline' && everSynced)) {
    // Edits waiting are kept on this device (D38), so the pill stays calm as
    // "Offline" and explains in its tooltip; where this device keeps nothing,
    // the waiting count shows in the pill and leaving asks first.
    if (pending > 0 && !input.onDevice) {
      return {
        label: `Offline · ${pending} waiting`,
        detail: withSize(`Offline · ${editsWaiting(pending)}`),
        tone: 'muted',
      };
    }
    const detail = pending > 0 ? 'Offline · saved on this device' : 'Offline · no edits waiting';
    return { label: 'Offline', detail: withSize(detail), tone: 'muted' };
  }
  if (!confirmed && pending > 0) {
    // Back online, and the server has not confirmed the offline spell's edits yet.
    const label = savingEdits(pending);
    return { label, detail: withSize(label), tone: 'muted' };
  }
  if (!confirmed || status === 'pending') {
    return { label: 'Connecting…', detail: 'Connecting…', tone: 'muted' };
  }
  // Any unacknowledged write (the binding's seed is one before the first
  // confirmation, above); held a moment only after the page's own edits.
  if (input.unsaved || (input.edited && input.saving)) {
    return { label: 'Saving…', detail: withSize('Saving…'), tone: 'muted' };
  }
  if (input.merged) {
    return {
      label: 'Back online · merged',
      detail: withSize('Back online · merged'),
      tone: near,
    };
  }
  const steady = input.edited ? 'Saved' : 'Synced';
  return {
    label: steady,
    detail: cap === 'warn' ? `${steady} · ${size} · almost full` : `${steady} · ${size}`,
    tone: near,
  };
}
