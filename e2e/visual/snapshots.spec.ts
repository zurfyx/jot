import {
  ANA,
  GERARD,
  editor,
  expect,
  freshNoteId,
  openNote,
  pageFor,
  rest,
  shoot,
  test,
} from './setup';

/** Read-only `/s#...` snapshot viewer and its error state (D46). */

test('read-only snapshot viewer and error state', async ({ context, otherContext }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const ana = await pageFor(context, ANA);
  await openNote(ana, freshNoteId());
  await editor(ana).click();
  await ana.keyboard.type('Quarterly offsite plan');
  await ana.keyboard.press('Enter');
  await ana.keyboard.type('Share portable snapshots with comments and suggestions.');

  // Add a comment on "portable".
  await ana.evaluate(() => {
    const root = document.querySelector('[data-testid="editor"]')!;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node: Text | null;
    while ((node = walker.nextNode() as Text | null)) {
      const idx = node.data.indexOf('portable');
      if (idx >= 0) {
        const range = document.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + 'portable'.length);
        const sel = window.getSelection()!;
        sel.removeAllRanges();
        sel.addRange(range);
        return;
      }
    }
    throw new Error('text not found');
  });
  await ana.getByTestId('selection-comment').click();
  await ana.getByTestId('comment-composer-input').fill('Works without a server.');
  await ana.getByTestId('comment-composer-submit').click();
  await ana.getByTestId('panel-close').click();

  // Add a pending suggestion.
  await ana.getByTestId('suggest-toggle').click();
  await editor(ana).click();
  await ana.keyboard.press('End');
  await ana.keyboard.type(' Ready to ship.');
  await expect(ana.getByTestId('status-pill')).toHaveText('Saved', { timeout: 10_000 });

  await ana.getByTestId('dock').getByRole('button', { name: 'More' }).click();
  await ana.getByTestId('copy-snapshot-link').click();
  await expect(ana.getByTestId('snapshot-notice')).toHaveText('Snapshot link copied');
  const snapshotUrl = await ana.evaluate(() => navigator.clipboard.readText());

  const viewer = await pageFor(otherContext, GERARD);
  await viewer.goto(snapshotUrl);
  await expect(viewer.getByTestId('snapshot-pill')).toHaveText('Snapshot · read-only');
  await expect(editor(viewer)).toContainText('Quarterly offsite plan');
  await rest(viewer);
  await shoot(viewer, 'snapshot-view');

  // Open side panel showing read-only comments.
  await viewer.getByTestId('panel-toggle').click();
  await expect(viewer.getByTestId('comment-thread')).toBeVisible();
  await rest(viewer);
  await shoot(viewer, 'snapshot-panel');

  // Error state on invalid fragment.
  await viewer.goto('/s#invalid!!!');
  await expect(viewer.getByTestId('snapshot-error')).toBeVisible();
  await rest(viewer);
  await shoot(viewer, 'snapshot-error');
});
