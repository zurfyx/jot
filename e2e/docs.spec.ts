import type { Page } from '@playwright/test';

import * as Y from '@y/y';

import { editor, expect, freshNoteId, openNote, test } from './helpers';
import { readRawNote } from './raw-client';

const PAGES: [string, string][] = [
  ['/docs', 'Learn collaborative Lexical'],
  ['/docs/quick-start', 'Quick start'],
  ['/docs/content-in-yjs', 'How content lives in Yjs'],
  ['/docs/presence', 'Presence and cursors'],
  ['/docs/offline', 'Offline and merging'],
  ['/docs/blame', 'Blame and history'],
  ['/docs/suggestions', 'Suggestions'],
  ['/docs/comments', 'Comments'],
  ['/docs/ai', 'AI as a collaborator'],
  ['/docs/size', 'Size and limits'],
  ['/docs/relay', 'The relay on Cloudflare'],
  ['/docs/server-side-editing', 'Server-side editing'],
];

function heading(page: Page) {
  return page.getByTestId('docs-main').getByRole('heading', { level: 1 });
}

test('every docs page renders, with code that has a file name and Copy', async ({ page }) => {
  // One visit per page: the budget grows with the docs.
  test.setTimeout(PAGES.length * 5_000);
  for (const [path, title] of PAGES) {
    await page.goto(path);
    await expect(heading(page)).toHaveText(title);
    const text = await page.getByTestId('docs-main').innerText();
    expect(text, path).not.toContain('—');
  }
  await page.goto('/docs/quick-start');
  await expect(page).toHaveTitle('Quick start · jot docs');
  const code = page.getByTestId('docs-code').first();
  await expect(code.locator('figcaption a')).toHaveText('quick-start.ts');
  await expect(code.locator('figcaption a')).toHaveAttribute(
    'href',
    'https://github.com/zurfyx/jot/blob/main/src/docs/snippets/quick-start.ts',
  );
  await expect(code.locator('pre')).toContainText('binding.initialize()');
});

test('Copy puts the snippet on the clipboard', async ({ context, page }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/docs/quick-start');
  await page.getByRole('button', { name: 'Copy quick-start.ts' }).click();
  await expect(page.getByRole('button', { name: 'Copy quick-start.ts' })).toHaveText('Copied');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain('  createYServerLayoutUpgrade,\n');
  expect(copied).toContain("} from '@lexical/y';");
});

/** Opens the quick start's `openNote` on note `id` in `page`; `window.note` holds what it returns. */
async function openSnippet(page: Page, id: string) {
  await page.goto('/docs/quick-start');
  await page.evaluate(async (noteId) => {
    const element = document.createElement('div');
    element.dataset.testid = 'snippet-editor';
    document.body.prepend(element);
    const path = '/src/docs/snippets/quick-start.ts';
    const snippet = (await import(/* @vite-ignore */ path)) as {
      openNote: (element: HTMLElement, id: string, server: string) => unknown;
    };
    (window as Window & { note?: unknown }).note = snippet.openNote(
      element,
      noteId,
      `ws://${location.host}`,
    );
  }, id);
  return page.getByTestId('snippet-editor');
}

function provider(page: Page, method: 'connect' | 'disconnect') {
  return page.evaluate((name) => {
    const note = (window as Window & { note?: { provider: Record<string, () => void> } }).note!;
    note.provider[name]!();
  }, method);
}

test("the quick start's openNote reads and writes a note through the relay", async ({
  context,
}) => {
  const id = freshNoteId();
  const jot = await context.newPage();
  await openNote(jot, id);
  await editor(jot).click();
  await jot.keyboard.type('Written in jot');
  await expect(jot.getByTestId('status-pill')).toHaveText('Saved');

  // The snippet as a page of your own would run it, on this relay: the dev
  // server serves its module as it is in the repo.
  const mine = await context.newPage();
  const theirs = await openSnippet(mine, id);
  // Admitted by the fence (D34), and editable: jot's schema version and node set.
  await expect(theirs).toContainText('Written in jot');
  await expect(theirs).toHaveAttribute('contenteditable', 'true');
  await theirs.click();
  await mine.keyboard.press('ControlOrMeta+End');
  await mine.keyboard.type(' and in my editor');
  await expect(editor(jot)).toContainText('Written in jot and in my editor');
  await expect(theirs).not.toHaveAttribute('title', /Read only/);
});

