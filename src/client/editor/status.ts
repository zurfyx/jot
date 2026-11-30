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
}

/** "Saving 3 edits…", "Saving 1 edit…". */
function savingEdits(count: number): string {
  return `Saving ${count} ${count === 1 ? 'edit' : 'edits'}…`;
}

/**
 * What the pill says, and in which tone (the dot repeats it). It never says
 * "Saved" or "Synced" while a local update waits for the server: those come
 * last. "Saving…" is for the page's edits; the binding's first write into an
 * empty note reads as part of connecting.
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
    return { label: `Offline · ${editsWaiting(pending)}`, tone: 'muted' };
  }
  if (!confirmed && pending > 0) {
    // Back online, and the server has not confirmed the offline spell's edits yet.
    return { label: savingEdits(pending), tone: 'muted' };
  }
  if (!confirmed || status === 'pending') {
    return { label: 'Connecting…', tone: 'muted' };
  }
  if (input.edited && input.saving) {
    return { label: 'Saving…', tone: 'muted' };
  }
  if (input.unsaved) {
    // Not an edit of this page's: the binding's first write in an empty note.
    return { label: 'Connecting…', tone: 'muted' };
  }
  if (input.merged) {
    return { label: 'Back online · merged', tone: near };
  }
  return { label: `${input.edited ? 'Saved' : 'Synced'} · ${size}`, tone: near };
}
