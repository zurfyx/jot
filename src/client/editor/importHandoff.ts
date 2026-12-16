/**
 * In-memory handoff for imported `.jot` files and forked `/s#...` snapshots
 * (D46). Keeps the validated Yjs state in memory rather than `sessionStorage`,
 * avoiding browser storage quota limits on notes up to 2 MB. Cleared once
 * claimed by the new `/n/<id>` note session.
 */
import { generateNoteId, notePath } from '../../shared/ids';

const pending = new Map<string, Uint8Array>();

/** Stages `state` for a fresh note id and returns its `/n/<id>` path. */
export function stageImport(state: Uint8Array): string {
  const id = generateNoteId();
  pending.set(id, state.slice());
  return notePath(id);
}

/** Claims and removes any pending imported state for note `id`. */
export function claimImport(id: string): Uint8Array | null {
  const state = pending.get(id);
  if (state === undefined) {
    return null;
  }
  pending.delete(id);
  return state;
}

/** Tests only: inspect pending state without consuming it. */
export function peekImport(id: string): Uint8Array | null {
  return pending.get(id) ?? null;
}

/** Tests only: clear all staged imports. */
export function clearPendingImports(): void {
  pending.clear();
}
