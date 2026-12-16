import type { Page } from '@playwright/test';

import { modelLog, recordedSubmits, recordSubmits, withFakeModel } from './fakes';
import { editor, expect, freshNoteId, openNote, test } from './helpers';

async function writeTwoLines(page: Page) {
  await editor(page).click();
  await page.keyboard.type('Plan');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Demos, lunch, hack session');
}

function askButton(page: Page) {
  return page.getByTestId('dock').getByTestId('ask-ai');
}

test('jot AI rewrites the current block as its own peer, attributed to it in blame', async ({
  context,
  otherContext,
}) => {
  const id = freshNoteId();
  const page = await withFakeModel(context, { reply: '- Roadmap\n- Team lunch\n- Hacking' });
  await openNote(page, id);
  const other = await otherContext.newPage();
  await openNote(other, id);
  await writeTwoLines(page);
  await expect(editor(other)).toContainText('Demos, lunch, hack session');

  // Opening the field and typing sends nothing; no card rises while idle.
  await askButton(page).click();
  const panel = page.getByTestId('ask-panel');
  await expect(panel.getByTestId('ask-card')).toHaveCount(0);
  await expect(panel.getByTestId('ask-input')).toHaveAttribute(
    'placeholder',
    /Ask jot AI to change this block · Gemini Nano/,
  );
  // The target is tinted while the field is open.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const highlight = CSS.highlights.get('jot-ai-target');
        return highlight ? [...highlight].map((range) => String(range)).join('') : null;
      }),
    )
    .toBe('Demos, lunch, hack session');
  await panel.getByTestId('ask-input').fill('Make it a list');
  await expect(panel.getByTestId('ask-input')).toHaveValue('Make it a list');
  expect(await modelLog(page)).toMatchObject({ create: 0, prompts: [] });

  await panel.getByTestId('ask-submit').click();
  await expect(editor(page).locator('li')).toHaveText(['Roadmap', 'Team lunch', 'Hacking']);
  await expect(panel).toHaveCount(0);
  const log = await modelLog(page);
  expect(log.create).toBe(1);
  expect(log.prompts).toHaveLength(1);
  expect(log.prompts[0]).toContain('Instruction: Make it a list');
  expect(log.prompts[0]).toContain('Demos, lunch, hack session');
  expect(log.prompts[0]).not.toContain('Plan');
  await expect(editor(page)).toContainText('Plan');
  await expect(page.evaluate(() => CSS.highlights.has('jot-ai-target'))).resolves.toBe(false);

  // jot AI is a peer: its violet caret shows here and in the other window,
  // which gets the edit through the relay.
  await expect(page.getByTestId('remote-caret').filter({ hasText: 'jot AI' })).toHaveCount(1);
  await expect(editor(other).locator('li')).toHaveText(['Roadmap', 'Team lunch', 'Hacking']);
  await expect(other.getByTestId('remote-caret').filter({ hasText: 'jot AI' })).toHaveCount(1);

  // Blame names jot AI for the list, asked by this person. (The binding keeps
  // characters a rewrite leaves as they were, so blame credits jot AI with
  // what it changed; this reply shares nothing with the line it replaced.)
  await page.getByTestId('dock').getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Show blame' }).click();
  await page.keyboard.press('Escape');
  await page.getByTestId('blame-chip').click();
  await expect(
    page.getByTestId('blame-legend').getByTestId('blame-person').getByTestId('person-name'),
  ).toHaveText(['jot AI', 'You']);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('blame-name')).toHaveText(['You', 'jot AI']);
  await expect
    .poll(() =>
      page.evaluate(() =>
        [...CSS.highlights.entries()]
          .filter(([name]) => name.startsWith('jot-blame-'))
          .map(([, highlight]) =>
            [...highlight]
              .map((range) => {
                // Blame paints StaticRanges; read each one through a live Range.
                const live = document.createRange();
                live.setStart(range.startContainer, range.startOffset);
                live.setEnd(range.endContainer, range.endOffset);
                return live.toString();
              })
              .join('|'),
          )
          .sort(),
      ),
    )
    .toEqual(['Plan', 'Roadmap|Team lunch|Hacking']);
  const box = await editor(page).getByText('Team lunch').boundingBox();
  await page.mouse.move(box!.x + 10, box!.y + box!.height / 2);
  await expect(page.getByTestId('blame-card')).toContainText('jot AI');
  await expect(page.getByTestId('blame-card')).toContainText('asked by You');
});

