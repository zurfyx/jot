import type { Page } from '@playwright/test';

import {
  ANA,
  GERARD,
  dock,
  editor,
  expect,
  freshNoteId,
  openNote,
  pageFor,
  rest,
  shoot,
  test,
} from './setup';

/** Comments (D45): side panel Comments tab with open threads, replies, +1, and highlighted anchors. */

async function selectText(page: Page, needle: string): Promise<void> {
  const ok = await page.evaluate((text) => {
    const root = document.querySelector('[data-testid="editor"]');
    if (!root) return false;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    let current: Node | null;
    while ((current = walker.nextNode())) {
      nodes.push(current as Text);
    }
    const full = nodes.map((n) => n.data).join('');
    const start = full.indexOf(text);
    if (start < 0) return false;
    const end = start + text.length;
    let pos = 0;
    let startNode: Text | null = null;
    let startOffset = 0;
    let endNode: Text | null = null;
    let endOffset = 0;
    for (const node of nodes) {
      const len = node.data.length;
      if (startNode === null && start >= pos && start <= pos + len) {
        startNode = node;
        startOffset = start - pos;
      }
      if (endNode === null && end >= pos && end <= pos + len) {
        endNode = node;
        endOffset = end - pos;
      }
      pos += len;
    }
    if (!startNode || !endNode) return false;
    (root as HTMLElement).focus();
    const range = document.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    const sel = window.getSelection();
    if (!sel) return false;
    sel.removeAllRanges();
    sel.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    return true;
  }, needle);
  expect(ok).toBe(true);
}

test('comments: the side panel with open threads, reply, +1 and active highlights', async ({
  context,
  otherContext,
}) => {
  const gerard = await pageFor(context, GERARD);
  const ana = await pageFor(otherContext, ANA);
  const id = freshNoteId();
  await openNote(gerard, id);
  await openNote(ana, id);

  await editor(gerard).click();
  await gerard.keyboard.type('Offsite plan');
  await gerard.keyboard.press('Enter');
  await gerard.keyboard.type('Ship in Q3 2027, reviewed with the team.');
  await expect(editor(ana)).toContainText('reviewed with the team.');

  // Gerard comments on "Q3 2027", then closes his panel so 390px phone sheet doesn't stay over the editor.
  await selectText(gerard, 'Q3 2027');
  await gerard.getByTestId('selection-comment').click();
  await gerard.getByTestId('comment-composer-input').fill('Should we move this to Q4?');
  await gerard.getByTestId('comment-composer-submit').click();
  await gerard.getByTestId('panel-close').click();

  // Ana opens Comments, replies and adds +1 to Gerard's thread, then adds a second thread.
  await expect(editor(ana).locator('[data-lexical-mark-ids]')).toContainText('Q3 2027');
  await dock(ana).getByTestId('panel-toggle').click();
  const panel = ana.getByTestId('side-panel');
  const first = panel.getByTestId('comment-thread').first();
  await expect(first).toContainText('Gerard');
  await first.getByTestId('comment-reply-input').fill('Q4 works better for launch.');
  await first.getByTestId('comment-reply-submit').click();
  await first.getByTestId('comment-plus-one').click();
  await expect(first.getByTestId('comment-plus-one')).toHaveAttribute('aria-pressed', 'true');

  // Second thread from Gerard on "reviewed with the team."
  await selectText(gerard, 'reviewed with the team.');
  await gerard.getByTestId('selection-comment').click();
  await gerard.getByTestId('comment-composer-input').fill('Double check with design first.');
  await gerard.getByTestId('comment-composer-submit').click();
  await gerard.getByTestId('panel-close').click();
  // Collapse Gerard's remote selection to a caret at the title so both amber highlights show clearly.
  await editor(gerard).getByText('Offsite plan').click();
  await expect(panel.getByTestId('comment-thread')).toHaveCount(2);

  // Focus the first thread cleanly and clear input focus so caret never blinks in baseline.
  await first.getByTestId('comment-plus-one').blur();
  await rest(ana);
  await shoot(ana, 'side-panel-comments');
});
