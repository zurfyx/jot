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

/** "Saving 3 edits…", "Saving 1 edit…". */
function savingEdits(count: number): string {
  return `Saving ${count} ${count === 1 ? 'edit' : 'edits'}…`;
}

/**
 * What the pill says, and in which tone (the dot repeats it). It never says
 * "Saved" or "Synced" while a local update waits for the server: those come
 * last.
 */
export function noteStatus(input: NoteStatusInput): { label: string; tone: Tone } {
  const { status, connection, everSynced, confirmed, cap, workOffline, pending, fence } = input;
  const size = formatBytes(input.bytes);
  const near = cap === 'warn' ? 'warn' : 'ok';

  if (fence === 'handing-off' || fence === 'saved') {
    return { label: 'Saving offline edits…', tone: 'muted' };
  }
  if (fence === 'failed') {
    return { label: 'Offline edits not saved', tone: 'bad' };
  }
  if (fence === 'reload') {
    return { label: 'Reload to edit', tone: 'warn' };
  }
  if (status === 'readonly') {
    return { label: 'Read only', tone: 'warn' };
  }
  if (cap === 'full') {
    return { label: `Full · ${size}`, tone: 'bad' };
  }
  if (workOffline || (connection === 'offline' && everSynced)) {
    // Edits waiting are kept on this device (D38), so they come back after a
    // reload, a closed tab or a move to another note; where this device keeps
    // nothing, they are counted, and leaving asks first.
    const waiting = pending > 0 && input.onDevice ? 'saved on this device' : editsWaiting(pending);
    return { label: `Offline · ${waiting}`, tone: 'muted' };
  }
  if (!confirmed && pending > 0) {
    // Back online, and the server has not confirmed the offline spell's edits yet.
    return { label: savingEdits(pending), tone: 'muted' };
  }
  if (!confirmed || status === 'pending') {
    return { label: 'Connecting…', tone: 'muted' };
  }
  // Any unacknowledged write (the binding's seed is one before the first
  // confirmation, above); held a moment only after the page's own edits.
  if (input.unsaved || (input.edited && input.saving)) {
    return { label: 'Saving…', tone: 'muted' };
  }
  if (input.merged) {
    return { label: 'Back online · merged', tone: near };
  }
  return { label: `${input.edited ? 'Saved' : 'Synced'} · ${size}`, tone: near };
}