test("the quick start's copy of an expired note never brings its text back", async ({
  baseURL,
  context,
}) => {
  const id = freshNoteId();
  const jot = await context.newPage();
  await openNote(jot, id);
  await editor(jot).click();
  await jot.keyboard.type('From the first life');
  await expect(jot.getByTestId('status-pill')).toHaveText('Saved');
  await jot.close();

  // Read the note without typing, go offline, and let the note expire.
  const mine = await context.newPage();
  const theirs = await openSnippet(mine, id);
  await expect(theirs).toContainText('From the first life');
  await provider(mine, 'disconnect');
  await expect
    .poll(async () => {
      const response = await fetch(`${baseURL}/api/test/n/${id}/alarm`, { method: 'POST' });
      return response.text();
    })
    .toBe('expired');

  // Back online: the copy is of the first life, so the note, created again, refuses it.
  await provider(mine, 'connect');
  // Whatever the verdict, wait for it: frozen, or synced with the note.
  await expect
    .poll(() =>
      mine.evaluate(() => {
        const note = (window as Window & { note?: { provider: { synced: boolean } } }).note!;
        const frozen = document
          .querySelector('[data-testid=snippet-editor]')
          ?.getAttribute('title');
        return note.provider.synced || frozen === 'Read only: frozen';
      }),
    )
    .toBe(true);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, await readRawNote(baseURL!, id));
  expect(JSON.stringify(doc.get('lexical-y').toJSON())).not.toContain('From the first life');
  await expect(theirs).toHaveAttribute('title', 'Read only: frozen');
  await expect(theirs).toHaveAttribute('contenteditable', 'false');
});

test('the nav, Previous and Next move between pages without a reload', async ({ page }) => {
  await page.goto('/docs');
  await page.evaluate(() => {
    (window as Window & { stayed?: boolean }).stayed = true;
  });
  const nav = page.getByTestId('docs-nav');
  await expect(nav.getByRole('link', { name: 'Welcome' })).toHaveAttribute('aria-current', 'page');

  await nav.getByRole('link', { name: 'Size and limits' }).click();
  await expect(page).toHaveURL(/\/docs\/size$/);
  await expect(heading(page)).toHaveText('Size and limits');
  await expect(nav.getByRole('link', { name: 'Size and limits' })).toHaveAttribute(
    'aria-current',
    'page',
  );

  await page.getByRole('link', { name: /^Next/ }).click();
  await expect(page).toHaveURL(/\/docs\/relay$/);
  await page.getByRole('link', { name: /^Previous/ }).click();
  await expect(page).toHaveURL(/\/docs\/size$/);
  await page.goBack();
  await expect(heading(page)).toHaveText('The relay on Cloudflare');

  // A link inside a page, then the header's Guides.
  await page
    .getByTestId('docs-main')
    .getByRole('link', { name: 'Size and limits', exact: true })
    .click();
  await expect(heading(page)).toHaveText('Size and limits');
  await page.getByRole('link', { name: 'Guides' }).click();
  await expect(heading(page)).toHaveText('Learn collaborative Lexical');
  expect(await page.evaluate(() => (window as Window & { stayed?: boolean }).stayed)).toBe(true);
});

test('an unknown docs page is the 404 page, with a link home', async ({ page }) => {
  await page.goto('/docs/nope');
  await expect(page).toHaveURL(/\/docs\/nope$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText("This page doesn't exist.");
  await expect(page).toHaveTitle('Page not found · jot');
  await page.getByRole('link', { name: 'Go to jot' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Just start typing.' })).toBeVisible();
});

test("the landing page's docs links open the docs", async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: "How Lexical's tree lives in Yjs" }).click();
  await expect(page).toHaveURL(/\/docs\/content-in-yjs$/);
  await expect(heading(page)).toHaveText('How content lives in Yjs');
});

test('on a phone, Pages opens the nav', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/docs/quick-start');
  const nav = page.getByTestId('docs-nav');
  await expect(nav).toBeHidden();
  await page.getByRole('button', { name: 'Pages' }).click();
  await expect(nav).toBeVisible();
  await nav.getByRole('link', { name: 'Offline and merging' }).click();
  await expect(heading(page)).toHaveText('Offline and merging');
  await expect(nav).toBeHidden();
});

