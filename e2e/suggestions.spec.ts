import { type BrowserContext, type Page } from '@playwright/test';

import { editor, expect, freshNoteId, openNote, test } from './helpers';
import { holdIncomingContent } from './sockets';

/**
 * Suggesting mode (D39), with two people in separate browsers: suggestions
 * made in one window reach the other with their author, either side accepts
 * or rejects them, the room lets one of two opposite decisions through, and
 * suggestions and their authors survive a reload.
 */

/** A person: their name and colour, kept in their browser before the page loads. */
async function as(context: BrowserContext, name: string, color: number): Promise<Page> {
  await context.addInitScript(
    ([n, c]) => {
      localStorage.setItem('jot:name', n);
      localStorage.setItem('jot:color', c);
    },
    [name, String(color)] as const,
  );
  return context.newPage();
}

/** ⌘⌥ on a Mac, Ctrl+Alt elsewhere (the page decides by its own platform). */
async function chord(page: Page, key: string) {
  const apple = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform));
  await page.keyboard.press(`${apple ? 'Meta' : 'Control'}+Alt+Key${key}`);
}

/** The start or the end of the note: ⌘↑ / ⌘↓ on a Mac, Ctrl+Home / Ctrl+End elsewhere. */
async function to(page: Page, where: 'start' | 'end') {
  const apple = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform));
  const key = apple
    ? `Meta+${where === 'start' ? 'ArrowUp' : 'ArrowDown'}`
    : `Control+${where === 'start' ? 'Home' : 'End'}`;
  await page.keyboard.press(key);
}

function text(page: Page) {
  return page.getByTestId('editor');
}

/** Puts the caret at the end of the note's last line. */
async function caretAtEnd(page: Page) {
  await editor(page).click();
  await to(page, 'end');
}

/** Selects the last `n` characters before the caret. */
async function selectBack(page: Page, n: number) {
  for (let i = 0; i < n; i++) {
    await page.keyboard.press('Shift+ArrowLeft');
  }
}

