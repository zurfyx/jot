import { RichTextExtension } from '@lexical/rich-text';
import { seedYState } from '@lexical/y/headless';
import type { BrowserContext, Page } from '@playwright/test';
import * as Y from '@y/y';
import { $createParagraphNode, $createTextNode, $getRoot } from 'lexical';

import { SCHEMA_VERSION } from '../src/shared/schema';
import { withFakeModel, type ModelLog } from './fakes';
import { editor, expect, freshNoteId, openNote, test } from './helpers';
import { writeRawNote } from './raw-client';

/**
 * Comments (D45):
 * - floating Comment chip on selection (clear of Suggesting card and Ask AI;
 *   hides on collapse, blur, and Suggesting refusal);
 * - two-window live sync of `@lexical/mark` anchors + `jot-comments` threads,
 *   overlapping comments, inline replies, idempotent `+1`, Resolve / Reopen,
 *   `Open` / `Resolved` filter, and dock panel toggle badge (`openComments + pendingSuggestions`);
 * - two-way anchor <-> thread navigation;
 * - orphaned anchor ("Original text removed") remaining replyable and resolvable;
 * - `⌘⌥M` / `Ctrl+Alt+M` (AltGr ignored, blocked when modal sheet open) and `⌘K` -> "Add comment";
 * - undo isolation;
 * - offline comment creation + reconnect merge;
 * - read-only / full note disabling comment writes;
 * - interplay with Suggesting mode and Blame.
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

/** Selects the exact substring `needle` inside the editor DOM. */
async function selectEditorText(page: Page, needle: string): Promise<void> {
  const ok = await page.evaluate((text) => {
    const root = document.querySelector('[data-testid="editor"]');
    if (!root) return false;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    let current: Node | null;
    while ((current = walker.nextNode())) {
      nodes.push(current as Text);
    }
    const full = nodes.map((n) => n.data).join('');
    const start = full.indexOf(text);
    if (start < 0) return false;
    const end = start + text.length;
    let pos = 0;
    let startNode: Text | null = null;
    let startOffset = 0;
    let endNode: Text | null = null;
    let endOffset = 0;
    for (const node of nodes) {
      const len = node.data.length;
      if (startNode === null && start >= pos && start <= pos + len) {
        startNode = node;
        startOffset = start - pos;
      }
      if (endNode === null && end >= pos && end <= pos + len) {
        endNode = node;
        endOffset = end - pos;
      }
      pos += len;
    }
    if (!startNode || !endNode) return false;
    (root as HTMLElement).focus();
    const range = document.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    const sel = window.getSelection();
    if (!sel) return false;
    sel.removeAllRanges();
    sel.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    return true;
  }, needle);
  expect(ok, `select "${needle}"`).toBe(true);
}

async function commentShortcut(page: Page) {
  const apple = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform));
  await page.keyboard.press(`${apple ? 'Meta' : 'Control'}+Alt+KeyM`);
}