test('a diagram shows one drawing for the screen, named and described (D47)', async ({ page }) => {
  // The layout follows the column: beside the nav at 1024px it is narrower than a wide drawing.
  for (const [width, layout] of [
    [1440, 'wide'],
    [1024, 'narrow'],
    [390, 'narrow'],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/docs/relay');
    const figure = page.locator('figure[data-diagram="relay"]');
    // Assistive technology meets one image: the other layout is display: none.
    const image = figure.getByRole('img');
    await expect(image).toHaveCount(1);
    await expect(image).toHaveAttribute('data-layout', layout);
    await expect(image).toHaveAccessibleName(/^jot's relay/);
    await expect(image).toHaveAccessibleDescription(/^Two browsers, yours and Ana's/);
    // Drawn at its own size, never scaled down: its text keeps its size.
    const box = (await image.boundingBox())!;
    expect(Math.round(box.width)).toBe(Number(await image.getAttribute('width')));
  }
});

test('the inspector shows the Yjs tree and follows typing', async ({ page }) => {
  await page.goto('/docs/content-in-yjs');
  const tree = page.getByTestId('inspector-tree');
  const editor = page.getByTestId('inspector-editor');
  await expect(tree).toContainText('lexical-y');
  await expect(tree).toContainText('"Agenda" ¶ {t: "heading", p:tag: "h2"}');
  await expect(tree).toContainText('"with demos"{f:bold: true}');

  // Type at the end of the last line, then start a heading with a shortcut.
  const last = editor.locator('p', { hasText: 'Who brings snacks?' });
  const box = (await last.boundingBox())!;
  await last.click({ position: { x: box.width - 4, y: box.height / 2 } });
  await page.keyboard.type(' Ana does.');
  // Layout 4: the bold run above ends at a closing marker (`[n]`), shown on
  // the text that follows it.
  await expect(tree).toContainText(/"Who brings snacks\? Ana does\."\{f:bold: \[\d+\]\} ¶/);
  await page.keyboard.press('Enter');
  await page.keyboard.type('## Budget');
  const budget = tree.getByTestId('inspector-row').filter({ hasText: /"Budget/ });
  await expect(budget).toContainText('{t: "heading", p:tag: "h2"}');
  // The caret's line is the highlighted row.
  await expect(budget).toHaveAttribute('data-active', 'true');

  // Hovering a row highlights its line, and hovering a line its row.
  const agendaRow = tree.getByTestId('inspector-row').filter({ hasText: '"Agenda"' });
  await agendaRow.hover();
  await expect(agendaRow).toHaveAttribute('data-active', 'true');
  await expect(page.getByTestId('inspector-line-hl')).toBeVisible();
  const agendaBox = await editor.getByText('Agenda', { exact: true }).boundingBox();
  const highlight = await page.getByTestId('inspector-line-hl').boundingBox();
  expect(Math.abs((highlight?.y ?? 0) + 2 - (agendaBox?.y ?? 0))).toBeLessThan(8);

  const afternoon = editor.getByText('Afternoon: hack session');
  const afternoonRow = tree
    .getByTestId('inspector-row')
    .filter({ hasText: '"Afternoon: hack session"' });
  await afternoon.hover();
  await expect(afternoonRow).toHaveAttribute('data-active', 'true');
  await expect(agendaRow).not.toHaveAttribute('data-active');

  // Typing hands the lead to the caret; the next pointer move, even over the
  // same line, takes it back.
  await page.keyboard.type('!');
  await expect(budget).toHaveAttribute('data-active', 'true');
  await expect(afternoonRow).not.toHaveAttribute('data-active');
  const spot = (await afternoon.boundingBox())!;
  await page.mouse.move(spot.x + 6, spot.y + spot.height / 2);
  await expect(afternoonRow).toHaveAttribute('data-active', 'true');
  await expect(budget).not.toHaveAttribute('data-active');
});

test('Tab leaves the inspector instead of indenting', async ({ page }) => {
  await page.goto('/docs/content-in-yjs');
  const editor = page.getByTestId('inspector-editor');
  await editor.getByText('Who brings snacks?').click();
  await page.keyboard.press('Tab');
  await expect(editor).not.toBeFocused();
  await expect(page.getByTestId('inspector-tree')).toContainText(
    /"Who brings snacks\?"\{f:bold: \[\d+\]\} ¶ \{\}/,
  );
});

test('code in the docs is in Geist Mono, not the system monospace', async ({ page }) => {
  await page.goto('/docs/quick-start');
  const main = page.getByTestId('docs-main');
  await expect(main.locator('pre code').first()).toHaveCSS('font-family', /^"Geist Mono Variable"/);
  await expect(main.locator(':not(pre) > code').first()).toHaveCSS(
    'font-family',
    /^"Geist Mono Variable"/,
  );
});
