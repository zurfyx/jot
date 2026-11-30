import { type Page } from '@playwright/test';

import { editor, expect, freshNoteId, openNote, test } from './helpers';
import { holdOutgoingContent } from './sockets';

/**
 * The save state in the status pill: "Saving…" while the server has not
 * acknowledged a local edit, "Saved" once it has, "Offline · N edits waiting"
 * without a connection, and a leave prompt only while edits are unacknowledged.
 */

function pill(page: Page) {
  return page.getByTestId('status-pill');
}

/** Records every text the pill shows from now on, in `window.jotPillHistory`. */
async function recordPill(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const target = document.querySelector('[data-testid="status-pill"]')!;
    const history: string[] = [target.textContent ?? ''];
    (window as unknown as { jotPillHistory: string[] }).jotPillHistory = history;
    new MutationObserver(() => {
      const text = target.textContent ?? '';
      if (history.at(-1) !== text) {
        history.push(text);
      }
    }).observe(target, { subtree: true, childList: true, characterData: true });
  });
  return () =>
    page.evaluate(() => (window as unknown as { jotPillHistory: string[] }).jotPillHistory);
}

async function appendLine(page: Page, text: string) {
  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+ArrowDown');
  await page.keyboard.press('Enter');
  await page.keyboard.type(text);
}

test('a fast round trip shows Saving…, then Saved', async ({ page }) => {
  await openNote(page, freshNoteId());
  await expect(pill(page)).toHaveText(/^Synced · /);
  const history = await recordPill(page);
  await editor(page).click();
  await page.keyboard.type('Hello');
  await expect(pill(page)).toHaveText(/^Saved · \d+(\.\d)? (B|KB)$/);
  const seen = await history();
  expect(seen[0]).toMatch(/^Synced · /);
  expect(seen).toContain('Saving…');
  // Saving… comes before the first Saved, and nothing claims Synced after an edit.
  const firstSaving = seen.indexOf('Saving…');
  const firstSaved = seen.findIndex((text) => text.startsWith('Saved'));
  expect(firstSaving).toBeGreaterThan(0);
  expect(firstSaved).toBeGreaterThan(firstSaving);
  expect(seen.slice(1).some((text) => text.startsWith('Synced'))).toBe(false);
  // Nothing is waiting, so leaving asks nothing.
  page.on('dialog', (dialog) => {
    throw new Error(`unexpected ${dialog.type()} dialog`);
  });
  await page.reload();
  await expect(pill(page)).toHaveText(/^Synced · /, { timeout: 15_000 });
  await expect(editor(page)).toContainText('Hello');
});

test('without the server’s acknowledgement it stays Saving… and asks before leaving', async ({
  page,
}) => {
  const link = await holdOutgoingContent(page);
  await openNote(page, freshNoteId());
  // The socket stays up, but the page's edits don't reach the server.
  link.hold = true;
  await editor(page).click();
  await page.keyboard.type('Unacknowledged');
  await expect(pill(page)).toHaveText('Saving…');
  await page.waitForTimeout(1500);
  await expect(pill(page)).toHaveText('Saving…');

  const dialog = page.waitForEvent('dialog');
  void page.reload().catch(() => {});
  const leave = await dialog;
  expect(leave.type()).toBe('beforeunload');
  await leave.dismiss();
  await expect(editor(page)).toContainText('Unacknowledged');

  // The server gets the edits and acknowledges them.
  link.release();
  await expect(pill(page)).toHaveText(/^Saved · /);
});

// jot explorer J-001: the browser's `offline` event used to go unheard, so the
// pill said "Synced" for ~45 s after the network dropped, and closing the tab
// in that window lost what was typed.
test('cutting the network shows Offline at once, asks before closing, and keeps the edits', async ({
  context,
  page,
  newContext,
}) => {
  const id = freshNoteId();
  await openNote(page, id);
  await editor(page).click();
  await page.keyboard.type('Before the cut');
  await expect(pill(page)).toHaveText(/^Saved · /);

  await context.setOffline(true);
  await appendLine(page, 'Typed after the cut');
  await expect(pill(page)).toHaveText(/^Offline · [1-9]\d* edits? waiting$/, { timeout: 2000 });

  // Closing the tab asks first; staying keeps the edits.
  const dialog = page.waitForEvent('dialog');
  void page.close({ runBeforeUnload: true });
  const leave = await dialog;
  expect(leave.type()).toBe('beforeunload');
  await leave.dismiss();
  expect(page.isClosed()).toBe(false);
  await expect(editor(page)).toContainText('Typed after the cut');

  await context.setOffline(false);
  await expect(pill(page)).toHaveText('Back online · merged', { timeout: 15_000 });
  await expect(pill(page)).toHaveText(/^Saved · /, { timeout: 8000 });

  // The server has them: another browser sees both lines.
  const other = await (await newContext()).newPage();
  await openNote(other, id);
  await expect(editor(other)).toContainText('Before the cut');
  await expect(editor(other)).toContainText('Typed after the cut');
});

test('reloading with edits waiting asks first; leaving anyway loses them (D13)', async ({
  page,
}) => {
  await openNote(page, freshNoteId());
  await editor(page).click();
  await page.keyboard.type('Saved line');
  await expect(pill(page)).toHaveText(/^Saved · /);
  await pill(page).click();
  await expect(pill(page)).toHaveText('Offline · no edits waiting');
  await appendLine(page, 'Waiting line');
  await expect(pill(page)).toHaveText(/^Offline · [1-9]\d* edits? waiting$/);

  const stay = page.waitForEvent('dialog');
  void page.reload().catch(() => {});
  const first = await stay;
  expect(first.type()).toBe('beforeunload');
  await first.dismiss();
  await expect(editor(page)).toContainText('Waiting line');

  const go = page.waitForEvent('dialog');
  const reloaded = page.reload();
  await (await go).accept();
  await reloaded;
  await expect(pill(page)).toHaveText(/^Synced · /, { timeout: 15_000 });
  await expect(editor(page)).toContainText('Saved line');
  await expect(editor(page)).not.toContainText('Waiting line');
});
