import { RICH_NOTE } from './content';
import { withDevice } from '../fakes';
import {
  GERARD,
  ANA,
  chrome,
  dock,
  editor,
  expect,
  freshNoteId,
  holdTimers,
  openMore,
  openNote,
  pageFor,
  rest,
  setNoteContent,
  settle,
  shoot,
  shootElement,
  test,
  asPerson,
} from './setup';

/** A note page: empty, rich, and its dock, menus and panels. */

test('an empty note', async ({ context }) => {
  const page = await pageFor(context, GERARD);
  await openNote(page, freshNoteId());
  await rest(page);
  await shoot(page, 'note-empty');
});

test('a note with rich content', async ({ context }) => {
  const page = await pageFor(context, GERARD);
  await openNote(page, freshNoteId());
  await setNoteContent(page, RICH_NOTE);
  await expect(editor(page).locator('table')).toBeVisible();
  await expect(page.getByTestId('status-pill')).toHaveText('Saved');
  await page.evaluate(() => window.scrollTo(0, 0));
  await rest(page);
  await shoot(page, 'note-rich', { fullPage: true });
});

test('a highlighted code block and its language picker', async ({ context }) => {
  const page = await pageFor(context, GERARD);
  await openNote(page, freshNoteId());
  await editor(page).click();
  await page.keyboard.type('Snippets');
  await page.keyboard.press('Enter');
  await page.keyboard.type('```ts ');
  // The first code block fetches the highlighter (D35); type once it is in.
  const code = editor(page).locator('code.jot-codeblock');
  await expect(code).toHaveAttribute('data-gutter', '1');
  // Enter keeps the line's indent, so the closing brace takes it back.
  for (const keys of [
    '// Greets a reader',
    'Enter',
    'function greet(name: string) {',
    'Enter',
    '  return `Hello, ${name}!`;',
    'Enter',
    'Backspace',
    'Backspace',
    '}',
    'Enter',
    'const count = 42;',
  ]) {
    if (keys === 'Enter' || keys === 'Backspace') {
      await page.keyboard.press(keys);
    } else {
      await page.keyboard.type(keys);
    }
  }
  await expect(code).toHaveText(
    '// Greets a reader\nfunction greet(name: string) {\n  return `Hello, ${name}!`;\n}\nconst count = 42;',
    { useInnerText: true },
  );
  await expect(code.locator('.jot-token-number')).toHaveText(['42']);
  await expect(page.getByRole('combobox', { name: 'Code language' })).toHaveValue('typescript');
  await rest(page);
  await shoot(page, 'note-code');
});

test('the dock, and its Aa and ⋯ menus', async ({ context }) => {
  const page = await pageFor(context, GERARD);
  await openNote(page, freshNoteId());
  await editor(page).click();
  await page.keyboard.type('Plain words');
  await page.keyboard.press('Shift+Home');
  await rest(page);
  await shootElement(dock(page), 'note-dock');

  await dock(page).getByRole('button', { name: 'Format' }).click();
  await expect(page.getByRole('menu', { name: 'Format' })).toBeVisible();
  await rest(page);
  await shoot(page, 'note-menu-format');
  await page.keyboard.press('Escape');

  await openMore(page);
  await rest(page);
  await shoot(page, 'note-menu-more');
});

test('Note info', async ({ context, otherContext }) => {
  const id = freshNoteId();
  const page = await pageFor(context, GERARD);
  const ana = await pageFor(otherContext, ANA);
  await openNote(page, id);
  await openNote(ana, id);
  await editor(page).click();
  await page.keyboard.type('Some text to weigh');
  await expect(editor(ana)).toHaveText('Some text to weigh');
  await expect(page.getByTestId('avatars')).toHaveAttribute('data-count', '2');
  const more = await openMore(page);
  await more.getByRole('menuitem', { name: /Note info/ }).click();
  await expect(page.getByTestId('note-info')).toBeVisible();
  await rest(page);
  await shoot(page, 'note-info');
});