test("asking on someone else's note before typing still names the asker", async ({
  context,
  otherContext,
}) => {
  const id = freshNoteId();
  await context.addInitScript(() => localStorage.setItem('jot:name', 'Gerard'));
  const gerard = await context.newPage();
  await otherContext.addInitScript(() => localStorage.setItem('jot:name', 'Ana'));
  const ana = await withFakeModel(otherContext, { reply: 'Roadmap, team lunch, hacking' });
  await openNote(gerard, id);
  await writeTwoLines(gerard);
  await openNote(ana, id);
  await expect(editor(ana)).toContainText('Demos, lunch, hack session');

  // Ana only clicks into the line and asks: she has typed nothing.
  await editor(ana).getByText('Demos, lunch, hack session').click();
  await askButton(ana).click();
  await ana.getByTestId('ask-input').fill('Rename the items');
  await ana.getByTestId('ask-submit').click();
  await expect(editor(ana)).toContainText('Roadmap, team lunch, hacking');
  await expect(editor(gerard)).toContainText('Roadmap, team lunch, hacking');

  for (const [page, names, asker] of [
    [ana, ['Gerard', 'jot AI'], 'You'],
    [gerard, ['You', 'jot AI'], 'Ana'],
  ] as const) {
    await page.getByTestId('dock').getByRole('button', { name: 'More' }).click();
    await page.getByRole('menuitemcheckbox', { name: 'Show blame' }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('blame-name')).toHaveText([...names]);
    const box = await editor(page).getByText('Roadmap, team lunch, hacking').boundingBox();
    await page.mouse.move(box!.x + 10, box!.y + box!.height / 2);
    await expect(page.getByTestId('blame-card')).toContainText(`asked by ${asker}`);
  }
});

test('the target tint goes when a request settles after the field closed', async ({ context }) => {
  const page = await withFakeModel(context, { hang: true });
  await openNote(page, freshNoteId());
  await writeTwoLines(page);
  const tinted = () => page.evaluate(() => CSS.highlights.has('jot-ai-target'));

  await askButton(page).click();
  await page.getByTestId('ask-input').fill('Make it a list');
  await page.getByTestId('ask-submit').click();
  await expect(page.getByTestId('ask-stop')).toBeVisible();
  // Closing the field leaves the request running on its blocks with the live card above the dock.
  await editor(page).getByText('Plan').click();
  await expect(page.getByTestId('ask-panel')).toHaveCount(0);
  await expect(askButton(page)).toHaveAttribute('data-busy', 'true');
  await expect(page.getByTestId('ask-live')).toContainText('jot AI is writing');
  expect(await tinted()).toBe(true);
  await page.keyboard.press('Escape');
  await expect(askButton(page)).not.toHaveAttribute('data-busy', 'true');
  await expect(page.getByTestId('ask-live')).toHaveCount(0);
  await expect.poll(tinted).toBe(false);
});

test('the target tint goes when a closed request fails', async ({ context }) => {
  const page = await withFakeModel(context, { fail: true });
  await openNote(page, freshNoteId());
  await writeTwoLines(page);
  await askButton(page).click();
  await page.getByTestId('ask-input').fill('Make it a list');
  await page.getByTestId('ask-submit').click();
  await editor(page).getByText('Plan').click();
  await expect(page.getByTestId('ask-panel')).toHaveCount(0);
  await expect(askButton(page)).not.toHaveAttribute('data-busy', 'true');
  await expect.poll(() => page.evaluate(() => CSS.highlights.has('jot-ai-target'))).toBe(false);
  await expect(editor(page)).toContainText('Demos, lunch, hack session');
});

