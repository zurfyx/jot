import { type BrowserContext, type Page } from '@playwright/test';

import { withDevice, withFakeModel } from './fakes';
import { editor, expect, freshNoteId, openNote, test } from './helpers';

/**
 * Path 0 UI polish (D44):
 * - top bar c + a at 1440 and 390 (faces inside Share for 1, 3, 6 people; one-word pill with size
 *   in tooltip + Note info; no Suggesting label in the top bar);
 * - calmer bottom dock (icon-only pen + badge + tooltip, icon-only sparkle with no "AI" text,
 *   inline morph open / Esc / click-outside / ⌘J, consent card rising only when needed, reduced
 *   motion);
 * - real right side panel on desktop and modal bottom sheet on 390px (open/close, keyboard/focus,
 *   Suggestions list in document order + click-to-jump + real Accept/Reject via room + Decided
 *   section with real room seq #N, AI tab showing real model, Change picker, and live progress).
 */

async function namedPage(context: BrowserContext, name: string, color: number): Promise<Page> {
  const page = await context.newPage();
  await page.addInitScript(
    ([n, c]) => {
      localStorage.setItem('jot:name', n);
      localStorage.setItem('jot:color', c);
    },
    [name, String(color)] as const,
  );
  return page;
}

async function primaryShortcut(page: Page, code: string) {
  const apple = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform));
  await page.keyboard.press(`${apple ? 'Meta' : 'Control'}+${code}`);
}

