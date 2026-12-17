import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';

import { editor, expect, freshNoteId, openNote, test } from './helpers';

/** Sets this context's display name (stored in localStorage as jot:name / jot:color). */
async function setUserName(context: import('@playwright/test').BrowserContext, name: string) {
  await context.addInitScript((displayName) => {
    localStorage.setItem('jot:name', displayName);
    localStorage.setItem('jot:color', '1');
  }, name);
}

test('snapshot link round-trip: rich note with blame, suggestion and comment -> read-only /s# -> Edit a copy', async ({
  newContext,
}) => {
  const anaContext = await newContext({
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  await setUserName(anaContext, 'Ana');
  const ana = await anaContext.newPage();

  const noteId = freshNoteId();
  await openNote(ana, noteId);
  await editor(ana).click();
  await ana.keyboard.type('Launch checklist');
  await ana.keyboard.press('Enter');
  await ana.keyboard.type('Ship portable snapshots cleanly');

  // Add a comment on "portable".
  await ana.evaluate(() => {
    const root = document.querySelector('[data-testid="editor"]')!;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node: Text | null;
    while ((node = walker.nextNode() as Text | null)) {
      const idx = node.data.indexOf('portable');
      if (idx >= 0) {
        const range = document.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + 'portable'.length);
        const sel = window.getSelection()!;
        sel.removeAllRanges();
        sel.addRange(range);
        return;
      }
    }
    throw new Error('text not found');
  });
  await ana.getByTestId('selection-comment').click();
  await ana.getByTestId('comment-composer-input').fill('Looks great!');
  await ana.getByTestId('comment-composer-submit').click();
  await expect(ana.getByTestId('comment-thread')).toHaveCount(1);
  await ana.getByTestId('panel-close').click();

  // Switch to Suggesting mode and type a suggestion.
  await ana.getByTestId('suggest-toggle').click();
  await editor(ana).click();
  await ana.keyboard.press('End');
  await ana.keyboard.type(' today');
  await expect(ana.getByTestId('suggest-badge')).toHaveText('1');
  await expect(ana.getByTestId('status-pill')).toHaveText('Saved', { timeout: 10_000 });

  // Copy snapshot link from ⋯.
  await ana.getByTestId('dock').getByRole('button', { name: 'More' }).click();
  await ana.getByTestId('copy-snapshot-link').click();
  await expect(ana.getByTestId('snapshot-notice')).toHaveText('Snapshot link copied');
  const snapshotUrl = await ana.evaluate(() => navigator.clipboard.readText());
  expect(snapshotUrl).toMatch(/\/s#[A-Za-z0-9_-]+$/);

  // Open /s#... in a fresh browser context (viewer is NOT Ana) and assert ZERO API WebSockets!
  const viewerContext = await newContext();
  await setUserName(viewerContext, 'Bea');
  const viewer = await viewerContext.newPage();
  const wsUrls: string[] = [];
  viewer.on('websocket', (ws) => {
    if (ws.url().includes('/api/')) {
      wsUrls.push(ws.url());
    }
  });

  await viewer.goto(snapshotUrl);
  await expect(viewer.getByTestId('snapshot-pill')).toHaveText('Snapshot · read-only');
  await expect(viewer.getByTestId('snapshot-pill')).toHaveAttribute(
    'title',
    /Read-only snapshot · /,
  );
  await expect(viewer.getByTestId('edit-copy-button')).toHaveText('Edit a copy');

  // Rich text is rendered read-only and typing changes nothing.
  await expect(editor(viewer)).toContainText('Launch checklist');
  await expect(editor(viewer)).toContainText('Ship portable snapshots cleanly');
  await expect(editor(viewer)).toContainText('today');
  await expect(editor(viewer)).toHaveAttribute('aria-readonly', 'true');
  await expect(editor(viewer)).toHaveAttribute('contenteditable', 'false');
  await editor(viewer).click();
  await viewer.keyboard.type('SHOULD NOT APPEAR');
  await expect(editor(viewer)).not.toContainText('SHOULD NOT APPEAR');

  // Blame is toggleable in ⋯ and credits Ana (never "You").
  await viewer.getByTestId('dock').getByRole('button', { name: 'More' }).click();
  await viewer.getByRole('menuitemcheckbox', { name: 'Show blame' }).click();
  await viewer.keyboard.press('Escape');
  await expect(viewer.getByTestId('blame-chip')).toBeVisible();
  await expect(viewer.getByTestId('blame-name').first()).toHaveText('Ana');

  // Side panel shows Comments (writes disabled) and Suggestions (Accept/Reject disabled),
  // and omits AI from its toggle/landmark label.
  const snapshotToggle = viewer.getByTestId('panel-toggle');
  await expect(snapshotToggle).toHaveAttribute('aria-label', 'Comments and Suggestions');
  await snapshotToggle.hover();
  await expect(viewer.getByTestId('dock').getByRole('tooltip')).toHaveText(
    'Comments and Suggestions',
  );
  await snapshotToggle.click();
  await expect(viewer.getByTestId('side-panel')).toHaveAttribute(
    'aria-label',
    'Comments and Suggestions',
  );
  await expect(viewer.getByTestId('panel-tab-ai')).toHaveCount(0);
  const thread = viewer.getByTestId('comment-thread');
  await expect(thread).toHaveCount(1);
  await expect(thread).toContainText('Looks great!');
  await expect(thread).toContainText('Ana');
  await expect(thread.getByTestId('comment-resolve')).toBeDisabled();
  await expect(thread.getByTestId('comment-plus-one')).toBeDisabled();
  await expect(thread.getByTestId('comment-reply-form')).toHaveCount(0);

  await viewer.getByTestId('panel-tab-suggestions').click();
  const suggestion = viewer.getByTestId('panel-suggestion');
  await expect(suggestion).toHaveCount(1);
  await expect(suggestion).toContainText('Ana');
  await expect(suggestion).toContainText('today');
  await expect(suggestion.getByTestId('panel-suggestion-accept')).toBeDisabled();
  await expect(suggestion.getByTestId('panel-suggestion-reject')).toBeDisabled();

  // Zero WebSockets opened on /s#...
  expect(wsUrls).toEqual([]);

  // Click "Edit a copy" -> forks into a fresh live /n/<id> note, editable and synced!
  await viewer.getByTestId('edit-copy-button').click();
  await expect(viewer).toHaveURL(/\/n\/[\w-]{22}$/, { timeout: 15_000 });
  expect(viewer.url()).not.toContain(noteId);
  await expect(viewer.getByTestId('status-pill')).toHaveText('Saved', { timeout: 15_000 });
  await expect(editor(viewer)).toContainText('Launch checklist');
  await expect(editor(viewer)).toContainText('Ship portable snapshots cleanly');

  // Imported comments & suggestions stay intact, attributed to Ana (not "You"), and editable!
  await viewer.getByTestId('panel-toggle').click();
  await expect(viewer.getByTestId('comment-thread')).toContainText('Looks great!');
  await expect(viewer.getByTestId('comment-thread')).toContainText('Ana');
  await expect(viewer.getByTestId('comment-resolve')).toBeEnabled();
  await viewer.getByTestId('panel-tab-suggestions').click();
  await expect(viewer.getByTestId('panel-suggestion')).toContainText('Ana');
  await expect(viewer.getByTestId('panel-suggestion-accept')).toBeEnabled();
  await viewer.getByTestId('panel-close').click();

  // Edit the forked note and verify a second browser sees both imported and new text via the room.
  await editor(viewer).click();
  await viewer.keyboard.press('End');
  await viewer.keyboard.press('Enter');
  await viewer.keyboard.type('Edited after fork');
  await expect(viewer.getByTestId('status-pill')).toHaveText('Saved', { timeout: 10_000 });

  const peerContext = await newContext();
  const peer = await peerContext.newPage();
  await peer.goto(viewer.url());
  await expect(editor(peer)).toContainText('Launch checklist', { timeout: 15_000 });
  await expect(editor(peer)).toContainText('Edited after fork', { timeout: 15_000 });
});

test('export .jot and import via landing left fan card (picker + drag-and-drop) and ⋯ menu', async ({
  newContext,
}) => {
  const ctx = await newContext();
  const page = await ctx.newPage();

  // Create and export a .jot file.
  const originalId = freshNoteId();
  await openNote(page, originalId);
  await editor(page).click();
  await page.keyboard.type('Portable backup title');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Carried inside a single file.');
  await expect(page.getByTestId('status-pill')).toHaveText('Saved', { timeout: 10_000 });

  await page.getByTestId('dock').getByRole('button', { name: 'More' }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('export-jot').click(),
  ]);
  expect(download.suggestedFilename()).toBe('portable-backup-title.jot');
  const filePath = await download.path();
  expect(filePath).not.toBeNull();
  const bytes = readFileSync(filePath!);
  expect(bytes.subarray(0, 4).toString('ascii')).toBe('JOT1');

  // 1. Import via landing page left fan card click-picker.
  const landingCtx = await newContext();
  const landing = await landingCtx.newPage();
  await landing.goto('/');

  // Invalid file shows calm accessible inline error without navigating.
  await landing.getByTestId('landing-import-input').setInputFiles({
    name: 'bad.jot',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from('not a jot file'),
  });
  await expect(landing.getByTestId('import-error')).toHaveAttribute('role', 'alert');
  await expect(landing.getByTestId('import-error')).toContainText("doesn't look like a .jot file");
  await expect(landing).toHaveURL('/');

  // Valid .jot via click-picker opens a fresh live /n/<id>.
  await landing.getByTestId('landing-import-input').setInputFiles({
    name: 'portable-backup-title.jot',
    mimeType: 'application/octet-stream',
    buffer: bytes,
  });
  await expect(landing).toHaveURL(/\/n\/[\w-]{22}$/, { timeout: 15_000 });
  expect(landing.url()).not.toContain(originalId);
  await expect(landing.getByTestId('status-pill')).toHaveText('Saved', { timeout: 15_000 });
  await expect(editor(landing)).toContainText('Portable backup title');
  await expect(editor(landing)).toContainText('Carried inside a single file.');

  // 2. Import via landing page drag-and-drop on the left fan card.
  await landing.goto('/');
  const importCard = landing.getByTestId('import-card');
  const payload = [...bytes];
  await importCard.evaluate((el, raw) => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(raw)], 'drop.jot', { type: 'application/octet-stream' }));
    el.dispatchEvent(
      new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }),
    );
  }, payload);
  await expect(importCard).toHaveAttribute('data-dragging', 'true');
  await importCard.evaluate((el, raw) => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(raw)], 'drop.jot', { type: 'application/octet-stream' }));
    el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, payload);
  await expect(landing).toHaveURL(/\/n\/[\w-]{22}$/, { timeout: 15_000 });
  await expect(landing.getByTestId('status-pill')).toHaveText('Saved', { timeout: 15_000 });
  await expect(editor(landing)).toContainText('Portable backup title');

  // 3. Import via ⋯ inside an open live note: opens a FRESH note and never overwrites the open one.
  const openUrl = landing.url();
  await editor(landing).click();
  await landing.keyboard.press('End');
  await landing.keyboard.type(' Extra line on current note.');
  await expect(landing.getByTestId('status-pill')).toHaveText('Saved', { timeout: 10_000 });

  // Invalid file via ⋯ shows error notice and stays on current note.
  await landing.getByTestId('import-jot-input').setInputFiles({
    name: 'bad.jot',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from('JOT1bad-yjs'),
  });
  await expect(landing.getByTestId('snapshot-notice')).toContainText('damaged');
  expect(landing.url()).toBe(openUrl);

  // Valid file via ⋯ navigates to a brand-new /n/<id>.
  await landing.getByTestId('import-jot-input').setInputFiles({
    name: 'portable-backup-title.jot',
    mimeType: 'application/octet-stream',
    buffer: bytes,
  });
  await expect.poll(() => landing.url()).not.toBe(openUrl);
  await expect(landing).toHaveURL(/\/n\/[\w-]{22}$/);
  await expect(landing.getByTestId('status-pill')).toHaveText('Saved', { timeout: 15_000 });
  await expect(editor(landing)).not.toContainText('Extra line on current note.');
  await expect(editor(landing)).toContainText('Portable backup title');

  // Original note still has its extra line untouched.
  await landing.goto(openUrl);
  await expect(editor(landing)).toContainText('Extra line on current note.', { timeout: 15_000 });
});