test('without the built-in model or WebGPU, Ask AI only explains why', async ({ page }) => {
  // Playwright's Chromium has a LanguageModel of its own: take it away, and WebGPU too.
  await page.addInitScript(() => {
    delete (window as { LanguageModel?: unknown }).LanguageModel;
    Object.defineProperty(Navigator.prototype, 'gpu', { configurable: true, get: () => undefined });
  });
  await openNote(page, freshNoteId());
  await askButton(page).click();
  await expect(page.getByTestId('ask-unavailable')).toHaveText(
    "Ask AI runs a model on this device, and this browser can't: it has no WebGPU and no built-in AI. Try a recent Chrome, Edge or Safari.",
  );
  await expect(page.getByTestId('ask-input')).toHaveCount(0);
  await expect(page.getByTestId('ask-submit')).toHaveCount(0);
});

test("an unavailable model says the same, and isn't created", async ({ context }) => {
  const page = await withFakeModel(context, { availability: 'unavailable' });
  await openNote(page, freshNoteId());
  await askButton(page).click();
  await expect(page.getByTestId('ask-unavailable')).toContainText('no WebGPU and no built-in AI');
  expect(await modelLog(page)).toMatchObject({ create: 0, prompts: [] });
});

test('Esc cancels a running request and nothing is written', async ({ context }) => {
  const page = await withFakeModel(context, { hang: true });
  await openNote(page, freshNoteId());
  await writeTwoLines(page);
  await askButton(page).click();
  await page.getByTestId('ask-input').fill('Make it a list');
  await page.getByTestId('ask-input').press('Enter');
  await expect(page.getByTestId('ask-meta')).toHaveText('jot AI is writing… Esc to cancel');
  await expect(page.getByTestId('ask-stop')).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('ask-panel')).toHaveCount(0);
  await expect(askButton(page)).not.toHaveAttribute('data-busy', 'true');
  await expect.poll(async () => (await modelLog(page)).aborted).toBe(1);
  await expect(editor(page).locator('li')).toHaveCount(0);
  await expect(editor(page)).toContainText('Demos, lunch, hack session');
});

for (const activation of ['pointer', 'Enter', 'Space'] as const) {
  test(`Stop (${activation}) cancels without resubmitting or overwriting the note`, async ({
    context,
    otherContext,
  }) => {
    const id = freshNoteId();
    const page = await withFakeModel(context, {
      hang: 'first',
      reply: '- Rewritten bullet',
    });
    await recordSubmits(page);
    await openNote(page, id);
    const other = await otherContext.newPage();
    await openNote(other, id);
    await writeTwoLines(page);
    await expect(editor(other)).toContainText('Demos, lunch, hack session');

    await askButton(page).click();
    await page.getByTestId('ask-input').fill('Make it a list');
    await page.getByTestId('ask-submit').click();
    await expect.poll(async () => (await modelLog(page)).prompts.length).toBe(1);
    const stop = page.getByTestId('ask-stop');
    await expect(stop).toBeVisible();

    if (activation === 'pointer') {
      await stop.click();
    } else {
      await stop.focus();
      await page.keyboard.press(activation);
    }

    await expect.poll(async () => (await modelLog(page)).aborted).toBe(1);
    await expect(page.getByTestId('ask-submit')).toBeVisible();
    // Focus stays in the open field so editing, re-asking or Esc works cleanly.
    await expect(page.getByTestId('ask-input')).toBeFocused();
    await expect(page.getByTestId('ask-input')).toHaveValue('Make it a list');
    expect(await recordedSubmits(page)).toEqual(['ask-submit']);
    expect(await modelLog(page)).toMatchObject({ create: 1, aborted: 1 });
    expect((await modelLog(page)).prompts).toHaveLength(1);
    await expect(editor(page).locator('li')).toHaveCount(0);
    await expect(editor(page)).toContainText('Demos, lunch, hack session');
    await expect(editor(other).locator('li')).toHaveCount(0);
    await expect(editor(other)).toContainText('Demos, lunch, hack session');

    if (activation === 'pointer') {
      // Asking deliberately right after Stop still works normally.
      await page.getByTestId('ask-submit').click();
      await expect(editor(page).locator('li')).toHaveText(['Rewritten bullet']);
      await expect(editor(other).locator('li')).toHaveText(['Rewritten bullet']);
      expect((await modelLog(page)).prompts).toHaveLength(2);
    } else {
      // Pressing Esc after keyboard Stop closes the panel and returns focus to the note.
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('ask-panel')).toHaveCount(0);
      await expect(editor(page)).toBeFocused();
    }
  });
}