test('top bar at 1440 and 390: bare facepile (1, 3, 6 people), no Share box at rest, one-word pill, size in tooltip, no Suggesting in top bar', async ({
  context,
  newContext,
}) => {
  const id = freshNoteId();
  const main = await namedPage(context, 'Gerard', 0);
  await main.setViewportSize({ width: 1440, height: 900 });
  await openNote(main, id);

  const header = main.getByRole('banner');
  const pill = main.getByTestId('status-pill');
  const facepile = main.getByTestId('facepile-button');

  // One-word pill without KB size; size lives in the pill's tooltip, popover footer and Note info.
  await expect(pill).toHaveText('Synced');
  await expect(pill).not.toContainText(/\b(B|KB|MB)\b/);
  await expect(pill).toHaveAttribute(
    'title',
    /^Synced · \d+(\.\d)? (B|KB) · Click to work offline$/,
  );

  // Bare borderless facepile with no Share box or Copy link button at rest.
  await expect(header).not.toContainText(/Share|Copy link/i);
  await expect(header.getByRole('button')).toHaveCount(2);
  expect(await facepile.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe('0px');

  // 1 person: 1 face inside facepile at 1440 and 390.
  await expect(facepile.getByTestId('avatars')).toHaveAttribute('data-count', '1');
  await expect(facepile.getByTestId('avatar')).toHaveCount(1);
  await expect(facepile.getByTestId('avatar-more')).toHaveCount(0);
  await expect(facepile).toHaveAccessibleName('People and sharing, 1 online');

  // Switching to Suggesting puts NO Suggesting chip or label in the top bar.
  await main.getByTestId('suggest-toggle').click();
  await expect(main.getByTestId('suggest-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(header).not.toContainText(/Suggesting/i);
  await main.getByTestId('suggest-toggle').click();

  // Add 2 more people (total 3): 3 faces at 1440, 2 faces + "+1" at 390.
  const extras: BrowserContext[] = [];
  for (const [name, color] of [
    ['Ana', 1],
    ['Sam', 3],
  ] as const) {
    const ctx = await newContext();
    extras.push(ctx);
    const p = await namedPage(ctx, name, color);
    await openNote(p, id);
  }
  await expect(facepile.getByTestId('avatars')).toHaveAttribute('data-count', '3');
  await expect(facepile.getByTestId('avatar')).toHaveCount(3);
  await expect(facepile.getByTestId('avatar-more')).toHaveCount(0);
  await expect(facepile).toHaveAccessibleName('People and sharing, 3 online');

  await main.setViewportSize({ width: 390, height: 844 });
  await expect(facepile.getByTestId('avatar')).toHaveCount(2);
  await expect(facepile.getByTestId('avatar-more')).toHaveText('+1');
  await expect(pill).toHaveText('Synced');

  // Add 3 more people (total 6): 2 faces + "+4" at 390, 3 faces + "+3" at 1440.
  for (const [name, color] of [
    ['Lee', 4],
    ['Kai', 5],
    ['Mo', 6],
  ] as const) {
    const ctx = await newContext();
    extras.push(ctx);
    const p = await namedPage(ctx, name, color);
    await openNote(p, id);
  }
  await expect(facepile.getByTestId('avatars')).toHaveAttribute('data-count', '6');
  await expect(facepile.getByTestId('avatar')).toHaveCount(2);
  await expect(facepile.getByTestId('avatar-more')).toHaveText('+4');

  await main.setViewportSize({ width: 1440, height: 900 });
  await expect(facepile.getByTestId('avatar')).toHaveCount(3);
  await expect(facepile.getByTestId('avatar-more')).toHaveText('+3');
  await expect(facepile).toHaveAccessibleName('People and sharing, 6 online');

  // Note info still carries the exact Yjs size matching the pill's tooltip.
  await main.getByTestId('dock').getByRole('button', { name: 'More' }).click();
  await main.getByRole('menuitem', { name: /Note info/ }).click();
  const infoSize = await main.getByTestId('note-info-size').innerText();
  const tooltip = (await pill.getAttribute('title')) ?? '';
  expect(tooltip).toContain(infoSize);
});

test('calmer dock: icon-only pen + tooltip + badge, icon-only sparkle (no AI text), inline morph (⌘J, Esc, click-outside), consent card, reduced motion', async ({
  context,
}) => {
  const page = await withDevice(context, { mobile: true, hangLoad: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await openNote(page, freshNoteId());
  await editor(page).click();
  await page.keyboard.type('Plan');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Ship in Q3.');

  const dock = page.getByTestId('dock');
  const pen = dock.getByTestId('suggest-toggle');
  const spark = dock.getByTestId('ask-ai');
  const panelToggle = dock.getByTestId('panel-toggle');

  // Icon-only pen, panel, and sparkle: zero visible text at both 1440 and 390,
  // with Comments, Suggestions, and AI right beside pen and idle ✦ matching the neutral ink of other dock icons.
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(pen).toHaveText('');
    await expect(spark).toHaveText('');
    await expect(panelToggle).toHaveText('');
    await panelToggle.hover();
    const panelTip = dock.getByRole('tooltip');
    await expect(panelTip).toHaveText('Comments, Suggestions, and AI');
    const tipBox = (await panelTip.boundingBox())!;
    expect(tipBox.x).toBeGreaterThanOrEqual(0);
    expect(tipBox.x + tipBox.width).toBeLessThanOrEqual(width);
    await editor(page).hover();
  }
  // Even with the transient Blame chip widening the dock on a 390px phone, the tooltip stays in view.
  await dock.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Show blame' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('blame-chip')).toBeVisible();
  await panelToggle.hover();
  const blameTip = dock.getByRole('tooltip');
  await expect(blameTip).toHaveText('Comments, Suggestions, and AI');
  const blameTipBox = (await blameTip.boundingBox())!;
  expect(blameTipBox.x).toBeGreaterThanOrEqual(0);
  expect(blameTipBox.x + blameTipBox.width).toBeLessThanOrEqual(390);
  await editor(page).hover();
  await dock.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Show blame' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('blame-chip')).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  expect(
    await dock
      .getByRole('button')
      .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label'))),
  ).toEqual(['Format', 'Suggesting', 'Comments, Suggestions, and AI', 'Ask AI', 'More']);
  const [penColor, sparkColor, sparkSvgColor] = await Promise.all([
    pen.evaluate((el) => getComputedStyle(el).color),
    spark.evaluate((el) => getComputedStyle(el).color),
    spark.locator('svg').evaluate((el) => getComputedStyle(el).color),
  ]);
  expect(sparkColor).toBe(penColor);
  expect(sparkSvgColor).toBe(penColor);

  // Hovering pen shows its styled tooltip naming Suggesting + shortcut.
  await pen.hover();
  const tip = dock.getByRole('tooltip');
  await expect(tip).toContainText('Suggest edits');
  await expect(tip).toContainText(/(⌘⌥S|Ctrl\+Alt\+S)/);

  // Turning Suggesting on and typing shows the compact numeric badge on the pen + panel indicator.
  await pen.click();
  await expect(pen).toHaveAttribute('aria-pressed', 'true');
  await expect(spark).toBeDisabled();
  await editor(page).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' Now');
  await expect(dock.getByTestId('suggest-badge')).toHaveText('1');
  await expect(dock.getByTestId('panel-indicator')).toHaveAttribute('data-kind', 'suggestions');
  await expect(dock.getByTestId('panel-indicator')).toHaveText('1');
  await pen.click();
  await expect(spark).toBeEnabled();

  // Clicking ✦ morphs the dock inline; no card rises while idle.
  await editor(page).getByText('Plan').click();
  await spark.click();
  await expect(dock).toHaveAttribute('data-morphed', 'true');
  await expect(page.getByTestId('ask-panel')).toBeVisible();
  await expect(page.getByTestId('ask-input')).toBeFocused();
  await expect(page.getByTestId('ask-card')).toHaveCount(0);
  // Other dock buttons are hidden while morphed.
  await expect(pen).toHaveCount(0);

  // Esc collapses back and focuses the editor.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('ask-panel')).toHaveCount(0);
  await expect(dock).not.toHaveAttribute('data-morphed', 'true');
  await expect(editor(page)).toBeFocused();

  // ⌘J / Ctrl+J opens the morphed dock; click outside collapses it back.
  await primaryShortcut(page, 'KeyJ');
  await expect(page.getByTestId('ask-panel')).toBeVisible();
  await expect(page.getByTestId('ask-input')).toBeFocused();
  await editor(page).getByText('Plan').click();
  await expect(page.getByTestId('ask-panel')).toHaveCount(0);

  // Consent card rises cleanly above the morphed dock ONLY when download consent is needed.
  await primaryShortcut(page, 'KeyJ');
  await expect(page.getByTestId('ask-card')).toHaveCount(0);
  await page.getByTestId('ask-input').fill('Shorter');
  await page.getByTestId('ask-submit').click();
  const card = page.getByTestId('ask-card');
  await expect(card).toBeVisible();
  await expect(card.getByTestId('ask-consent')).toBeVisible();
  const cardBox = (await card.boundingBox())!;
  const dockBox = (await dock.boundingBox())!;
  expect(cardBox.y + cardBox.height).toBeLessThanOrEqual(dockBox.y);
  await page.getByTestId('ask-decline').click();
  await expect(page.getByTestId('ask-card')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Under prefers-reduced-motion, morphing starts zero animations or transitions.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await spark.click();
  await expect(page.getByTestId('ask-panel')).toBeVisible();
  const animCount = await page.evaluate(() => document.getAnimations().length);
  expect(animCount).toBe(0);
  await page.keyboard.press('Escape');
});

test('desktop side panel: Suggestions in document order, click-to-jump, real Accept/Reject via room, Decided with real #N, non-overlapping layout', async ({
  context,
  otherContext,
}) => {
  const id = freshNoteId();
  const ana = await namedPage(context, 'Ana', 1);
  const bea = await namedPage(otherContext, 'Bea', 3);
  await ana.setViewportSize({ width: 1440, height: 900 });
  await bea.setViewportSize({ width: 1440, height: 900 });
  await openNote(ana, id);
  await openNote(bea, id);

  await editor(ana).click();
  await ana.keyboard.type('Roadmap');
  await ana.keyboard.press('Enter');
  await ana.keyboard.type('First target alpha.');
  await ana.keyboard.press('Enter');
  await ana.keyboard.type('Second target beta.');
  await expect(editor(bea)).toContainText('Second target beta.');

  // Comments is the first tab by default; switching to Suggestions shows empty state with "Switch to Suggesting".
  const toggle = bea.getByTestId('panel-toggle');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const panel = bea.getByTestId('side-panel');
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute('data-side-panel', 'rail');
  await expect(panel).toHaveAttribute('aria-label', 'Comments, Suggestions, and AI');
  await toggle.hover();
  await expect(bea.getByTestId('dock').getByRole('tooltip')).toHaveText('Hide panel');
  await editor(bea).hover();
  await expect(panel.getByTestId('panel-comments-empty')).toContainText('Select text to comment');
  await panel.getByTestId('panel-tab-suggestions').click();
  await expect(panel.getByTestId('panel-suggestions-empty')).toBeVisible();
  await expect(panel.getByTestId('panel-decided-section')).toHaveCount(0);
  // No fake Twinstate placeholders anywhere in the panel.
  await expect(panel).not.toContainText(/In sync|v42|refused|taken back/i);

  // Switch to Suggesting right from the empty state button, then turn it back off.
  await panel.getByTestId('panel-start-suggesting').click();
  await expect(bea.getByTestId('suggest-toggle')).toHaveAttribute('aria-pressed', 'true');
  await bea.getByTestId('suggest-toggle').click();

  // Turn blame on too and verify desktop panel overlaps neither editor text nor blame margin.
  await bea.getByTestId('dock').getByRole('button', { name: 'More' }).click();
  await bea.getByRole('menuitemcheckbox', { name: 'Show blame' }).click();
  await bea.keyboard.press('Escape');
  await expect(bea.getByTestId('blame-name').first()).toBeVisible();
  const panelBox = (await panel.boundingBox())!;
  const editorBox = (await editor(bea).boundingBox())!;
  const blameBox = (await bea.getByTestId('blame-name').first().boundingBox())!;
  expect(editorBox.x + editorBox.width).toBeLessThanOrEqual(panelBox.x);
  expect(blameBox.x).toBeGreaterThanOrEqual(0);
  expect(blameBox.x + blameBox.width).toBeLessThanOrEqual(editorBox.x);

  // Editor stays usable while desktop panel is open.
  await editor(bea).getByText('Roadmap').click();
  await bea.keyboard.press('End');
  await bea.keyboard.type(' 2027');
  await expect(editor(ana)).toContainText('Roadmap 2027');

  // Ana creates TWO suggestions in REVERSE document order: paragraph 3 first, then paragraph 2.
  await ana.getByTestId('suggest-toggle').click();
  await editor(ana).getByText('Second target beta.').click();
  await ana.keyboard.press('End');
  await ana.keyboard.press('ArrowLeft');
  for (let i = 0; i < 4; i++) await ana.keyboard.press('Shift+ArrowLeft');
  await ana.keyboard.type('gamma');

  await editor(ana).getByText('First target alpha.').click();
  await ana.keyboard.press('End');
  await ana.keyboard.press('ArrowLeft');
  for (let i = 0; i < 5; i++) await ana.keyboard.press('Shift+ArrowLeft');
  await ana.keyboard.type('omega');

  // Bea's panel lists both in DOCUMENT order (alpha->omega FIRST, beta->gamma SECOND).
  const items = panel.getByTestId('panel-suggestion');
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText('Ana');
  await expect(items.nth(0)).toContainText('alpha');
  await expect(items.nth(0)).toContainText('omega');
  await expect(items.nth(1)).toContainText('beta');
  await expect(items.nth(1)).toContainText('gamma');

  // Clicking the second suggestion jumps caret to it and shows its inline review card cleanly.
  await items.nth(1).getByTestId('panel-suggestion-jump').click();
  await expect(bea.getByTestId('suggestion-card')).toContainText('gamma');
  // Inline review card does not overlap the open right side panel!
  const cardBox = (await bea.getByTestId('suggestion-card').boundingBox())!;
  expect(cardBox.x + cardBox.width).toBeLessThanOrEqual(panelBox.x);

  // Bea accepts the first suggestion from the side panel -> Decided updates with real room #1!
  await items.nth(0).getByTestId('panel-suggestion-accept').click();
  await expect(editor(bea)).toContainText('First target omega.');
  await expect(editor(ana)).toContainText('First target omega.');
  await expect(items).toHaveCount(1);
  await expect(panel.getByTestId('panel-decided-section')).toBeVisible();
  const decisions = panel.getByTestId('panel-decision');
  await expect(decisions).toHaveCount(1);
  await expect(decisions.first()).toContainText('You accepted Ana’s replacement');
  await expect(decisions.first().getByTestId('decision-seq')).toHaveText('#1');

  // Ana opens her side panel: she ALSO saw room commit #1! Then Ana rejects the second (#2).
  await ana.getByTestId('panel-toggle').click();
  const anaPanel = ana.getByTestId('side-panel');
  await expect(anaPanel.getByTestId('panel-decision')).toHaveCount(1);
  await expect(anaPanel.getByTestId('decision-seq').first()).toHaveText('#1');
  await anaPanel.getByTestId('panel-suggestion-reject').first().click();

  await expect(editor(bea)).toContainText('Second target beta.');
  await expect(panel.getByTestId('panel-suggestion')).toHaveCount(0);
  await expect(decisions).toHaveCount(2);
  await expect(decisions.nth(0).getByTestId('decision-seq')).toHaveText('#2');
  await expect(decisions.nth(0)).toContainText('Rejected');
  await expect(decisions.nth(1).getByTestId('decision-seq')).toHaveText('#1');

  // Keyboard tab navigation (ArrowLeft -> Comments, ArrowRight -> Suggestions -> AI) and Esc closes & returns focus.
  await panel.getByTestId('panel-tab-suggestions').focus();
  await bea.keyboard.press('ArrowLeft');
  await expect(panel.getByTestId('panel-tab-comments')).toBeFocused();
  await expect(panel.getByTestId('panel-tab-comments')).toHaveAttribute('aria-selected', 'true');
  await bea.keyboard.press('ArrowRight');
  await expect(panel.getByTestId('panel-tab-suggestions')).toBeFocused();
  await bea.keyboard.press('ArrowRight');
  await expect(panel.getByTestId('panel-tab-ai')).toBeFocused();
  await expect(panel.getByTestId('panel-tab-ai')).toHaveAttribute('aria-selected', 'true');
  await bea.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(toggle).toBeFocused();
});

test('phone (390px) bottom sheet: focus trap, inert background, blocks shortcuts, close/Esc restore focus', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openNote(page, freshNoteId());

  const toggle = page.getByTestId('panel-toggle');
  await toggle.click();
  const sheet = page.getByTestId('side-panel');
  await expect(sheet).toBeVisible();
  await expect(sheet).toHaveAttribute('data-side-panel', 'sheet');
  await expect(sheet).toHaveAttribute('role', 'dialog');
  await expect(sheet).toHaveAttribute('aria-modal', 'true');
  await expect(sheet).toHaveAttribute('aria-label', 'Comments, Suggestions, and AI');
  await expect(sheet.getByTestId('panel-tab-comments')).toBeFocused();

  // Shift+Tab from the first tab wraps inside the sheet (never reaches the obscured dock).
  await page.keyboard.press('Shift+Tab');
  await expect(sheet.getByTestId('comments-filter-resolved')).toBeFocused();

  // Tab from the last focusable button wraps back to the first tab (never reaches the note).
  await page.keyboard.press('Tab');
  await expect(sheet.getByTestId('panel-tab-comments')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(sheet.getByTestId('panel-close')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(sheet.getByTestId('comments-filter-open')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(sheet.getByTestId('comments-filter-resolved')).toBeFocused();

  // Dock/note shortcuts (⌘J / Ctrl+J, ⌘⌥S / Ctrl+Alt+S, ⌘⌥M / Ctrl+Alt+M) are blocked while modal sheet is open.
  await primaryShortcut(page, 'KeyJ');
  await expect(page.getByTestId('ask-panel')).toHaveCount(0);
  await expect(sheet).toBeVisible();
  const apple = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform));
  await page.keyboard.press(`${apple ? 'Meta' : 'Control'}+Alt+KeyS`);
  await expect(page.getByTestId('suggest-toggle')).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press(`${apple ? 'Meta' : 'Control'}+Alt+KeyM`);
  await expect(sheet.getByTestId('comment-composer')).toHaveCount(0);

  // Esc closes sheet, clears inert on the dock, and restores focus to toggle.
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(toggle).toBeFocused();

  // Close button also closes sheet and restores focus.
  await toggle.click();
  await expect(sheet).toBeVisible();
  await sheet.getByTestId('panel-close').click();
  await expect(sheet).toHaveCount(0);
  await expect(toggle).toBeFocused();
});

test('AI tab Download consent button works on pointer click with unique IDs and single assertive live region', async ({
  context,
}) => {
  const page = await withDevice(context, { mobile: true, reply: 'Short plan.' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await openNote(page, freshNoteId());
  await editor(page).click();
  await page.keyboard.type('Long verbose plan for the quarter.');

  // Open side panel AI tab alongside the morphed dock, then trigger download consent.
  await page.getByTestId('panel-toggle').click();
  const panel = page.getByTestId('side-panel');
  await panel.getByTestId('panel-tab-ai').click();
  await editor(page).getByText('Long verbose plan').click();
  await panel.getByTestId('panel-ask-ai').click();
  await page.getByTestId('ask-input').fill('Shorter');
  await page.getByTestId('ask-submit').click();

  await expect(panel.getByTestId('ask-consent')).toBeVisible();
  await expect(page.getByTestId('dock').getByTestId('ask-consent')).toBeVisible();

  // Unique IDs in DOM and only one assertive live region when both dock and panel show consent.
  const domAudit = await page.evaluate(() => {
    const ids = [...document.querySelectorAll('[id]')].map((el) => el.id);
    const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
    const assertive = document.querySelectorAll('[aria-live="assertive"]').length;
    return { dupes, assertive };
  });
  expect(domAudit.dupes).toEqual([]);
  expect(domAudit.assertive).toBe(1);

  // Pointer-clicking Download inside the AI tab must NOT collapse Ask AI before clicking;
  // it must download the model and write the AI reply into the note.
  await panel.getByTestId('ask-download').click();
  await expect(editor(page)).toContainText('Short plan.', { timeout: 15_000 });
});

test('⌘J / Ctrl+J does not call preventDefault when Ask AI cannot open (Suggesting mode)', async ({
  page,
}) => {
  await openNote(page, freshNoteId());
  await page.getByTestId('suggest-toggle').click();
  await expect(page.getByTestId('suggest-toggle')).toHaveAttribute('aria-pressed', 'true');
  const prevented = await page.evaluate(() => {
    const apple = /Mac|iPhone|iPad/.test(navigator.platform);
    const event = new KeyboardEvent('keydown', {
      key: 'j',
      code: 'KeyJ',
      metaKey: apple,
      ctrlKey: !apple,
      cancelable: true,
    });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(prevented).toBe(false);
  await expect(page.getByTestId('ask-panel')).toHaveCount(0);
});

test('AI tab shows real model, Change switches model, and shows live progress + Stop when running', async ({
  context,
}) => {
  const page = await withFakeModel(context, { hang: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await openNote(page, freshNoteId());
  await editor(page).click();
  await page.keyboard.type('Demos, lunch, hack session');

  await page.getByTestId('panel-toggle').click();
  const panel = page.getByTestId('side-panel');
  await panel.getByTestId('panel-tab-ai').click();

  const aiTab = panel.getByTestId('panel-ai-tab');
  await expect(aiTab.getByTestId('panel-ai-model')).toHaveText('Gemini Nano');
  // No fake collaborator jobs.
  await expect(aiTab).not.toContainText(/Ana asked|Writing 2 of 3|25 min ago/i);

  // Change expands the real model picker inline.
  await aiTab.getByTestId('panel-ai-change').click();
  await expect(aiTab.getByTestId('panel-ai-picker')).toBeVisible();
  await expect(aiTab.getByTestId('model-chrome-state')).toHaveText('Ready');
  await aiTab.getByTestId('panel-ai-change').click();
  await expect(aiTab.getByTestId('panel-ai-picker')).toHaveCount(0);

  // Quick Ask AI trigger opens the inline morphed dock; submitting shows live progress + Stop in AI tab.
  await editor(page).getByText('Demos').click();
  await aiTab.getByTestId('panel-ask-ai').click();
  await expect(page.getByTestId('ask-panel')).toBeVisible();
  await page.getByTestId('ask-input').fill('Make it a list');
  await page.getByTestId('ask-submit').click();

  await expect(aiTab.getByTestId('panel-ai-progress')).toContainText('jot AI is writing');
  await expect(aiTab.getByTestId('panel-ai-progress')).toContainText('Make it a list');
  await aiTab.getByTestId('panel-ai-stop').click();
  await expect(aiTab.getByTestId('panel-ai-progress')).toHaveCount(0);
});