test('selection Comment chip, two-window sync, overlapping marks, reply, +1, Resolve/Reopen, two-way navigation, and dock badge', async ({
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
  await ana.keyboard.type('Launch checklist');
  await ana.keyboard.press('Enter');
  await ana.keyboard.type('Ship in Q3 2027 after final review.');
  await expect(editor(bea)).toContainText('after final review.');

  // Selecting text shows the floating Comment chip; collapsing hides it.
  await selectEditorText(ana, 'Ship in Q3');
  const chip = ana.getByTestId('selection-comment');
  await expect(chip).toBeVisible();

  await editor(ana).click({ position: { x: 4, y: 4 } });
  await expect(chip).toHaveCount(0);

  // Select again -> click Comment -> focused composer shows quote -> submit creates anchor + thread.
  await selectEditorText(ana, 'Ship in Q3');
  await expect(chip).toBeVisible();
  await chip.click();
  const anaPanel = ana.getByTestId('side-panel');
  await expect(anaPanel).toBeVisible();
  await expect(anaPanel.getByTestId('comment-composer-quote')).toContainText('Ship in Q3');
  await expect(anaPanel.getByTestId('comment-composer-input')).toBeFocused();
  await anaPanel.getByTestId('comment-composer-input').fill('Confirm Q3 date?');
  await anaPanel.getByTestId('comment-composer-submit').click();

  await expect(anaPanel.getByTestId('comment-composer')).toHaveCount(0);
  await expect(anaPanel.getByTestId('comment-thread')).toHaveCount(1);
  await expect(anaPanel.getByTestId('comment-thread').first()).toContainText('You');
  await expect(anaPanel.getByTestId('comment-thread').first()).toContainText('Confirm Q3 date?');
  await expect(editor(ana).locator('[data-lexical-mark-ids]')).toContainText('Ship in Q3');

  // Dock panel toggle badge counts 1 open comment on BOTH windows.
  await expect(ana.getByTestId('panel-indicator')).toHaveText('1');
  await expect(bea.getByTestId('panel-indicator')).toHaveText('1');
  await expect(editor(bea).locator('[data-lexical-mark-ids]')).toContainText('Ship in Q3');

  // Clicking highlighted text in Bea's editor opens her Comments tab and focuses the thread!
  await editor(bea).locator('[data-lexical-mark-ids]').first().click();
  const beaPanel = bea.getByTestId('side-panel');
  await expect(beaPanel).toBeVisible();
  const beaThread = beaPanel.getByTestId('comment-thread').first();
  await expect(beaThread).toHaveAttribute('data-focused', 'true');
  await expect(beaThread).toContainText('Ana');
  await expect(beaThread).toContainText('Confirm Q3 date?');

  // Bea replies and taps +1 -> syncs live to Ana; tapping +1 again removes it.
  await beaThread.getByTestId('comment-reply-input').fill('Q4 is safer.');
  await beaThread.getByTestId('comment-reply-submit').click();
  await expect(anaPanel.getByTestId('comment-message')).toHaveCount(2);
  await expect(anaPanel.getByTestId('comment-message').nth(1)).toContainText('Bea');
  await expect(anaPanel.getByTestId('comment-message').nth(1)).toContainText('Q4 is safer.');

  const beaPlusOne = beaThread.getByTestId('comment-plus-one');
  const anaPlusOne = anaPanel.getByTestId('comment-plus-one').first();
  await beaPlusOne.click();
  await expect(beaPlusOne).toHaveAttribute('aria-pressed', 'true');
  await expect(beaPlusOne).toContainText('1');
  await expect(anaPlusOne).toContainText('1');
  await expect(anaPlusOne).toHaveAttribute('aria-pressed', 'false');

  // Ana also adds +1 -> count 2 on both; Bea toggles hers off -> count 1.
  await anaPlusOne.click();
  await expect(anaPlusOne).toContainText('2');
  await expect(beaPlusOne).toContainText('2');
  await beaPlusOne.click();
  await expect(beaPlusOne).toHaveAttribute('aria-pressed', 'false');
  await expect(beaPlusOne).toContainText('1');
  await expect(anaPlusOne).toContainText('1');

  // Overlapping comment from Bea on "Q3 2027" + clicking thread jumps back to anchor.
  await selectEditorText(bea, 'Q3 2027');
  await bea.getByTestId('selection-comment').click();
  await beaPanel.getByTestId('comment-composer-input').fill('Overlapping note.');
  await beaPanel.getByTestId('comment-composer-submit').click();
  await expect(anaPanel.getByTestId('comment-thread')).toHaveCount(2);
  await expect(ana.getByTestId('panel-indicator')).toHaveText('2');
  await expect(editor(ana).locator('.jot-comment-overlap')).toContainText('Q3');

  // Clicking the second thread's jump button focuses it.
  await anaPanel.getByTestId('comment-thread').nth(1).getByTestId('comment-jump').click();
  await expect(anaPanel.getByTestId('comment-thread').nth(1)).toHaveAttribute(
    'data-focused',
    'true',
  );

  // Add 1 pending suggestion: dock badge sums open comments (2) + pending suggestions (1) = 3!
  await ana.getByTestId('suggest-toggle').click();
  await editor(ana).getByText('Launch checklist').click();
  await ana.keyboard.press('End');
  await ana.keyboard.type(' v2');
  await expect(ana.getByTestId('panel-indicator')).toHaveText('3');
  await expect(bea.getByTestId('panel-indicator')).toHaveText('3');
  await ana.getByTestId('suggest-toggle').click();

  // Resolve the first thread -> disappears from Open, highlight hidden, appears in Resolved, badge drops to 2.
  const firstId = (await beaPanel
    .getByTestId('comment-thread')
    .nth(0)
    .getAttribute('data-comment-id'))!;
  await beaPanel.getByTestId('comment-thread').nth(0).getByTestId('comment-resolve').click();
  await expect(anaPanel.getByTestId('comment-thread')).toHaveCount(1);
  await expect(ana.getByTestId('panel-indicator')).toHaveText('2');
  // The resolved thread's id is hidden from `data-lexical-mark-ids` in the DOM.
  await expect
    .poll(() =>
      ana.evaluate(
        (id) =>
          [...document.querySelectorAll('[data-lexical-mark-ids]')].some((el) =>
            (el.getAttribute('data-lexical-mark-ids') ?? '').split(/\s+/).includes(id),
          ),
        firstId,
      ),
    )
    .toBe(false);

  // Switch to Resolved filter -> Reopen restores the thread and its highlight in the editor!
  await anaPanel.getByTestId('comments-filter-resolved').click();
  await expect(anaPanel.getByTestId('comment-thread')).toHaveCount(1);
  await anaPanel.getByTestId('comment-resolve').click();
  await anaPanel.getByTestId('comments-filter-open').click();
  await expect(anaPanel.getByTestId('comment-thread')).toHaveCount(2);
  await expect
    .poll(() =>
      ana.evaluate(
        (id) =>
          [...document.querySelectorAll('[data-lexical-mark-ids]')].some((el) =>
            (el.getAttribute('data-lexical-mark-ids') ?? '').split(/\s+/).includes(id),
          ),
        firstId,
      ),
    )
    .toBe(true);
});

test('orphaned anchor stays visible with "Original text removed", replyable and resolvable, and undo isolates text from comments', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openNote(page, freshNoteId());
  await editor(page).click();
  await page.keyboard.type('Title line');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Remove this paragraph later.');
  // Wait past UndoManager captureTimeout so typing and subsequent edit are separate undo steps.
  await page.waitForTimeout(650);

  await selectEditorText(page, 'Remove this');
  await page.getByTestId('selection-comment').click();
  const panel = page.getByTestId('side-panel');
  await panel.getByTestId('comment-composer-input').fill('Comment before deletion');
  await panel.getByTestId('comment-composer-submit').click();
  await expect(panel.getByTestId('comment-thread')).toHaveCount(1);

  // Type a third line, then press Undo -> undoes the third line, keeping the comment intact!
  await editor(page).getByText('later.').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Ephemeral line');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(editor(page)).not.toContainText('Ephemeral line');
  await expect(editor(page).locator('[data-lexical-mark-ids]')).toContainText('Remove this');
  await expect(panel.getByTestId('comment-thread')).toHaveCount(1);

  // Delete the entire commented paragraph -> thread becomes orphaned with saved quote.
  await selectEditorText(page, 'Remove this paragraph later.');
  await page.keyboard.press('Backspace');
  const thread = panel.getByTestId('comment-thread').first();
  await expect(thread).toHaveAttribute('data-orphaned', 'true');
  await expect(thread.getByTestId('comment-orphaned')).toHaveText('Original text removed');
  await expect(thread).toContainText('Remove this');

  // Orphaned thread remains replyable and resolvable without crashing.
  await thread.getByTestId('comment-reply-input').fill('Still replyable.');
  await thread.getByTestId('comment-reply-submit').click();
  await expect(thread.getByTestId('comment-message')).toHaveCount(2);
  await thread.getByTestId('comment-resolve').click();
  await expect(panel.getByTestId('panel-comments-empty')).toContainText('Select text to comment');
});

