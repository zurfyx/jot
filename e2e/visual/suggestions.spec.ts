import type { Page } from '@playwright/test';

import {
  ANA,
  GERARD,
  dock,
  editor,
  expect,
  freshNoteId,
  holdTimers,
  openNote,
  pageFor,
  rest,
  settle,
  shoot,
  test,
} from './setup';

/**
 * Suggesting mode (D39): the dock in Suggesting mode, a replacement and its
 * review card in another person's window, the review menu, and a refusal's
 * notice.
 */

async function chord(page: Page, key: string) {
  const apple = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform));
  await page.keyboard.press(`${apple ? 'Meta' : 'Control'}+Alt+Key${key}`);
}

/** Gerard writes two lines, then suggests replacing "Q3" with "Q4"; Ana sees it. */
async function replacement(gerard: Page, ana: Page) {
  const id = freshNoteId();
  await openNote(gerard, id);
  await openNote(ana, id);
  await editor(gerard).click();
  await gerard.keyboard.type('Offsite plan');
  await gerard.keyboard.press('Enter');
  // One line on a phone too: End is the end of the visual line.
  await gerard.keyboard.type('Ship in Q3 2027, reviewed.');
  await expect(editor(ana)).toContainText('reviewed.');
  await gerard.getByTestId('suggest-toggle').click();
  await expect(gerard.getByTestId('suggest-toggle')).toHaveAttribute('data-mode', 'suggesting');
  await gerard.keyboard.press('End');
  for (let i = 0; i < ' 2027, reviewed.'.length; i++) {
    await gerard.keyboard.press('ArrowLeft');
  }
  await gerard.keyboard.press('Shift+ArrowLeft');
  await gerard.keyboard.press('Shift+ArrowLeft');
  await gerard.keyboard.type('Q4');
  await gerard.keyboard.press('End');
  await gerard.keyboard.press('ArrowLeft');
  for (let i = 0; i < ', reviewed'.length; i++) {
    await gerard.keyboard.press('Backspace');
  }
  await expect(editor(ana).locator('ins')).toHaveText('Q4');
  await expect(editor(ana).locator('del')).toHaveCount(2);
}

test('suggestions: Suggesting mode, and the review card in the other window', async ({
  context,
  otherContext,
}) => {
  const gerard = await pageFor(context, GERARD);
  const ana = await pageFor(otherContext, ANA);
  await replacement(gerard, ana);
  await rest(gerard);
  await shoot(gerard, 'suggestions-mode');

  await editor(ana).click({ position: { x: 4, y: 4 } });
  await chord(ana, 'N');
  await expect(ana.getByTestId('suggestion-card')).toContainText('Gerard suggested a replacement');
  await rest(ana);
  await shoot(ana, 'suggestions-card');
});

test('suggestions: the side panel with pending and decided suggestions', async ({
  context,
  otherContext,
}) => {
  const gerard = await pageFor(context, GERARD);
  const ana = await pageFor(otherContext, ANA);
  await replacement(gerard, ana);
  await dock(ana).getByTestId('panel-toggle').click();
  const panel = ana.getByTestId('side-panel');
  await expect(panel.getByTestId('panel-suggestion')).toHaveCount(2);
  // Accept the second suggestion so the panel shows both a pending item and a real room #1 decision.
  await panel.getByTestId('panel-suggestion-accept').nth(1).click();
  await expect(panel.getByTestId('panel-suggestion')).toHaveCount(1);
  await expect(panel.getByTestId('decision-seq')).toHaveText('#1');
  // Let the four-second decision notice fade out so the baseline never races its timer.
  await expect(ana.getByTestId('suggestion-notice')).toHaveCount(0, { timeout: 10_000 });
  await rest(ana);
  await shoot(ana, 'side-panel-suggestions');
});

test('suggestions: a refused edit says why', async ({ context }) => {
  // A fixed person: the avatar's initial and colour are in the shot.
  const page = await pageFor(context, GERARD);
  await openNote(page, freshNoteId());
  await editor(page).click();
  await page.keyboard.type('One line, suggested');
  await page.getByTestId('suggest-toggle').click();
  // Settled first (a held clock holds animation frames too), then the
  // notice's timer held, so it is still up at the capture.
  await settle(page);
  await holdTimers(page);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('suggestion-notice')).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(page).toHaveScreenshot('suggestions-notice.png');
});
