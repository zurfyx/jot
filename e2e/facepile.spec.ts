import { readFileSync } from 'node:fs';
import { type BrowserContext, type Page } from '@playwright/test';

import { withFakeModel } from './fakes';
import { editor, expect, freshNoteId, openNote, test } from './helpers';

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

test('facepile popover: click/keyboard open, Esc & click-outside focus restore, solo copy, phone & desktop side panel geometry', async ({
  context,
}) => {
  const page = await namedPage(context, 'Gerard', 0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openNote(page, freshNoteId());

  const header = page.getByRole('banner');
  const facepile = page.getByTestId('facepile-button');
  await expect(facepile).toHaveAttribute('aria-haspopup', 'dialog');
  await expect(facepile).toHaveAttribute('aria-expanded', 'false');
  await expect(facepile).toHaveAccessibleName('People and sharing, 1 online');
  await expect(header).not.toContainText(/Share|Copy link/i);

  // Open by click: solo state shows "You" badge, solo helper copy, and quiet size footer.
  await facepile.click();
  await expect(facepile).toHaveAttribute('aria-expanded', 'true');
  const popover = page.getByTestId('facepile-popover');
  await expect(popover).toBeVisible();
  await expect(popover).toHaveAttribute('role', 'dialog');
  await expect(popover.getByTestId('popover-person')).toHaveCount(1);
  await expect(popover.getByTestId('popover-person').first()).toContainText('Gerard');
  await expect(popover.getByTestId('popover-person').first()).toContainText('You');
  await expect(popover.getByTestId('popover-solo-copy')).toHaveText(
    'Just you. Share the link to edit together.',
  );
  await expect(popover.getByTestId('popover-size-footer')).toContainText('of 2 MB');

  // Click outside on blank canvas dismisses and restores focus to facepile button.
  await page.mouse.click(20, 200);
  await expect(popover).toHaveCount(0);
  await expect(facepile).toHaveAttribute('aria-expanded', 'false');
  await expect(facepile).toBeFocused();

  // Open by keyboard (Enter), navigate with ArrowDown/Tab, Esc dismisses and restores focus.
  await page.keyboard.press('Enter');
  await expect(popover).toBeVisible();
  await expect(popover.getByTestId('popover-copy-live-link')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(popover.getByTestId('popover-copy-snapshot-link')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(popover.getByTestId('popover-export-jot')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);
  await expect(facepile).toBeFocused();

  // Desktop 360px right side panel: popover stays clear of the panel.
  await page.getByTestId('panel-toggle').click();
  const panel = page.getByTestId('side-panel');
  await expect(panel).toBeVisible();
  await facepile.click();
  await expect(popover).toBeVisible();
  const [popBoxDesktop, panelBox] = await Promise.all([popover.boundingBox(), panel.boundingBox()]);
  expect(popBoxDesktop!.x + popBoxDesktop!.width).toBeLessThanOrEqual(panelBox!.x);
  await page.keyboard.press('Escape');
  await page.getByTestId('panel-close').click();

  // Phone 390px: popover is clamped inside the viewport.
  await page.setViewportSize({ width: 390, height: 844 });
  await facepile.click();
  await expect(popover).toBeVisible();
  const popBoxPhone = (await popover.boundingBox())!;
  expect(popBoxPhone.x).toBeGreaterThanOrEqual(0);
  expect(popBoxPhone.x + popBoxPhone.width).toBeLessThanOrEqual(390);
});

test('popover actions: Copy live link, Copy snapshot link, Export .jot, and ⌘⇧C chip', async ({
  context,
  newContext,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await namedPage(context, 'Gerard', 0);
  await openNote(page, freshNoteId());
  await editor(page).click();
  await page.keyboard.type('Field notes');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Testing sharing actions.');
  await expect(page.getByTestId('status-pill')).toHaveText('Saved', { timeout: 10_000 });

  // ⌘⇧C while closed shows the quiet "Link copied" chip beside the facepile and copies /n/<id>.
  await page.keyboard.press('ControlOrMeta+Shift+C');
  await expect(page.getByTestId('link-copied-chip')).toHaveText('Link copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(page.url());
  // Chip clears after its brief timer.
  await expect(page.getByTestId('link-copied-chip')).toHaveCount(0, { timeout: 5_000 });

  // Open popover -> Copy live link.
  await page.getByTestId('facepile-button').click();
  const popover = page.getByTestId('facepile-popover');
  const copyLive = popover.getByTestId('popover-copy-live-link');
  await expect(copyLive).toContainText('Anyone with the link can edit · kept 90 days');
  await copyLive.click();
  await expect(copyLive).toContainText('Link copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(page.url());

  // Copy snapshot link -> copies /s#... URL.
  const copySnap = popover.getByTestId('popover-copy-snapshot-link');
  await copySnap.click();
  await expect(copySnap).toContainText('Snapshot link copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/\/s#[A-Za-z0-9_-]+$/);

  // Export .jot -> downloads valid JOT1 file.
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    popover.getByTestId('popover-export-jot').click(),
  ]);
  expect(download.suggestedFilename()).toBe('field-notes.jot');
  const bytes = readFileSync((await download.path())!);
  expect(bytes.subarray(0, 4).toString('ascii')).toBe('JOT1');

  // Snapshot fallback when CompressionStream is unavailable: falls back cleanly to .jot download.
  const fallbackCtx = await newContext();
  await fallbackCtx.addInitScript(() => {
    Object.defineProperty(window, 'CompressionStream', { value: undefined });
  });
  const fallbackPage = await fallbackCtx.newPage();
  await openNote(fallbackPage, freshNoteId());
  await editor(fallbackPage).click();
  await fallbackPage.keyboard.type('Snapshot fallback');
  await expect(fallbackPage.getByTestId('status-pill')).toHaveText('Saved', { timeout: 10_000 });
  await fallbackPage.getByTestId('facepile-button').click();
  const [fallbackDownload] = await Promise.all([
    fallbackPage.waitForEvent('download'),
    fallbackPage.getByTestId('popover-copy-snapshot-link').click(),
  ]);
  expect(fallbackDownload.suggestedFilename()).toBe('snapshot-fallback.jot');
  await expect(fallbackPage.getByTestId('popover-copy-snapshot-link')).toContainText(
    'Downloaded .jot instead',
  );
});

test('clicking a remote collaborator row scrolls smoothly to their live caret; peers without caret stay non-interactive', async ({
  context,
  newContext,
}) => {
  const id = freshNoteId();
  const gerard = await namedPage(context, 'Gerard', 0);
  await gerard.setViewportSize({ width: 1280, height: 600 });
  await openNote(gerard, id);

  // Populate a tall note (60 paragraphs) so line 60 sits well below the initial viewport.
  await gerard.evaluate(() => {
    const el = document.querySelector('[data-lexical-editor]') as HTMLElement & {
      __lexicalEditor: {
        parseEditorState(json: string): unknown;
        setEditorState(state: unknown): void;
      };
    };
    const children = Array.from({ length: 60 }, (_, i) => ({
      type: 'paragraph',
      version: 1,
      direction: null,
      format: '',
      indent: 0,
      textFormat: 0,
      textStyle: '',
      children: [
        {
          type: 'text',
          version: 1,
          detail: 0,
          format: 0,
          mode: 'normal',
          style: '',
          text: i === 59 ? 'Bottom anchor line for Ana' : `Line number ${i + 1}`,
        },
      ],
    }));
    el.__lexicalEditor.setEditorState(
      el.__lexicalEditor.parseEditorState(
        JSON.stringify({
          root: { type: 'root', version: 1, direction: null, format: '', indent: 0, children },
        }),
      ),
    );
  });
  await expect(gerard.getByTestId('status-pill')).toHaveText('Saved', { timeout: 10_000 });

  // Sam joins first and clears his Lexical selection so Sam is connected with cursor: null.
  const samCtx = await newContext();
  const sam = await namedPage(samCtx, 'Sam', 3);
  await openNote(sam, id);
  await expect(editor(sam)).toContainText('Bottom anchor line for Ana');
  await sam.evaluate(() => {
    const el = document.querySelector('[data-lexical-editor]') as HTMLElement & {
      __lexicalEditor: {
        getEditorState(): { toJSON(): unknown };
        parseEditorState(json: string): unknown;
        setEditorState(state: unknown): void;
      };
    };
    const json = JSON.stringify(el.__lexicalEditor.getEditorState().toJSON());
    el.__lexicalEditor.setEditorState(el.__lexicalEditor.parseEditorState(json));
  });
  await expect(gerard.getByTestId('avatars')).toHaveAttribute('data-count', '2');
  await expect(gerard.getByTestId('remote-caret')).toHaveCount(0);

  // Ana joins and places her caret on the bottom line (line 60).
  const anaCtx = await newContext();
  const ana = await namedPage(anaCtx, 'Ana', 1);
  await openNote(ana, id);
  await expect(editor(ana)).toContainText('Bottom anchor line for Ana');
  await editor(ana).getByText('Bottom anchor line for Ana').click();
  await expect(gerard.getByTestId('avatars')).toHaveAttribute('data-count', '3');
  await expect(gerard.getByTestId('remote-caret')).toHaveCount(1);

  // Scroll Gerard back to the very top of the note so Ana's caret is offscreen below.
  await gerard.evaluate(() => window.scrollTo(0, 0));
  await expect.poll(() => gerard.evaluate(() => window.scrollY)).toBe(0);

  // Open People & Share popover.
  await gerard.getByTestId('facepile-button').click();
  const popover = gerard.getByTestId('facepile-popover');
  await expect(popover.getByTestId('popover-person')).toHaveCount(3);
  await expect(popover.getByTestId('popover-solo-copy')).toHaveCount(0);

  // Gerard (self) and Sam (no active caret) stay non-interactive (div, not button).
  const gerardRow = popover.getByTestId('popover-person').filter({ hasText: 'Gerard' });
  expect(await gerardRow.evaluate((el) => el.tagName)).toBe('DIV');
  const samRow = popover.getByTestId('popover-person').filter({ hasText: 'Sam' });
  expect(await samRow.evaluate((el) => el.tagName)).toBe('DIV');
  await expect(samRow).not.toHaveAttribute('data-jumpable', 'true');

  // Ana has a live caret -> interactive button!
  const anaRow = popover.getByTestId('popover-person').filter({ hasText: 'Ana' });
  expect(await anaRow.evaluate((el) => el.tagName)).toBe('BUTTON');
  await expect(anaRow).toHaveAttribute('data-jumpable', 'true');

  // Clicking Ana's row closes the popover, scrolls Ana's live caret into view, and restores focus.
  const facepile = gerard.getByTestId('facepile-button');
  await anaRow.click();
  await expect(popover).toHaveCount(0);
  await expect(facepile).toBeFocused();
  await expect
    .poll(() => gerard.evaluate(() => window.scrollY), { timeout: 5_000 })
    .toBeGreaterThan(400);
  await expect
    .poll(
      () =>
        gerard.evaluate(() => {
          const caret = document.querySelector('[data-caret-client]');
          if (caret === null) {
            return false;
          }
          const rect = caret.getBoundingClientRect();
          return rect.top >= 0 && rect.bottom <= window.innerHeight;
        }),
      { timeout: 5_000 },
    )
    .toBe(true);

  // Under reduced motion, keyboard Enter on Ana's row jumps instantly and restores focus (never <body>).
  await gerard.emulateMedia({ reducedMotion: 'reduce' });
  await gerard.evaluate(() => window.scrollTo(0, 0));
  await expect.poll(() => gerard.evaluate(() => window.scrollY)).toBe(0);
  await facepile.focus();
  await gerard.keyboard.press('Enter');
  await expect(popover).toBeVisible();
  const anaRowKb = popover.getByTestId('popover-person').filter({ hasText: 'Ana' });
  await expect(anaRowKb).toBeFocused();
  await gerard.keyboard.press('Enter');
  await expect(popover).toHaveCount(0);
  await expect(facepile).toBeFocused();
  await expect
    .poll(() => gerard.evaluate(() => window.scrollY), { timeout: 5_000 })
    .toBeGreaterThan(400);
});

test('popover closes when focus leaves to 390px modal sheet or ⋯ menu so Escape never leaks', async ({
  context,
}) => {
  const page = await namedPage(context, 'Gerard', 0);
  await page.setViewportSize({ width: 390, height: 844 });
  await openNote(page, freshNoteId());

  const facepile = page.getByTestId('facepile-button');
  const popover = page.getByTestId('facepile-popover');
  const panelToggle = page.getByTestId('panel-toggle');
  const sheet = page.getByTestId('side-panel');

  // 390px keyboard repro: open facepile via Enter, Tab out to editor -> Esc -> Tab to panel toggle -> Enter.
  await facepile.focus();
  await page.keyboard.press('Enter');
  await expect(popover).toBeVisible();
  // Tab through the 3 action buttons inside the popover, then one more Tab leaves the popover to the editor.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(editor(page)).toBeFocused();
  // Focus leaving the facepile wrapper closes the popover automatically.
  await expect(popover).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Tab'); // Format
  await page.keyboard.press('Tab'); // Suggesting
  await page.keyboard.press('Tab'); // Side panel
  await expect(panelToggle).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(sheet).toBeVisible();
  await expect(sheet).toHaveAttribute('data-side-panel', 'sheet');
  await expect(popover).toHaveCount(0);
  // First Escape closes the modal sheet directly (never stolen by a hidden facepile popover).
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(panelToggle).toBeFocused();

  // Desktop: opening ⋯ via keyboard after opening facepile closes facepile and first Escape closes ⋯.
  await page.setViewportSize({ width: 1440, height: 900 });
  await facepile.focus();
  await page.keyboard.press('Enter');
  await expect(popover).toBeVisible();
  const moreButton = page.getByTestId('dock').getByRole('button', { name: 'More' });
  await moreButton.focus();
  await expect(popover).toHaveCount(0);
  await page.keyboard.press('Enter');
  const moreMenu = page.getByRole('menu', { name: 'More' });
  await expect(moreMenu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(moreMenu).toBeHidden();
});

test('clipboard failure shows accessible errors and preserves focus on both copy buttons', async ({
  newContext,
}) => {
  const ctx = await newContext();
  await ctx.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: () => Promise.reject(new Error('Clipboard denied')),
      },
    });
    document.execCommand = () => false;
  });
  const page = await namedPage(ctx, 'Gerard', 0);
  await openNote(page, freshNoteId());
  await editor(page).click();
  await page.keyboard.type('Clipboard failure check');
  await expect(page.getByTestId('status-pill')).toHaveText('Saved', { timeout: 10_000 });

  await page.getByTestId('facepile-button').click();
  const popover = page.getByTestId('facepile-popover');

  const copyLive = popover.getByTestId('popover-copy-live-link');
  await copyLive.click();
  await expect(popover.getByTestId('popover-copy-live-error')).toHaveAttribute('role', 'alert');
  await expect(copyLive).toContainText("Couldn't copy link");
  await expect(copyLive).toBeFocused();

  const copySnap = popover.getByTestId('popover-copy-snapshot-link');
  await copySnap.click();
  await expect(popover.getByTestId('popover-copy-snapshot-error')).toHaveAttribute('role', 'alert');
  await expect(copySnap).toContainText("Couldn't copy snapshot link");
  await expect(copySnap).toBeFocused();
});

test('snapshot fallback distinguishes real >16 KB notes from CompressionStream failure', async ({
  newContext,
}) => {
  // 1. Real >16 KB note (incompressible text so compressed /s#... exceeds 16,000 chars).
  const largeCtx = await newContext();
  const largePage = await namedPage(largeCtx, 'Gerard', 0);
  await openNote(largePage, freshNoteId());
  await largePage.evaluate(() => {
    const el = document.querySelector('[data-lexical-editor]') as HTMLElement & {
      __lexicalEditor: {
        parseEditorState(json: string): unknown;
        setEditorState(state: unknown): void;
      };
    };
    // Deterministic high-entropy pseudo-random ASCII (~24 KB) that does not compress under 16 KB.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*()_+-=';
    let state = 0x12345678;
    let blob = '';
    for (let i = 0; i < 24_000; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      blob += alphabet[state % alphabet.length];
    }
    el.__lexicalEditor.setEditorState(
      el.__lexicalEditor.parseEditorState(
        JSON.stringify({
          root: {
            type: 'root',
            version: 1,
            direction: null,
            format: '',
            indent: 0,
            children: [
              {
                type: 'paragraph',
                version: 1,
                direction: null,
                format: '',
                indent: 0,
                textFormat: 0,
                textStyle: '',
                children: [
                  {
                    type: 'text',
                    version: 1,
                    detail: 0,
                    format: 0,
                    mode: 'normal',
                    style: '',
                    text: 'Large note',
                  },
                ],
              },
              {
                type: 'paragraph',
                version: 1,
                direction: null,
                format: '',
                indent: 0,
                textFormat: 0,
                textStyle: '',
                children: [
                  {
                    type: 'text',
                    version: 1,
                    detail: 0,
                    format: 0,
                    mode: 'normal',
                    style: '',
                    text: blob,
                  },
                ],
              },
            ],
          },
        }),
      ),
    );
  });
  await expect(largePage.getByTestId('status-pill')).toHaveText('Saved', { timeout: 10_000 });
  await largePage.getByTestId('facepile-button').click();
  const [largeDownload] = await Promise.all([
    largePage.waitForEvent('download'),
    largePage.getByTestId('popover-copy-snapshot-link').click(),
  ]);
  expect(largeDownload.suggestedFilename()).toBe('large-note.jot');
  await expect(largePage.getByTestId('popover-copy-snapshot-link')).toContainText(
    'Over 16 KB for a link · saved portable backup',
  );

  // 2. CompressionStream throwing reports failure accurately (NOT "Over 16 KB").
  const failCtx = await newContext();
  await failCtx.addInitScript(() => {
    class BrokenCompressionStream {
      constructor() {
        throw new Error('Compression stream failed');
      }
    }
    Object.defineProperty(window, 'CompressionStream', {
      configurable: true,
      value: BrokenCompressionStream,
    });
  });
  const failPage = await namedPage(failCtx, 'Gerard', 0);
  await openNote(failPage, freshNoteId());
  await editor(failPage).click();
  await failPage.keyboard.type('Broken compression');
  await expect(failPage.getByTestId('status-pill')).toHaveText('Saved', { timeout: 10_000 });
  await failPage.getByTestId('facepile-button').click();
  const [failDownload] = await Promise.all([
    failPage.waitForEvent('download'),
    failPage.getByTestId('popover-copy-snapshot-link').click(),
  ]);
  expect(failDownload.suggestedFilename()).toBe('broken-compression.jot');
  const snapBtn = failPage.getByTestId('popover-copy-snapshot-link');
  await expect(snapBtn).toContainText("Couldn't build a snapshot link · saved backup");
  await expect(snapBtn).not.toContainText('Over 16 KB');
});

test('popover shows live "jot AI · writing" status while Ask AI runs', async ({ context }) => {
  const page = await withFakeModel(context, { hang: true });
  await openNote(page, freshNoteId());
  await editor(page).click();
  await page.keyboard.type('Demos, lunch, hack session');

  await page.getByTestId('ask-ai').click();
  await page.getByTestId('ask-input').fill('Make it a list');
  await page.getByTestId('ask-submit').click();
  await expect(page.getByTestId('ask-stop')).toBeVisible();

  // Open People & Share popover while Ask AI is running.
  await page.getByTestId('facepile-button').click();
  const popover = page.getByTestId('facepile-popover');
  await expect(popover.getByTestId('popover-ai-writing')).toHaveText('jot AI · writing');

  // Stop Ask AI -> "jot AI · writing" disappears cleanly.
  await page.keyboard.press('Escape');
  await page.getByTestId('ask-live-stop').click();
  await expect(page.getByTestId('ask-live')).toHaveCount(0);
  await page.getByTestId('facepile-button').click();
  await expect(popover.getByTestId('popover-ai-writing')).toHaveCount(0);
});