test('⌘⌥M / Ctrl+Alt+M shortcut (AltGr ignored, blocked when 390px modal sheet open), ⌘K -> Add comment, and Suggesting/Blame interplay', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openNote(page, freshNoteId());
  await editor(page).click();
  await page.keyboard.type('First paragraph');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Second paragraph for shortcuts.');

  // Turn Blame on AND Suggesting on: commenting still works cleanly without fighting either!
  await page.getByTestId('dock').getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Show blame' }).click();
  await page.keyboard.press('Escape');
  await page.getByTestId('suggest-toggle').click();

  // Suggesting refusal hides the floating Comment chip immediately.
  await selectEditorText(page, 'Second paragraph');
  await expect(page.getByTestId('selection-comment')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('suggestion-notice')).toBeVisible();
  await expect(page.getByTestId('selection-comment')).toHaveCount(0);

  // AltGr + M must NOT trigger the comment shortcut.
  await selectEditorText(page, 'Second paragraph');
  await page.evaluate(() => {
    const event = new KeyboardEvent('keydown', {
      key: 'µ',
      code: 'KeyM',
      ctrlKey: true,
      altKey: true,
      modifierAltGraph: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(event);
  });
  await expect(page.getByTestId('side-panel')).toHaveCount(0);

  // Real ⌘⌥M / Ctrl+Alt+M opens the Comments tab composer even while Suggesting + Blame are active!
  await commentShortcut(page);
  const panel = page.getByTestId('side-panel');
  await expect(panel.getByTestId('comment-composer-input')).toBeFocused();
  await panel.getByTestId('comment-composer-input').fill('Comment via shortcut');
  await panel.getByTestId('comment-composer-submit').click();
  await expect(panel.getByTestId('comment-thread')).toHaveCount(1);
  await panel.getByTestId('panel-close').click();

  // ⌘K -> "Add comment" works cleanly too.
  await page.getByTestId('suggest-toggle').click();
  await selectEditorText(page, 'First paragraph');
  await page.keyboard.press('ControlOrMeta+k');
  const dialog = page.getByRole('dialog', { name: 'Commands' });
  await expect(dialog).toBeVisible();
  await page.keyboard.type('Add comment');
  await page.keyboard.press('Enter');
  await expect(panel.getByTestId('comment-composer-input')).toBeFocused();
  await expect(panel.getByTestId('comment-composer-quote')).toContainText('First paragraph');
  await panel.getByTestId('comment-composer-cancel').click();
  await panel.getByTestId('panel-close').click();

  // On 390px phone with modal sheet open, ⌘⌥M is blocked.
  await page.setViewportSize({ width: 390, height: 844 });
  await selectEditorText(page, 'First paragraph');
  await page.getByTestId('panel-toggle').click();
  const sheet = page.getByTestId('side-panel');
  await expect(sheet).toHaveAttribute('data-side-panel', 'sheet');
  await commentShortcut(page);
  await expect(sheet.getByTestId('comment-composer')).toHaveCount(0);
});

test('offline comment creation merges cleanly on reconnect', async ({ context, otherContext }) => {
  const id = freshNoteId();
  const ana = await namedPage(context, 'Ana', 1);
  const bea = await namedPage(otherContext, 'Bea', 3);
  await ana.setViewportSize({ width: 1440, height: 900 });
  await bea.setViewportSize({ width: 1440, height: 900 });
  await openNote(ana, id);
  await openNote(bea, id);

  await editor(ana).click();
  await ana.keyboard.type('Shared alpha and beta text.');
  await expect(editor(bea)).toContainText('Shared alpha and beta text.');

  // Ana goes offline via Work offline.
  await ana.getByTestId('status-pill').click();
  await expect(ana.getByTestId('status-pill')).toHaveText('Offline');

  // Ana comments on "alpha" offline while Bea comments on "beta" online.
  await selectEditorText(ana, 'alpha');
  await ana.getByTestId('selection-comment').click();
  await ana.getByTestId('comment-composer-input').fill('Offline comment on alpha');
  await ana.getByTestId('comment-composer-submit').click();
  await expect(ana.getByTestId('comment-thread')).toHaveCount(1);

  await selectEditorText(bea, 'beta');
  await bea.getByTestId('selection-comment').click();
  await bea.getByTestId('comment-composer-input').fill('Online comment on beta');
  await bea.getByTestId('comment-composer-submit').click();
  await expect(bea.getByTestId('comment-thread')).toHaveCount(1);

  // Ana reconnects -> both comments and anchors merge cleanly on both windows!
  await ana.getByRole('button', { name: 'Reconnect' }).click();
  await expect(ana.getByTestId('comment-thread')).toHaveCount(2, { timeout: 15_000 });
  await expect(bea.getByTestId('comment-thread')).toHaveCount(2, { timeout: 15_000 });
  await expect(editor(ana).locator('[data-lexical-mark-ids]')).toHaveCount(2);
  await expect(editor(bea).locator('[data-lexical-mark-ids]')).toHaveCount(2);
});

test('read-only and full notes disable comment writes cleanly', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1440, height: 900 });

  // 1. Read-only note (written by a newer schema version) with an existing comment thread.
  const roId = freshNoteId();
  const written = seedYState(
    { extensions: [RichTextExtension], schemaVersion: SCHEMA_VERSION + 1, onWarn: null },
    () => {
      $getRoot().append($createParagraphNode().append($createTextNode('Read only content here.')));
    },
  );
  await writeRawNote(baseURL!, roId, (doc) => {
    Y.applyUpdate(doc, written);
    const root = doc.get('jot-comments');
    const thread = new Y.Node();
    root.setAttr('cReadOnlyThread1234567', thread);
    thread.setAttr('p', 'ana');
    thread.setAttr('t', Math.floor(Date.now() / 1000));
    thread.setAttr('q', 'Read only');
    const replies = new Y.Node();
    thread.setAttr('replies', replies);
    replies.push([{ id: 'r1', p: 'ana', t: Math.floor(Date.now() / 1000), b: 'Existing note' }]);
    thread.setAttr('reactions', new Y.Node());
  });
  await page.goto(`/n/${roId}`);
  await expect(page.getByTestId('status-pill')).toHaveText('Read only');

  // Selecting text shows NO floating Comment chip.
  await selectEditorText(page, 'Read only');
  await expect(page.getByTestId('selection-comment')).toHaveCount(0);

  // Existing thread is readable in Comments tab, but Resolve, +1 and Reply are disabled/hidden.
  await page.getByTestId('panel-toggle').click();
  const panel = page.getByTestId('side-panel');
  const thread = panel.getByTestId('comment-thread').first();
  await expect(thread).toContainText('Existing note');
  await expect(thread.getByTestId('comment-resolve')).toBeDisabled();
  await expect(thread.getByTestId('comment-plus-one')).toBeDisabled();
  await expect(thread.getByTestId('comment-reply-form')).toHaveCount(0);

  // 2. Full note (2 MB cap): pushing past the cap makes the note full and disables comment writes.
  const fullId = freshNoteId();
  await writeRawNote(baseURL!, fullId, (doc) => {
    doc.get('filler').insert(0, 'a'.repeat(950_000));
    const root = doc.get('jot-comments');
    const t = new Y.Node();
    root.setAttr('cFullNoteThread1234567', t);
    t.setAttr('p', 'ana');
    t.setAttr('t', Math.floor(Date.now() / 1000));
    t.setAttr('q', 'Full note');
    const r = new Y.Node();
    t.setAttr('replies', r);
    r.push([{ id: 'r1', p: 'ana', t: Math.floor(Date.now() / 1000), b: 'Before cap' }]);
    t.setAttr('reactions', new Y.Node());
  });
  await writeRawNote(baseURL!, fullId, (doc) => doc.get('filler').insert(0, 'b'.repeat(950_000)));
  await writeRawNote(baseURL!, fullId, (doc) => doc.get('filler').insert(0, 'c'.repeat(80_000)));
  await openNote(page, fullId);
  await page.evaluate(() => {
    const element = document.querySelector('[data-testid="editor"]') as HTMLElement & {
      __lexicalEditor: {
        parseEditorState(json: string): unknown;
        setEditorState(state: unknown): void;
      };
    };
    const lexical = element.__lexicalEditor;
    lexical.setEditorState(
      lexical.parseEditorState(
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
                    text: 'too much '.repeat(4_000),
                  },
                ],
              },
            ],
          },
        }),
      ),
    );
  });
  await expect(page.getByTestId('status-pill')).toHaveText('Note full', { timeout: 15_000 });
  await page.getByTestId('panel-toggle').click();
  await expect(panel.getByTestId('comment-resolve').first()).toBeDisabled();
  await expect(panel.getByTestId('comment-plus-one').first()).toBeDisabled();
  await expect(panel.getByTestId('comment-reply-form')).toHaveCount(0);
});