test('holding Enter on Stop does not auto-repeat into a second Ask', async ({ context }) => {
  const page = await withFakeModel(context, {
    hang: 'first',
    reply: '- Rewritten bullet',
  });
  await recordSubmits(page);
  await openNote(page, freshNoteId());
  await writeTwoLines(page);

  await askButton(page).click();
  await page.getByTestId('ask-input').fill('Make it a list');
  await page.getByTestId('ask-submit').click();
  await expect.poll(async () => (await modelLog(page)).prompts.length).toBe(1);
  const stop = page.getByTestId('ask-stop');
  await expect(stop).toBeVisible();

  await stop.focus();
  await page.keyboard.down('Enter');
  await expect.poll(async () => (await modelLog(page)).aborted).toBe(1);
  // A second keydown while Enter is held carries repeat: true.
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');

  await expect(page.getByTestId('ask-input')).toBeFocused();
  await expect(page.getByTestId('ask-input')).toHaveValue('Make it a list');
  expect(await recordedSubmits(page)).toEqual(['ask-submit']);
  expect(await modelLog(page)).toMatchObject({ create: 1, aborted: 1 });
  expect((await modelLog(page)).prompts).toHaveLength(1);
  await expect(editor(page).locator('li')).toHaveCount(0);
  await expect(editor(page)).toContainText('Demos, lunch, hack session');

  // A fresh deliberate Enter press in the field still submits.
  await page.keyboard.press('Enter');
  await expect(editor(page).locator('li')).toHaveText(['Rewritten bullet']);
  expect((await modelLog(page)).prompts).toHaveLength(2);
});

test('clicking Ask keeps focus in the panel so Esc and writes return focus to the note', async ({
  context,
}) => {
  const page = await withFakeModel(context, {
    hang: 'first',
    reply: '- Rewritten bullet',
  });
  await openNote(page, freshNoteId());
  await writeTwoLines(page);

  // Mouse click on Ask -> focus stays on Stop -> Esc returns focus to the note.
  await askButton(page).click();
  await page.getByTestId('ask-input').fill('Make it a list');
  await page.getByTestId('ask-submit').click();
  await expect(page.getByTestId('ask-stop')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('ask-panel')).toHaveCount(0);
  await expect(editor(page)).toBeFocused();

  // Mouse click on Ask -> jot AI writes -> panel closes and returns focus to the note.
  await askButton(page).click();
  await page.getByTestId('ask-input').fill('Make it a list');
  await page.getByTestId('ask-submit').click();
  await expect(editor(page).locator('li')).toHaveText(['Rewritten bullet']);
  await expect(page.getByTestId('ask-panel')).toHaveCount(0);
  await expect(editor(page)).toBeFocused();
});

test('a new note downloads the model on the first Ask, with progress', async ({ context }) => {
  const page = await withFakeModel(context, {
    availability: 'downloadable',
    reply: '## Lunch spots',
  });
  await page.goto('/new');
  await expect(page).toHaveURL(/\/n\/[\w-]{22}$/);
  await expect(page.getByTestId('status-pill')).toContainText('Synced', { timeout: 15_000 });
  await editor(page).click();
  await askButton(page).click();
  await expect(page.getByTestId('ask-card')).toHaveCount(0);
  await expect(page.getByTestId('ask-input')).toHaveAttribute(
    'placeholder',
    /Ask jot AI to write here · Gemini Nano/,
  );
  await page.getByTestId('ask-input').fill('A heading for lunch');
  await page.getByTestId('ask-submit').click();
  await expect(page.getByTestId('ask-meta')).toContainText('Downloading Gemini Nano');
  await expect(editor(page).locator('h2')).toHaveText('Lunch spots');
});