async function suggesting(page: Page, on: boolean) {
  const toggle = page.getByTestId('suggest-toggle');
  const mode = on ? 'suggesting' : 'editing';
  if ((await toggle.getAttribute('data-mode')) !== mode) {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute('data-mode', mode);
}

async function setUp(context: BrowserContext, otherContext: BrowserContext) {
  const id = freshNoteId();
  const ana = await as(context, 'Ana', 1);
  const bea = await as(otherContext, 'Bea', 3);
  await openNote(ana, id);
  await openNote(bea, id);
  await editor(ana).click();
  await ana.keyboard.type('Plan');
  await ana.keyboard.press('Enter');
  await ana.keyboard.type('Ship in Q3 2027.');
  await expect(text(bea)).toContainText('Ship in Q3 2027.');
  return { id, ana, bea };
}

/** Ana replaces "Q3" with "Q4" as a suggestion. */
async function suggestReplacement(ana: Page) {
  await suggesting(ana, true);
  await caretAtEnd(ana);
  // "Ship in Q3 2027." → put the caret after "Q3".
  for (let i = 0; i < ' 2027.'.length; i++) {
    await ana.keyboard.press('ArrowLeft');
  }
  await selectBack(ana, 2);
  await ana.keyboard.type('Q4');
}

test('a suggestion reaches the other window with its author, and the other side rejects it', async ({
  context,
  otherContext,
}) => {
  const { ana, bea } = await setUp(context, otherContext);
  await suggestReplacement(ana);

  // Both texts are kept, as a deletion and an insertion, in both windows.
  for (const page of [ana, bea]) {
    await expect(text(page).locator('del')).toHaveText('Q3');
    await expect(text(page).locator('ins')).toHaveText('Q4');
    await expect(page.getByTestId('suggestions-chip')).toHaveText('1 suggestion');
  }
  // Screen readers: the author and the card, at the text.
  await expect(text(bea).locator('del')).toHaveAttribute(
    'aria-description',
    'suggested deletion by Ana',
  );
  await expect(text(bea).locator('ins')).toHaveAttribute('aria-details', 'jot-suggestion-card');
  await expect(text(ana).locator('ins')).toHaveAttribute(
    'aria-description',
    'suggested insertion by You',
  );
  await expect(text(bea).locator('[data-lexical-suggestion="deletion"]')).toHaveAttribute(
    'spellcheck',
    'false',
  );

  // Bea moves into it: the card says who and what, and the live region tells it.
  await editor(bea).click();
  await to(bea, 'start');
  await chord(bea, 'N');
  const card = bea.getByTestId('suggestion-card');
  await expect(card).toContainText('Ana suggested a replacement');
  await expect(card.locator('del')).toHaveText('Q3');
  await expect(card.locator('ins')).toHaveText('Q4');
  await expect(bea.getByTestId('suggestion-live')).toContainText(
    'Ana suggested a replacement: "Q3" with "Q4"',
  );

  await card.getByTestId('suggestion-reject').click();
  for (const page of [ana, bea]) {
    await expect(text(page)).toContainText('Ship in Q3 2027.');
    await expect(text(page).locator('del, ins')).toHaveCount(0);
    await expect(page.getByTestId('suggestions-chip')).toHaveCount(0);
  }
  // The decider's page has nothing waiting: the room stored the decision.
  await expect(bea.getByTestId('status-pill')).toHaveText(/^(Synced|Saved) · /);
});

test('accepting from the keyboard, refusals, and Accept all and Reject all', async ({
  context,
  otherContext,
}) => {
  const { ana, bea } = await setUp(context, otherContext);
  await suggestReplacement(ana);
  await expect(text(bea).locator('ins')).toHaveText('Q4');

  // A new line can't be suggested: refused, said, and nothing changes.
  await ana.keyboard.press('Enter');
  await expect(ana.getByTestId('suggestion-notice')).toContainText("can't be suggested yet");
  await expect(text(ana).locator('p')).toHaveCount(2);
  // Tab at a line's start would indent: the library refuses it (its refusals
  // run before TabIndentationExtension's), and the page says why.
  await ana.keyboard.press('Home');
  await ana.keyboard.press('Tab');
  await expect(ana.getByTestId('suggestion-notice')).toContainText(
    "Formatting and indenting can't be suggested",
  );
  expect(
    await ana.evaluate(
      () =>
        (
          document.querySelector('[data-testid="editor"]') as HTMLElement & {
            __lexicalEditor: {
              getEditorState(): { toJSON(): { root: { children: { indent: number }[] } } };
            };
          }
        ).__lexicalEditor
          .getEditorState()
          .toJSON().root.children[1]!.indent,
    ),
  ).toBe(0);
  // Tab inside a line is a tab character: refused too, nothing written.
  await ana.keyboard.press('ArrowRight');
  await ana.keyboard.press('Tab');
  await expect(ana.getByTestId('suggestion-notice')).toContainText("can't be recorded");
  await expect(text(ana)).toContainText('Ship in Q3Q4 2027.');

  // Bea accepts it with the keyboard.
  await editor(bea).click();
  await to(bea, 'start');
  await chord(bea, 'N');
  await expect(bea.getByTestId('suggestion-card')).toBeVisible();
  await chord(bea, 'A');
  for (const page of [ana, bea]) {
    await expect(text(page)).toContainText('Ship in Q4 2027.');
    await expect(text(page).locator('del, ins')).toHaveCount(0);
  }
  await expect(bea.getByTestId('status-pill')).toHaveText(/^(Synced|Saved) · /);

  // Two more: a deletion of " 2027" and an insertion of "Plan" → "Plan B".
  await caretAtEnd(ana);
  await ana.keyboard.press('ArrowLeft');
  for (let i = 0; i < 5; i++) {
    await ana.keyboard.press('Backspace');
  }
  await to(ana, 'start');
  await ana.keyboard.press('End');
  await ana.keyboard.type(' B');
  await expect(bea.getByTestId('suggestions-chip')).toHaveText('2 suggestions');

  // Accept all from Bea's chip: both at once.
  await bea.getByTestId('suggestions-chip').click();
  await bea.getByTestId('accept-all').click();
  await expect(bea.getByRole('group', { name: /Accept all 2 suggestions\?/ })).toBeVisible();
  await bea.getByTestId('confirm-all').click();
  for (const page of [ana, bea]) {
    await expect(text(page)).toContainText('Plan B');
    await expect(text(page)).toContainText('Ship in Q4.');
    await expect(text(page).locator('del, ins')).toHaveCount(0);
  }

  // And Reject all: Ana suggests two deletions, Bea rejects them both.
  await caretAtEnd(ana);
  await ana.keyboard.press('Backspace');
  await to(ana, 'start');
  await ana.keyboard.press('End');
  await ana.keyboard.press('Backspace');
  await expect(bea.getByTestId('suggestions-chip')).toHaveText('2 suggestions');
  await bea.getByTestId('suggestions-chip').click();
  await bea.getByTestId('reject-all').click();
  await bea.getByTestId('confirm-all').click();
  for (const page of [ana, bea]) {
    await expect(text(page)).toContainText('Plan B');
    await expect(text(page)).toContainText('Ship in Q4.');
    await expect(page.getByTestId('suggestions-chip')).toHaveCount(0);
  }
});

test('two people deciding one suggestion differently at once: one decision wins on both', async ({
  context,
  otherContext,
}) => {
  const id = freshNoteId();
  const ana = await as(context, 'Ana', 1);
  const bea = await as(otherContext, 'Bea', 3);
  // Neither sees the other's edits while held: they decide "at once".
  const anaLink = await holdIncomingContent(ana);
  const beaLink = await holdIncomingContent(bea);
  await openNote(ana, id);
  await openNote(bea, id);
  await editor(ana).click();
  await ana.keyboard.type('Plan');
  await ana.keyboard.press('Enter');
  await ana.keyboard.type('Ship in Q3 2027.');
  await suggestReplacement(ana);
  await expect(text(bea).locator('ins')).toHaveText('Q4');

  for (const page of [ana, bea]) {
    // On the title: Ana's card covers the middle of the page.
    await editor(page).click({ position: { x: 4, y: 4 } });
    await to(page, 'start');
    await chord(page, 'N');
    await expect(page.getByTestId('suggestion-card')).toBeVisible();
  }
  anaLink.hold = true;
  beaLink.hold = true;
  // Ana accepts; Bea, who hasn't seen that, rejects.
  await ana.getByTestId('suggestion-accept').click();
  await expect(text(ana).locator('del, ins')).toHaveCount(0);
  await expect(text(bea).locator('ins')).toHaveText('Q4');
  await bea.getByTestId('suggestion-reject').click();
  // The room holds Ana's verdict: Bea's decision is denied, and commits nothing.
  await expect(bea.getByTestId('suggestion-notice')).toContainText(
    'Someone already accepted this suggestion',
  );
  await expect(text(bea).locator('ins')).toHaveText('Q4');
  anaLink.release();
  beaLink.release();

  // Never both texts deleted: Ana's decision, the same on both.
  for (const page of [ana, bea]) {
    await expect(text(page)).toContainText('Ship in Q4 2027.');
    await expect(text(page).locator('del, ins')).toHaveCount(0);
  }
});

test('two decisions sent in the same moment converge on one outcome', async ({
  context,
  otherContext,
}) => {
  const { ana, bea } = await setUp(context, otherContext);
  await suggestReplacement(ana);
  await expect(text(bea).locator('ins')).toHaveText('Q4');
  for (const page of [ana, bea]) {
    // On the title: Ana's card covers the middle of the page.
    await editor(page).click({ position: { x: 4, y: 4 } });
    await to(page, 'start');
    await chord(page, 'N');
    await expect(page.getByTestId('suggestion-card')).toBeVisible();
  }
  // Both buttons pressed from the page itself, without waiting for each other.
  await Promise.all([
    ana.evaluate(() =>
      document.querySelector<HTMLButtonElement>('[data-testid="suggestion-accept"]')?.click(),
    ),
    bea.evaluate(() =>
      document.querySelector<HTMLButtonElement>('[data-testid="suggestion-reject"]')?.click(),
    ),
  ]);
  const outcome = async (page: Page) => {
    const content = (await text(page).innerText()).replace(/\s+/g, ' ');
    return content.includes('Ship in Q4 2027.')
      ? 'accepted'
      : content.includes('Ship in Q3 2027.')
        ? 'rejected'
        : content;
  };
  await expect(text(ana).locator('del, ins')).toHaveCount(0);
  await expect(text(bea).locator('del, ins')).toHaveCount(0);
  await expect.poll(() => outcome(ana)).toMatch(/^(accepted|rejected)$/);
  await expect.poll(() => outcome(bea)).toBe(await outcome(ana));
});

test("a decision clears every page's undo history: nothing before it comes back", async ({
  context,
  otherContext,
}) => {
  const { ana, bea } = await setUp(context, otherContext);
  // Bea typed something of her own first (on her undo stack), in the title.
  await editor(bea).click({ position: { x: 4, y: 4 } });
  await to(bea, 'start');
  await bea.keyboard.press('End');
  await bea.keyboard.type(' Bea');
  await expect(text(ana)).toContainText('Plan Bea');
  await suggestReplacement(ana);
  await expect(text(bea).locator('ins')).toHaveText('Q4');
  await to(bea, 'start');
  await chord(bea, 'N');
  await bea.getByTestId('suggestion-accept').click();
  for (const page of [ana, bea]) {
    await expect(text(page)).toContainText('Plan Bea');
    await expect(text(page)).toContainText('Ship in Q4 2027.');
  }
  // A decision clears the undo history on every page: Bea's undo changes
  // nothing that came before it, Ana's neither.
  for (const page of [bea, ana]) {
    await editor(page).click({ position: { x: 4, y: 4 } });
    await page.keyboard.press('ControlOrMeta+z');
    await page.keyboard.press('ControlOrMeta+z');
  }
  await bea.waitForTimeout(300);
  for (const page of [ana, bea]) {
    await expect(text(page)).toContainText('Plan Bea');
    await expect(text(page)).toContainText('Ship in Q4 2027.');
    await expect(text(page).locator('del, ins')).toHaveCount(0);
    await expect(page.getByTestId('suggestions-chip')).toHaveCount(0);
  }
  // What she types after it undoes as usual.
  await to(bea, 'start');
  await bea.keyboard.press('End');
  await bea.keyboard.type('!');
  await expect(text(ana)).toContainText('Plan Bea!');
  await bea.waitForTimeout(600);
  await bea.keyboard.press('ControlOrMeta+z');
  await expect(text(ana)).not.toContainText('Plan Bea!');
  await expect(text(ana)).toContainText('Plan Bea');
});

test('the review card never covers the lines after the suggestion, wide or on a phone', async ({
  context,
  otherContext,
}) => {
  const { ana, bea } = await setUp(context, otherContext);
  // Two more lines after the suggestion's.
  await to(ana, 'end');
  await ana.keyboard.press('Enter');
  await ana.keyboard.type('A line right after it, which must stay clickable.');
  await ana.keyboard.press('Enter');
  await ana.keyboard.type('And one more.');
  await expect(text(bea)).toContainText('And one more.');
  // The suggestion in the second line, "Ship in Q3 2027.", with two after it.
  await suggesting(ana, true);
  await to(ana, 'start');
  await ana.keyboard.press('ArrowDown');
  await ana.keyboard.press('End');
  for (let i = 0; i < ' 2027.'.length; i++) {
    await ana.keyboard.press('ArrowLeft');
  }
  await selectBack(ana, 2);
  await ana.keyboard.type('Q4');
  await expect(text(bea).locator('ins')).toHaveText('Q4');

  const overlaps = (a: { x: number; y: number; width: number; height: number }, b: typeof a) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
  // Wide, the card sits beside the text. On a phone the line is near the top,
  // with no room above: the card lets presses through to the text below.
  for (const [width, height, placement] of [
    [1280, 720, 'beside'],
    [390, 844, 'over'],
  ] as const) {
    await bea.setViewportSize({ width, height });
    await editor(bea).click({ position: { x: 4, y: 4 } });
    await to(bea, 'start');
    await chord(bea, 'N');
    const card = bea.getByTestId('suggestion-card');
    await expect(card).toHaveAttribute('data-placement', placement);
    const box = (await card.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    if (placement === 'beside') {
      for (const line of await text(bea).locator('p').all()) {
        expect(overlaps(box, (await line.boundingBox())!)).toBe(false);
      }
    }
    // The next line takes a click while the card shows.
    await text(bea).getByText('right after it').click();
    await expect
      .poll(() => bea.evaluate(() => getSelection()?.anchorNode?.textContent ?? ''))
      .toContain('right after it');
  }
});

test("the author's undo after her replacement was accepted never deletes both texts", async ({
  context,
  otherContext,
}) => {
  const { ana, bea } = await setUp(context, otherContext);
  await ana.waitForTimeout(700);
  await suggestReplacement(ana);
  await expect(text(bea).locator('ins')).toHaveText('Q4');
  await editor(bea).click({ position: { x: 4, y: 4 } });
  await to(bea, 'start');
  await chord(bea, 'N');
  await bea.getByTestId('suggestion-accept').click();
  for (const page of [ana, bea]) {
    await expect(text(page)).toContainText('Ship in Q4 2027.');
  }
  // Ana undoes, more than once: her suggestion is decided, its text stays.
  await editor(ana).click({ position: { x: 4, y: 4 } });
  for (let i = 0; i < 3; i++) {
    await ana.keyboard.press('ControlOrMeta+z');
    await ana.waitForTimeout(150);
  }
  for (const page of [ana, bea]) {
    await expect(text(page)).not.toContainText('Ship in  2027.');
    await expect(text(page)).toContainText('Q4');
    await expect(text(page).locator('del, ins')).toHaveCount(0);
  }
});

test('overlapping decisions apply in room order: an insertion and a deletion over one word', async ({
  context,
  otherContext,
}) => {
  const id = freshNoteId();
  const ana = await as(context, 'Ana', 1);
  const bea = await as(otherContext, 'Bea', 3);
  const beaLink = await holdIncomingContent(bea);
  await openNote(ana, id);
  await openNote(bea, id);
  await editor(ana).click();
  await ana.keyboard.type('Plan');
  await ana.keyboard.press('Enter');
  await ana.keyboard.type('A plan.');
  // Ana suggests " new" after "A"; Bea suggests deleting that "new".
  await suggesting(ana, true);
  await to(ana, 'end');
  for (let i = 0; i < ' plan.'.length; i++) {
    await ana.keyboard.press('ArrowLeft');
  }
  await ana.keyboard.type(' new');
  await expect(text(bea).locator('ins')).toHaveText(' new');
  await suggesting(bea, true);
  await editor(bea).click({ position: { x: 4, y: 4 } });
  await to(bea, 'end');
  for (let i = 0; i < ' plan.'.length; i++) {
    await bea.keyboard.press('ArrowLeft');
  }
  await selectBack(bea, 3);
  await bea.keyboard.press('Backspace');
  await expect(text(ana).locator('del')).toHaveText('new');
  beaLink.hold = true;
  await suggesting(ana, false);
  await editor(ana).click({ position: { x: 4, y: 4 } });
  await to(ana, 'start');
  await chord(ana, 'N');
  await ana.getByRole('button', { name: /Accept your suggested insertion/ }).click();
  await expect(text(ana).locator('ins')).toHaveCount(0);
  await suggesting(bea, false);
  await editor(bea).click({ position: { x: 4, y: 4 } });
  await to(bea, 'start');
  // Ana's insertion (" new") is the first stop, Bea's deletion ("new") the next.
  const beaAccept = bea.getByRole('button', { name: /Accept your suggested deletion/ });
  for (let i = 0; i < 3 && (await beaAccept.count()) === 0; i++) {
    await chord(bea, 'N');
    await bea.waitForTimeout(150);
  }
  await beaAccept.click();
  // Bea's decision was computed without Ana's: stale until her copy holds it.
  await bea.waitForTimeout(800);
  await expect(text(bea).locator('del')).toHaveText('new');
  await expect(text(bea).locator('ins')).toHaveCount(1);
  beaLink.release();
  // In order: the insertion accepted, then the deletion over it: the word goes.
  for (const page of [ana, bea]) {
    await expect(text(page)).toContainText('A  plan.');
    await expect(text(page).locator('del, ins')).toHaveCount(0);
  }
});

test('a to-do box is refused while suggesting, and AltGr typing never triggers a shortcut', async ({
  page,
}) => {
  await openNote(page, freshNoteId());
  await editor(page).click();
  await page.keyboard.type('Plan');
  await page.keyboard.press('Enter');
  await page.keyboard.type('[] Book a room');
  const item = editor(page).locator('li').first();
  await expect(item).toHaveAttribute('aria-checked', 'false');
  await suggesting(page, true);
  const box = (await item.boundingBox())!;
  await page.mouse.click(box.x + 8, box.y + box.height / 2);
  await expect(page.getByTestId('suggestion-notice')).toContainText(
    "Checking a to-do can't be suggested",
  );
  await expect(item).toHaveAttribute('aria-checked', 'false');
  // A press on the line's text places the caret there, as ever.
  await item.getByText('Book a room').click({ position: { x: 30, y: 6 } });
  await page.keyboard.type('X');
  await expect(item.locator('ins')).toHaveText('X');
  // AltGr reaches the page as Ctrl+Alt on Windows: never a shortcut.
  const before = await page.getByTestId('suggest-toggle').getAttribute('data-mode');
  await page.evaluate(() => {
    for (const code of ['KeyS', 'KeyA', 'KeyN']) {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          code,
          key: code === 'KeyS' ? 'ś' : code === 'KeyA' ? 'ą' : 'ń',
          ctrlKey: true,
          altKey: true,
          metaKey: /Mac/.test(navigator.platform),
          modifierAltGraph: true,
          bubbles: true,
        } as KeyboardEventInit),
      );
    }
  });
  await expect(page.getByTestId('suggest-toggle')).toHaveAttribute('data-mode', before!);
});