test('Local copies', async ({ context }) => {
  // A note with an edit kept on this device: Work offline in another tab.
  const other = await pageFor(context, GERARD);
  await openNote(other, freshNoteId());
  await other.getByTestId('status-pill').click();
  await editor(other).click();
  await other.keyboard.insertText('Written offline');
  await expect(other.getByTestId('status-pill')).toHaveText('Offline');

  const page = await context.newPage();
  await openNote(page, freshNoteId());
  // This note's own seed is kept until the server has held it a few seconds.
  await page.waitForTimeout(4000);
  const more = await openMore(page);
  await expect(more.getByTestId('local-copies-item')).toContainText('1 note');
  await more.getByTestId('local-copies-item').click();
  await expect(page.getByTestId('local-copies-count')).toHaveText(
    '1 note has unsynced edits on this device.',
  );
  await rest(page);
  await shoot(page, 'note-local-copies');
});

test('the AI model setting', async ({ context }) => {
  await asPerson(context, GERARD);
  const page = await withDevice(context, {});
  await openNote(page, freshNoteId());
  await openMore(page);
  await page.getByTestId('ai-model-item').click();
  const panel = page.getByTestId('model-panel');
  await expect(panel.getByTestId('model-small-state')).toHaveText(/Needs download/);
  await rest(page);
  await shoot(page, 'note-ai-model');
});

test('Link copied chip, after ⌘⇧C', async ({ context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await pageFor(context, GERARD);
  await openNote(page, freshNoteId());
  // Settle first (the size, the fonts): "Link copied" lasts only 1.8 s.
  await settle(page);
  await rest(page);
  // Hold the page's timers so the confirmation is still up at the capture.
  await holdTimers(page);
  await page.keyboard.press('ControlOrMeta+Shift+C');
  const copied = chrome(page).getByTestId('link-copied-chip');
  await expect(copied).toHaveText('Link copied');
  await expect(chrome(page)).toHaveScreenshot('note-share-copied.png');
  await expect(copied).toBeVisible();
  // The held timer is the confirmation's own: once it runs, the chip disappears.
  await page.clock.runFor(2000);
  await expect(copied).toHaveCount(0);
});

test('People and sharing popover', async ({ context, otherContext }) => {
  const id = freshNoteId();
  const page = await pageFor(context, GERARD);
  const ana = await pageFor(otherContext, ANA);
  await openNote(page, id);
  await openNote(ana, id);
  await editor(page).click();
  await page.keyboard.type('Team notes');
  await expect(editor(ana)).toHaveText('Team notes');
  await editor(ana).click();
  await expect(page.getByTestId('avatars')).toHaveAttribute('data-count', '2');
  await expect(page.getByTestId('remote-caret')).toHaveCount(1);
  await page.getByTestId('facepile-button').click();
  await expect(page.getByTestId('facepile-popover')).toBeVisible();
  await rest(page);
  await shoot(page, 'note-facepile-popover');
});

test('Aa → Link: the link field', async ({ context }) => {
  const page = await pageFor(context, GERARD);
  await openNote(page, freshNoteId());
  await editor(page).click();
  await page.keyboard.type('Lexical');
  await page.keyboard.press('Shift+Home');
  await dock(page).getByRole('button', { name: 'Format' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Link' }).click();
  await expect(page.getByLabel('Link address')).toBeFocused();
  await rest(page);
  await shoot(page, 'note-link-field');
});

test('the ⌘K command menu', async ({ context }) => {
  const page = await pageFor(context, GERARD);
  await openNote(page, freshNoteId());
  await rest(page);
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.getByRole('dialog', { name: 'Commands' })).toBeVisible();
  await shoot(page, 'note-command-menu');
});

test('focus rings: the dock and a menu opened from the keyboard', async ({ context }) => {
  const page = await pageFor(context, GERARD);
  await openNote(page, freshNoteId());
  await rest(page);
  // Keyboard focus, so :focus-visible applies.
  await dock(page).getByRole('button', { name: 'Format' }).focus();
  await page.keyboard.press('Tab');
  await expect(dock(page).getByTestId('suggest-toggle')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dock(page).getByTestId('panel-toggle')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dock(page).getByTestId('ask-ai')).toBeFocused();
  await shootElement(dock(page), 'focus-dock');
  await page.keyboard.press('Tab');
  await expect(dock(page).getByRole('button', { name: 'More' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitemcheckbox', { name: 'Show blame' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await shoot(page, 'focus-menu-item');
});