test('Ask AI on partially commented inline code preserves valid Markdown and keeps anchor on the commented word', async ({
  context,
}) => {
  const page = await withFakeModel(context, {
    availability: 'available',
    reply: 'Execute `npm install` today',
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await openNote(page, freshNoteId());

  await editor(page).click();
  await page.keyboard.type('Run `npm install` now');
  await expect(editor(page).locator('code')).toHaveText('npm install');

  // Comment only on "install" inside `npm install`.
  await selectEditorText(page, 'install');
  await page.getByTestId('selection-comment').click();
  await page.getByTestId('comment-composer-input').fill('Pin package version?');
  await page.getByTestId('comment-composer-submit').click();
  await expect(editor(page).locator('[data-lexical-mark-ids]')).toHaveText('install');

  // Place caret in the paragraph and run Ask AI.
  await editor(page).getByText('Run').click();
  await page.getByRole('button', { name: 'Ask AI' }).click();
  await page.getByTestId('ask-input').fill('rephrase');
  await page.keyboard.press('Enter');

  await expect(editor(page)).toContainText('Execute npm install today');
  await expect(editor(page)).not.toContainText('``');
  await expect(editor(page).locator('code')).toHaveText(['npm ', 'install']);
  await expect(editor(page).locator('[data-lexical-mark-ids]')).toHaveText('install');

  const log = await page.evaluate(() => (window as unknown as { __ai: ModelLog }).__ai);
  expect(log.prompts[0]).toContain('Run `npm install` now');
  expect(log.prompts[0]).not.toContain('``');
});

test('review regressions: IME Enter, dismissed composer at 1440 & 390, blur to dock, concurrent reply draft, same anchor under wrong filter, ⌘K collapsed caret', async ({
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
  await ana.keyboard.type('Alpha beta gamma line.');
  await expect(editor(bea)).toContainText('Alpha beta gamma line.');

  // 1. Blur from editor to dock keeps the floating Comment chip hidden.
  await selectEditorText(ana, 'Alpha');
  await expect(ana.getByTestId('selection-comment')).toBeVisible();
  await ana.getByTestId('panel-toggle').focus();
  await expect(ana.getByTestId('selection-comment')).toHaveCount(0);

  // 2. Dismissing composer via panel close at 1440px clears stale draft so Comment chip works again.
  await selectEditorText(ana, 'Alpha');
  await ana.getByTestId('selection-comment').click();
  await expect(ana.getByTestId('comment-composer')).toBeVisible();
  await ana.getByTestId('panel-close').click();
  await selectEditorText(ana, 'beta');
  await expect(ana.getByTestId('selection-comment')).toBeVisible();

  // 3. Same on 390px modal sheet: closing sheet clears stale draft so Comment chip works again.
  await ana.setViewportSize({ width: 390, height: 844 });
  await selectEditorText(ana, 'beta');
  await ana.getByTestId('selection-comment').click();
  await expect(ana.getByTestId('comment-composer')).toBeVisible();
  await ana.getByTestId('panel-close').click();
  await selectEditorText(ana, 'gamma');
  await expect(ana.getByTestId('selection-comment')).toBeVisible();
  await ana.setViewportSize({ width: 1440, height: 900 });

  // 4. IME Enter does not submit unfinished new comment or reply.
  await selectEditorText(ana, 'Alpha');
  await ana.getByTestId('selection-comment').click();
  const composerInput = ana.getByTestId('comment-composer-input');
  await composerInput.fill('日本語');
  await composerInput.evaluate((el) => {
    const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'isComposing', { value: true });
    Object.defineProperty(ev, 'keyCode', { value: 229 });
    el.dispatchEvent(ev);
  });
  await expect(ana.getByTestId('comment-composer')).toBeVisible();
  await expect(ana.getByTestId('comment-thread')).toHaveCount(0);

  // Submit the real comment now.
  await ana.getByTestId('comment-composer-submit').click();
  const anaPanel = ana.getByTestId('side-panel');
  await expect(anaPanel.getByTestId('comment-thread')).toHaveCount(1);
  await expect(bea.locator('[data-lexical-mark-ids]')).toContainText('Alpha');

  // IME Enter on reply input must not submit either.
  const replyInput = anaPanel.getByTestId('comment-reply-input').first();
  await replyInput.fill('Unfinished reply');
  await replyInput.evaluate((el) => {
    const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'isComposing', { value: true });
    Object.defineProperty(ev, 'keyCode', { value: 229 });
    el.dispatchEvent(ev);
  });
  await expect(anaPanel.getByTestId('comment-message')).toHaveCount(1);

  // 5. Clicking the same anchor while viewing Resolved switches filter back to Open!
  await anaPanel.getByTestId('comments-filter-resolved').click();
  await expect(anaPanel.getByTestId('comment-thread')).toHaveCount(0);
  await editor(ana).locator('[data-lexical-mark-ids]').first().click();
  await expect(anaPanel.getByTestId('comments-filter-open')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(anaPanel.getByTestId('comment-thread')).toHaveCount(1);
  // And the unfinished reply text is STILL preserved across filter switches!
  await expect(anaPanel.getByTestId('comment-reply-input').first()).toHaveValue('Unfinished reply');

  // 6. Concurrent resolution by Bea preserves Ana's unfinished reply when Ana checks Resolved!
  await bea.getByTestId('panel-toggle').click();
  await bea.getByTestId('comment-resolve').first().click();
  await expect(anaPanel.getByTestId('comment-thread')).toHaveCount(0);
  await anaPanel.getByTestId('comments-filter-resolved').click();
  await expect(anaPanel.getByTestId('comment-thread')).toHaveCount(1);
  await expect(anaPanel.getByTestId('comment-reply-input').first()).toHaveValue('Unfinished reply');

  // 7. ⌘K -> Add comment with collapsed caret returns focus to the editor (never <body>).
  await anaPanel.getByTestId('panel-close').click();
  await editor(ana).getByText('gamma').click();
  await ana.keyboard.press('End');
  await ana.keyboard.press('ControlOrMeta+k');
  await ana.keyboard.type('Add comment');
  await ana.keyboard.press('Enter');
  await expect(ana.getByTestId('comment-status')).toContainText('Select text to comment first.');
  await expect(editor(ana)).toBeFocused();
});