test('editing inside a code block is refused while suggesting, and the code stays as it was', async ({
  page,
}) => {
  await openNote(page, freshNoteId());
  await editor(page).click();
  await page.keyboard.type('Plan');
  await page.keyboard.press('Enter');
  await page.keyboard.type('``` ');
  await page.keyboard.type('const total = 1;');
  const code = editor(page).locator('code').first();
  await expect(code).toHaveText('const total = 1;');
  await suggesting(page, true);
  await code.click();
  // Inside a highlighted token ("to|tal"): refused, the code unchanged.
  await page.keyboard.press('Home');
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('ArrowRight');
  }
  await page.keyboard.type('0');
  await expect(page.getByTestId('suggestion-notice')).toContainText(
    "Text inside code can't be suggested yet",
  );
  await page.keyboard.press('Backspace');
  await expect(page.getByTestId('suggestion-notice')).toContainText(
    "Text inside code can't be suggested yet",
  );
  await expect(code).toHaveText('const total = 1;');
  await expect(editor(page).locator('del, ins')).toHaveCount(0);
  await expect(page.getByTestId('suggestions-chip')).toHaveCount(0);
});

test('suggestions, their authors and the mode survive a reload', async ({
  context,
  otherContext,
}) => {
  const { ana, bea } = await setUp(context, otherContext);
  await suggestReplacement(ana);
  await expect(text(bea).locator('ins')).toHaveText('Q4');
  await expect(ana.getByTestId('status-pill')).toHaveText(/^Saved · /);

  await ana.reload();
  await bea.reload();
  await expect(ana.getByTestId('status-pill')).toHaveText(/^(Synced|Saved) · /);
  await expect(bea.getByTestId('status-pill')).toHaveText(/^(Synced|Saved) · /);
  await expect(ana.getByTestId('suggest-toggle')).toHaveAttribute('data-mode', 'suggesting');
  await expect(bea.getByTestId('suggest-toggle')).toHaveAttribute('data-mode', 'editing');
  for (const page of [ana, bea]) {
    await expect(text(page).locator('del')).toHaveText('Q3');
    await expect(text(page).locator('ins')).toHaveText('Q4');
  }
  await expect(text(bea).locator('del')).toHaveAttribute(
    'aria-description',
    'suggested deletion by Ana',
  );
  // Ana's own suggestion is still hers after the reload: typing next to it joins it.
  await editor(ana).click();
  await to(ana, 'end');
  for (let i = 0; i < ' 2027.'.length; i++) {
    await ana.keyboard.press('ArrowLeft');
  }
  await ana.keyboard.type('b');
  await expect(text(bea).locator('ins')).toHaveText('Q4b');
  await expect(bea.getByTestId('suggestions-chip')).toHaveText('1 suggestion');
});

test('Aa and Ask AI wait for Editing, and the mode switches from the keyboard', async ({
  page,
}) => {
  await openNote(page, freshNoteId());
  await editor(page).click();
  await page.keyboard.type('Hello');
  // A toggle named by its word, pressed while suggesting.
  const toggle = page.getByRole('button', { name: 'Suggesting', exact: true });
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await chord(page, 'S');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(toggle).toHaveAttribute('data-mode', 'suggesting');
  await expect(page.getByTestId('dock').getByRole('button', { name: 'Format' })).toBeDisabled();
  await expect(page.getByTestId('ask-ai')).toBeDisabled();
  // Markdown shortcuts are off: "# " stays text.
  await to(page, 'start');
  await page.keyboard.type('# ');
  await expect(editor(page).locator('h1, h2')).toHaveCount(0);
  await chord(page, 'S');
  await expect(toggle).toHaveAttribute('data-mode', 'editing');
  await expect(page.getByTestId('dock').getByRole('button', { name: 'Format' })).toBeEnabled();
});
