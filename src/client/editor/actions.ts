import { signal } from '@lexical/extension';
import { $getRoot } from 'lexical';

import type { NoteSession } from './session';
import { $acceptedTextOf } from './suggestions/readers';

export { startNewNote } from '../notes';

/** True for a moment after a link was copied: the top bar and popover say "Link copied". */
export const linkCopied = signal(false);
let copiedTimer: ReturnType<typeof setTimeout> | null = null;

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older browsers, or a page without clipboard permission.
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.dataset.copyHelper = '';
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    try {
      area.select();
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      area.remove();
      previous?.focus({ preventScroll: true });
    }
  }
}

/**
 * Copy live link, ⋯ → Copy link, ⌘K and ⌘⇧C: copy the note's link and say so for a moment.
 */
export async function copyNoteLink(session: NoteSession): Promise<boolean> {
  if (!(await copyText(session.link()))) {
    return false;
  }
  linkCopied.value = true;
  if (copiedTimer !== null) {
    clearTimeout(copiedTimer);
  }
  copiedTimer = setTimeout(() => {
    copiedTimer = null;
    linkCopied.value = false;
  }, 1800);
  return true;
}

/** Reads the note's accepted first line for export filenames. */
export function readNoteTitle(session: NoteSession): string {
  return session.editor
    .getEditorState()
    .read(() => $acceptedTextOf($getRoot().getFirstChild()).trim());
}
