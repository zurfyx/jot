import type { Page } from '@playwright/test';

import { editor, expect, freshNoteId, openNote, test } from './helpers';

/** Several blocks in one list item (D49): added from ⌘K, shared live, kept after a reload. */

async function run(page: Page, name: string) {
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByRole('option', { name }).click();
}

const items = (page: Page) => editor(page).locator('ul > li');

test('a second paragraph and a table stay in their list item, for both people and after a reload', async ({
  page,
  otherContext,
}) => {
  const id = freshNoteId();
  const other = await otherContext.newPage();
  await openNote(page, id);
  await openNote(other, id);
  await editor(page).click();
  await page.keyboard.type('- Install');
  await run(page, 'Add paragraph to list item');
  await page.keyboard.type('Needs Node 22');
  await run(page, 'Insert table');
  for (const p of [page, other]) {
    await expect(items(p)).toHaveCount(1);
    await expect(items(p).locator('> p').nth(0)).toHaveText('Install');
    await expect(items(p).locator('> p').nth(1)).toHaveText('Needs Node 22');
    await expect(items(p).locator('table')).toHaveCount(1);
  }
  // The other person writes in the same item, and both see it.
  await items(other).locator('> p').nth(1).click();
  await other.keyboard.press('End');
  await other.keyboard.type(' or newer');
  await expect(items(page).locator('> p').nth(1)).toHaveText('Needs Node 22 or newer');
  await other.reload();
  await expect(items(other)).toHaveCount(1);
  await expect(items(other).locator('> p').nth(1)).toHaveText('Needs Node 22 or newer');
  await expect(items(other).locator('table')).toHaveCount(1);
});

test('outside a list, the command changes nothing', async ({ page }) => {
  await openNote(page, freshNoteId());
  await editor(page).click();
  await page.keyboard.type('Plain');
  await run(page, 'Add paragraph to list item');
  await expect(editor(page).locator('p')).toHaveText(['Plain']);
});