test('empty, corrupt and oversized /s#... URLs render a calm error state with zero WebSockets', async ({
  page,
}) => {
  const wsUrls: string[] = [];
  page.on('websocket', (ws) => {
    if (ws.url().includes('/api/')) {
      wsUrls.push(ws.url());
    }
  });

  for (const [path, heading] of [
    ['/s', 'This snapshot link is empty.'],
    ['/s#not-valid-base64!!!', "This snapshot can't be opened."],
    ['/s#AAAA', "This snapshot can't be opened."],
  ] as const) {
    await page.goto(path);
    await expect(page.getByTestId('snapshot-error')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
    await expect(page.getByRole('link', { name: 'Start a new note' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Go to jot' })).toBeVisible();
  }

  expect(wsUrls).toEqual([]);
});

test('high-ratio deflate zip bomb (~100 MB) rejects quickly without inflating whole bomb', async ({
  page,
}) => {
  const wsUrls: string[] = [];
  page.on('websocket', (ws) => {
    if (ws.url().includes('/api/')) {
      wsUrls.push(ws.url());
    }
  });
  const compressed = deflateRawSync(Buffer.alloc(100 * 1024 * 1024));
  expect(compressed.byteLength).toBeLessThan(150_000);
  const fragment = compressed.toString('base64url');

  const started = Date.now();
  await page.goto(`/s#${fragment}`);
  await expect(page.getByTestId('snapshot-error')).toBeVisible({ timeout: 5_000 });
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('This snapshot is too large.');
  expect(Date.now() - started).toBeLessThan(5_000);
  expect(wsUrls).toEqual([]);
});

test('pre-sync .jot import and Edit a copy survive reload while WebSocket is blocked', async ({
  newContext,
}) => {
  // 1. Create a real note, export .jot AND capture its /s#... snapshot link.
  const srcCtx = await newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
  const src = await srcCtx.newPage();
  await openNote(src, freshNoteId());
  await editor(src).click();
  await src.keyboard.type('Durable offline import');
  await src.keyboard.press('Enter');
  await src.keyboard.type('Survives reload before first sync.');
  await expect(src.getByTestId('status-pill')).toHaveText('Saved', { timeout: 10_000 });

  await src.getByTestId('dock').getByRole('button', { name: 'More' }).click();
  const [download] = await Promise.all([
    src.waitForEvent('download'),
    src.getByTestId('export-jot').click(),
  ]);
  const jotBytes = readFileSync((await download.path())!);

  await src.getByTestId('dock').getByRole('button', { name: 'More' }).click();
  await src.getByTestId('copy-snapshot-link').click();
  await expect(src.getByTestId('snapshot-notice')).toHaveText('Snapshot link copied');
  const snapshotUrl = await src.evaluate(() => navigator.clipboard.readText());

  // 2. Import .jot via landing page while WS is blocked -> reload -> unblock WS -> syncs!
  const ctxA = await newContext();
  const pageA = await ctxA.newPage();
  let blockA = true;
  await pageA.routeWebSocket(/\/api\/n\/.*\/ws/, (ws) => {
    if (blockA) {
      ws.close();
      return;
    }
    ws.connectToServer();
  });
  await pageA.goto('/');
  await pageA.getByTestId('landing-import-input').setInputFiles({
    name: 'durable.jot',
    mimeType: 'application/octet-stream',
    buffer: jotBytes,
  });
  await expect(pageA).toHaveURL(/\/n\/[\w-]{22}$/, { timeout: 15_000 });
  await expect(pageA.getByTestId('import-pending-notice')).toBeVisible({ timeout: 10_000 });

  // Reload while WS is STILL blocked: IndexedDB keeps the staged import!
  await pageA.reload();
  await expect(pageA.getByTestId('import-pending-notice')).toBeVisible({ timeout: 10_000 });

  // Unblock WS: the note connects, syncs the full imported payload, and clears the notice!
  blockA = false;
  await expect(pageA.getByTestId('status-pill')).toHaveText('Saved', { timeout: 15_000 });
  await expect(pageA.getByTestId('import-pending-notice')).toHaveCount(0);
  await expect(editor(pageA)).toContainText('Durable offline import');
  await expect(editor(pageA)).toContainText('Survives reload before first sync.');

  // 3. "Edit a copy" from /s#... while WS is blocked -> reload -> unblock WS -> syncs!
  const ctxB = await newContext();
  const pageB = await ctxB.newPage();
  let blockB = true;
  await pageB.routeWebSocket(/\/api\/n\/.*\/ws/, (ws) => {
    if (blockB) {
      ws.close();
      return;
    }
    ws.connectToServer();
  });
  await pageB.goto(snapshotUrl);
  await expect(pageB.getByTestId('edit-copy-button')).toBeVisible();
  await pageB.getByTestId('edit-copy-button').click();
  await expect(pageB).toHaveURL(/\/n\/[\w-]{22}$/, { timeout: 15_000 });
  await expect(pageB.getByTestId('import-pending-notice')).toBeVisible({ timeout: 10_000 });

  await pageB.reload();
  await expect(pageB.getByTestId('import-pending-notice')).toBeVisible({ timeout: 10_000 });

  blockB = false;
  await expect(pageB.getByTestId('status-pill')).toHaveText('Saved', { timeout: 15_000 });
  await expect(pageB.getByTestId('import-pending-notice')).toHaveCount(0);
  await expect(editor(pageB)).toContainText('Durable offline import');
  await expect(editor(pageB)).toContainText('Survives reload before first sync.');
});

test('non-durable pre-sync import (IndexedDB throwing) warns tab-only and guards beforeunload until synced', async ({
  newContext,
}) => {
  // Export a real .jot file from a normal context.
  const srcCtx = await newContext();
  const src = await srcCtx.newPage();
  await openNote(src, freshNoteId());
  await editor(src).click();
  await src.keyboard.type('Memory-only import');
  await expect(src.getByTestId('status-pill')).toHaveText('Saved', { timeout: 10_000 });

  await src.getByTestId('dock').getByRole('button', { name: 'More' }).click();
  const [download] = await Promise.all([
    src.waitForEvent('download'),
    src.getByTestId('export-jot').click(),
  ]);
  const jotBytes = readFileSync((await download.path())!);

  // Open a context where indexedDB.open throws and WebSocket is blocked.
  const ctx = await newContext();
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    Object.defineProperty(window, 'indexedDB', {
      configurable: true,
      value: {
        open() {
          throw new Error('IndexedDB unavailable');
        },
      },
    });
  });
  let block = true;
  await page.routeWebSocket(/\/api\/n\/.*\/ws/, (ws) => {
    if (block) {
      ws.close();
      return;
    }
    ws.connectToServer();
  });

  await page.goto('/');
  await page.getByTestId('landing-import-input').setInputFiles({
    name: 'tab-only.jot',
    mimeType: 'application/octet-stream',
    buffer: jotBytes,
  });
  await expect(page).toHaveURL(/\/n\/[\w-]{22}$/, { timeout: 15_000 });

  // Shows explicit tab-only warning while waiting to connect.
  const notice = page.getByTestId('import-pending-notice');
  await expect(notice).toBeVisible({ timeout: 10_000 });
  await expect(notice).toContainText('Kept in this tab only until connected');

  // beforeunload leave guard is active while the non-durable import is pending!
  const preventedWhilePending = await page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(preventedWhilePending).toBe(true);

  // Unblocking WebSocket syncs the note, removes the warning, and clears the leave guard.
  block = false;
  await expect(page.getByTestId('status-pill')).toHaveText('Saved', { timeout: 15_000 });
  await expect(notice).toHaveCount(0);
  await expect(editor(page)).toContainText('Memory-only import');

  const preventedAfterSync = await page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(preventedAfterSync).toBe(false);
});

test('fallback offers one-click .jot download when snapshot link cannot be built', async ({
  newContext,
}) => {
  const ctx = await newContext();
  await ctx.addInitScript(() => {
    // Simulate a browser without CompressionStream to exercise the one-click fallback.
    Object.defineProperty(window, 'CompressionStream', { value: undefined });
  });
  const page = await ctx.newPage();
  await openNote(page, freshNoteId());
  await editor(page).click();
  await page.keyboard.type('Fallback note');
  await expect(page.getByTestId('status-pill')).toHaveText('Saved', { timeout: 10_000 });

  await page.getByTestId('dock').getByRole('button', { name: 'More' }).click();
  await page.getByTestId('copy-snapshot-link').click();
  await expect(page.getByTestId('snapshot-fallback')).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('snapshot-fallback-download').click(),
  ]);
  expect(download.suggestedFilename()).toBe('fallback-note.jot');
  await expect(page.getByTestId('snapshot-fallback')).toBeHidden();
});
