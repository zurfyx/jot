import type { YReadOnlyCause } from '@lexical/y';

/**
 * What the read-only banner says, by the binding's cause. A newer jot is the
 * common case (D29, D25); the rest are rare, and each says what helps:
 *
 * - a newer release's layout, schema, features or nodes: a reload gets it;
 * - a layout older than this release reads: the note's server upgrades it on
 *   open (D34), so a reload opens it upgraded;
 * - a change the editor made that the note can't store: the editor holds it
 *   and the note doesn't, so copy it first, then reload;
 * - content or records this release can't read: a reload opens it read only
 *   again, so the banner promises nothing, and says to copy what is needed.
 */
export function readOnlyMessage(cause: YReadOnlyCause | null): string {
  switch (cause?.code) {
    case 'unstorable-change':
      return 'Read only. Your last change can’t be saved by this version of jot. Copy what you need, then reload.';
    case 'unreadable-content':
    case 'malformed-record':
    case 'unsupported-doc':
      return 'Read only. This version of jot can’t read part of this note. Copy what you need.';
    case 'layout-older':
      return 'Read only. This note is being upgraded; reload to edit.';
    case 'frozen':
      return 'Read only. Reload to keep editing.';
    default:
      return 'Read only. This note was written by a newer version of jot; reload to edit.';
  }
}
