import { type BrowserContext, type Page } from '@playwright/test';

import * as Y from '@y/y';

import { editor, expect, freshNoteId, openNote, test } from './helpers';
import { readRawNote, writeRawNote } from './raw-client';

/**
 * Local edits (D38): every edit the server hasn't taken is kept in this
 * browser's IndexedDB, and the note opens with it next time, whichever way
 * the page went: a reload, a closed tab, in-app navigation. No leave prompt
 * unless this device can't keep them; old copies expire after 90 days; ⋯ →
 * Local copies clears them all.
 */

const pill = (page: Page) => page.getByTestId('status-pill');

async function appendLine(page: Page, text: string) {
  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type(text);
}

/** Each update is stored as it is made; a person closes a moment after typing. */
async function settleWrites(page: Page) {
  await page.waitForTimeout(500);
}

function noteText(state: Uint8Array): string {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return JSON.stringify(doc.get('lexical-y').toJSON());
}

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

/** The rows this browser's store holds for note `id` (0 when it has none). */
function storedRows(page: Page, id: string): Promise<number> {
  return page.evaluate(async (id) => {
    const names = (await indexedDB.databases()).map((database) => database.name);
    if (!names.includes('lexical-y-offline')) {
      return 0;
    }
    return new Promise<number>((resolve, reject) => {
      const open = indexedDB.open('lexical-y-offline');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const request = db
          .transaction('updates')
          .objectStore('updates')
          .count(IDBKeyRange.bound([id], [id, []]));
        request.onsuccess = () => {
          db.close();
          resolve(request.result);
        };
        request.onerror = () => reject(request.error);
      };
    });
  }, id);
}

/**
 * Sockets to the note server that can be refused (the server unreachable)
 * while the page itself still loads: a reload with no way to sync.
 */
async function blockableSockets(context: BrowserContext) {
  const state = { blocked: false };
  await context.routeWebSocket(/\/api\/n\//, (ws) => {
    if (state.blocked) {
      ws.close({ code: 4000, reason: 'blocked by the test' });
      return;
    }
    ws.connectToServer();
  });
  return state;
}

/** Leaves the note without asking: a closed tab, with any leave prompt recorded. */
async function closeAndRecordPrompts(page: Page): Promise<string[]> {
  // A single-process browser ends with its last page: keep one open.
  if (page.context().pages().length === 1) {
    await page.context().newPage();
  }
  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.type());
    void dialog.dismiss();
  });
  // With runBeforeUnload, close() returns before the page has gone.
  const closed = page.waitForEvent('close');
  await page.close({ runBeforeUnload: true });
  await closed;
  return dialogs;
}

/** A note with a line typed while offline, then the tab closed: a local copy. */
async function leaveLocalCopy(context: BrowserContext, text: string): Promise<string> {
  const id = freshNoteId();
  const page = await context.newPage();
  await openNote(page, id);
  await context.setOffline(true);
  await appendLine(page, text);
  await expect(pill(page)).toHaveText('Offline · saved on this device');
  await settleWrites(page);
  expect(await closeAndRecordPrompts(page)).toEqual([]);
  await context.setOffline(false);
  return id;
}

test('offline, type, reload, then reconnect: the edit merges into the note', async ({
  context,
  otherContext,
  baseURL,
}) => {
  const sockets = await blockableSockets(context);
  const id = freshNoteId();
  const page = await context.newPage();
  await openNote(page, id);
  await editor(page).click();
  await page.keyboard.type('Shared start');
  await expect(pill(page)).toHaveText(/^Saved · /);

  sockets.blocked = true;
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await appendLine(page, 'Typed with no server');
  await expect(pill(page)).toHaveText('Offline · saved on this device');
  await settleWrites(page);

  const dialogs: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.type());
    void dialog.dismiss();
  });
  // The page reloads with the server still out of reach, then it comes back.
  await page.reload();
  expect(dialogs).toEqual([]);
  await expect(pill(page)).toHaveText('Connecting…');
  expect(noteText(await readRawNote(baseURL!, id))).not.toContain('Typed with no server');
  sockets.blocked = false;
  await expect(pill(page)).toHaveText(/^Saved · /, { timeout: 30_000 });
  await expect(editor(page)).toContainText('Typed with no server');
  await expect
    .poll(async () => noteText(await readRawNote(baseURL!, id)))
    .toContain('Typed with no server');
  const other = await otherContext.newPage();
  await openNote(other, id);
  await expect(editor(other)).toContainText('Shared start');
  await expect(editor(other)).toContainText('Typed with no server');
});

test('offline, type, close the tab, reopen online: the edit is replayed, once', async ({
  context,
  otherContext,
  baseURL,
}) => {
  const id = await leaveLocalCopy(context, 'Typed before closing');
  expect(noteText(await readRawNote(baseURL!, id))).not.toContain('Typed before closing');

  const page = await context.newPage();
  await openNote(page, id);
  await expect(editor(page)).toContainText('Typed before closing');
  await expect
    .poll(async () => noteText(await readRawNote(baseURL!, id)))
    .toContain('Typed before closing');
  // The copy goes once the server holds it (a few seconds of quiet).
  await expect.poll(() => storedRows(page, id), { timeout: 15_000 }).toBe(0);

  // Never twice: two more opens apply nothing again.
  await page.reload();
  await expect(pill(page)).toHaveText(/^Synced · /, { timeout: 15_000 });
  await page.reload();
  await expect(pill(page)).toHaveText(/^Synced · /, { timeout: 15_000 });
  await expect(editor(page).getByText('Typed before closing')).toHaveCount(1);
  expect(count(noteText(await readRawNote(baseURL!, id)), 'Typed before closing')).toBe(1);
  const other = await otherContext.newPage();
  await openNote(other, id);
  await expect(editor(other).getByText('Typed before closing')).toHaveCount(1);
});

test('reopened twice before it syncs, a copy still applies once', async ({ context, baseURL }) => {
  const id = await leaveLocalCopy(context, 'Opened twice offline');
  const sockets = await blockableSockets(context);
  sockets.blocked = true;
  const page = await context.newPage();
  await page.goto(`/n/${id}`);
  await expect(pill(page)).toHaveText('Connecting…');
  await page.reload();
  await expect(pill(page)).toHaveText('Connecting…');
  sockets.blocked = false;
  await expect(pill(page)).toHaveText(/^Saved · /, { timeout: 30_000 });
  await expect(editor(page).getByText('Opened twice offline')).toHaveCount(1);
  await expect
    .poll(async () => count(noteText(await readRawNote(baseURL!, id)), 'Opened twice offline'))
    .toBe(1);
});

test('in-app navigation with unsynced edits loses nothing: New note, then Back', async ({
  context,
  otherContext,
  baseURL,
}) => {
  const id = freshNoteId();
  const page = await context.newPage();
  await openNote(page, id);
  await context.setOffline(true);
  await appendLine(page, 'Typed, then left in the app');
  await expect(pill(page)).toHaveText('Offline · saved on this device');

  // ⋯ → New note: another note, in the same page.
  await page.getByTestId('dock').getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'New note' }).click();
  await expect(page).not.toHaveURL(new RegExp(id));
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(id));
  await context.setOffline(false);
  await expect(pill(page)).toHaveText(/^Saved · /, { timeout: 30_000 });
  await expect(editor(page)).toContainText('Typed, then left in the app');
  await expect
    .poll(async () => noteText(await readRawNote(baseURL!, id)))
    .toContain('Typed, then left in the app');
  const other = await otherContext.newPage();
  await openNote(other, id);
  await expect(editor(other)).toContainText('Typed, then left in the app');
});

test('in-app navigation online, mid-save: Back finds every edit', async ({ context, baseURL }) => {
  const id = freshNoteId();
  const page = await context.newPage();
  await openNote(page, id);
  await appendLine(page, 'Left the moment it was typed');
  // No wait for Saved: leave at once.
  await page.getByTestId('dock').getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'New note' }).click();
  await expect(page).not.toHaveURL(new RegExp(id));
  await page.goBack();
  await expect(pill(page)).toHaveText(/^(Synced|Saved) · /, { timeout: 15_000 });
  await expect(editor(page).getByText('Left the moment it was typed')).toHaveCount(1);
  await expect
    .poll(async () => noteText(await readRawNote(baseURL!, id)))
    .toContain('Left the moment it was typed');
});

test('two clients, one offline: its closed tab’s edit merges with the other’s on reopen', async ({
  context,
  otherContext,
}) => {
  const id = freshNoteId();
  const a = await context.newPage();
  const b = await otherContext.newPage();
  await openNote(a, id);
  await openNote(b, id);
  await editor(a).click();
  await a.keyboard.type('Shared start');
  await expect(editor(b)).toContainText('Shared start');

  await context.setOffline(true);
  await appendLine(a, 'From A, offline');
  await appendLine(b, 'From B, online');
  await expect(pill(a)).toHaveText('Offline · saved on this device');
  await expect(pill(b)).toHaveText(/^Saved · /);
  await settleWrites(a);
  expect(await closeAndRecordPrompts(a)).toEqual([]);
  await context.setOffline(false);

  const again = await context.newPage();
  await openNote(again, id);
  await expect(editor(again)).toContainText('From A, offline');
  await expect(editor(again)).toContainText('From B, online');
  await expect(editor(b)).toContainText('From A, offline');
  await expect
    .poll(async () => (await editor(again).innerText()) === (await editor(b).innerText()))
    .toBe(true);
});

test('a store that won’t open: the page says why, counts the edits, and asks before leaving', async ({
  context,
  otherContext,
}) => {
  await context.addInitScript(() => {
    IDBFactory.prototype.open = () => {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    };
  });
  const id = freshNoteId();
  const page = await context.newPage();
  await openNote(page, id);
  await context.setOffline(true);
  await appendLine(page, 'Only in this tab');
  await expect(pill(page)).toHaveText(/^Offline · [1-9]\d* edits? waiting$/);
  await expect(page.getByTestId('local-problem')).toContainText(
    'isn’t keeping edits on this device',
  );
  // No Local copies where nothing is kept.
  await page.getByTestId('dock').getByRole('button', { name: 'More' }).click();
  await expect(page.getByTestId('local-copies-item')).toHaveCount(0);
  await page.keyboard.press('Escape');

  await context.newPage();
  const dialog = page.waitForEvent('dialog');
  void page.close({ runBeforeUnload: true });
  const leave = await dialog;
  expect(leave.type()).toBe('beforeunload');
  await leave.dismiss();
  expect(page.isClosed()).toBe(false);

  await context.setOffline(false);
  await expect(pill(page)).toHaveText(/^(Back online · merged|Saved · )/, { timeout: 15_000 });
  await expect(page.getByTestId('local-problem')).toHaveCount(0);
  const other = await otherContext.newPage();
  await openNote(other, id);
  await expect(editor(other)).toContainText('Only in this tab');
});

test('an edit the server refuses at the cap stays on this device, and the page says so', async ({
  context,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const id = freshNoteId();
  const filler = (n: number) => 'x'.repeat(n);
  await writeRawNote(baseURL!, id, (doc) => doc.get('filler').insert(0, filler(950_000)));
  await writeRawNote(baseURL!, id, (doc) => doc.get('filler').insert(0, filler(950_000)));
  await writeRawNote(baseURL!, id, (doc) => doc.get('filler').insert(0, filler(80_000)));
  const page = await context.newPage();
  await openNote(page, id);
  await editor(page).click();
  // A paste over what is left: the relay refuses it.
  await page.evaluate((text) => {
    const element = document.querySelector('[data-testid="editor"]') as HTMLElement & {
      __lexicalEditor: {
        parseEditorState(json: string): unknown;
        setEditorState(s: unknown): void;
      };
    };
    const lexical = element.__lexicalEditor;
    const paragraph = {
      type: 'paragraph',
      version: 1,
      direction: null,
      format: '',
      indent: 0,
      textFormat: 0,
      textStyle: '',
      children: [
        { type: 'text', version: 1, detail: 0, format: 0, mode: 'normal', style: '', text },
      ],
    };
    const root = {
      type: 'root',
      version: 1,
      direction: null,
      format: '',
      indent: 0,
      children: [paragraph],
    };
    lexical.setEditorState(lexical.parseEditorState(JSON.stringify({ root })));
  }, 'too much '.repeat(4_000));
  await expect(pill(page)).toHaveText(/^Full · /, { timeout: 15_000 });
  const banner = page.getByText('This note is full.');
  await expect(banner).toContainText('Your last edits didn’t fit, so they’re kept on this device.');
  await expect(page.getByRole('button', { name: 'Copy your version' })).toBeVisible();
  await settleWrites(page);
  await page.waitForTimeout(4000);
  expect(await storedRows(page, id)).toBeGreaterThan(0);

  // A reload offers them to the server again, which refuses again: still kept, still said.
  await page.reload();
  await expect(pill(page)).toHaveText(/^Full · /, { timeout: 15_000 });
  await expect(page.getByText('This note is full.')).toContainText('kept on this device');
  await expect(editor(page)).toContainText('too much too much');
  await page.waitForTimeout(4000);
  expect(await storedRows(page, id)).toBeGreaterThan(0);
  expect(noteText(await readRawNote(baseURL!, id))).not.toContain('too much');
});

test('local copies older than 90 days are removed when jot next loads', async ({ context }) => {
  const id = await leaveLocalCopy(context, 'Typed long ago');
  const page = await context.newPage();
  await page.goto('/');
  expect(await storedRows(page, id)).toBeGreaterThan(0);
  // 91 days later, the landing page loads and, once idle, purges.
  await page.clock.setFixedTime(Date.now() + 91 * 24 * 60 * 60 * 1000);
  await page.reload();
  await expect.poll(() => storedRows(page, id), { timeout: 20_000 }).toBe(0);
});

test('⋯ → Local copies counts the notes with unsynced edits, and clears them', async ({
  context,
}) => {
  const first = await leaveLocalCopy(context, 'Unsynced on the first note');
  await leaveLocalCopy(context, 'Unsynced on the second note');

  const page = await context.newPage();
  const third = freshNoteId();
  await openNote(page, third);
  // This note's own seed is kept until the server has held it a few seconds.
  await expect.poll(() => storedRows(page, third), { timeout: 15_000 }).toBe(0);
  await page.getByTestId('dock').getByRole('button', { name: 'More' }).click();
  await expect(page.getByTestId('local-copies-item')).toContainText('2 notes');
  await page.getByTestId('local-copies-item').click();
  const panel = page.getByTestId('local-copies-panel');
  await expect(panel.getByTestId('local-copies-count')).toHaveText(
    '2 notes have unsynced edits on this device.',
  );
  await expect(panel).toContainText('Unsynced edits are lost');
  await panel.getByTestId('local-copies-clear').click();
  await expect(panel).toContainText('Local copies cleared.');
  await expect(panel.getByTestId('local-copies-count')).toHaveText(
    'No note has unsynced edits on this device.',
  );
  expect(await storedRows(page, first)).toBe(0);

  // The first note opens as the server has it.
  await page.goto(`/n/${first}`);
  await expect(pill(page)).toHaveText(/^Synced · /, { timeout: 15_000 });
  await expect(editor(page)).not.toContainText('Unsynced on the first note');
});

test('edits restored from the device count as saved only once the relay echoes them', async ({
  context,
  otherContext,
  baseURL,
}) => {
  test.setTimeout(90_000);
  const link = { blocked: false, dropStep2: false, dropped: 0 };
  await context.routeWebSocket(/\/api\/n\//, (ws) => {
    if (link.blocked) {
      ws.close({ code: 4000, reason: 'blocked by the test' });
      return;
    }
    const server = ws.connectToServer();
    ws.onMessage((message) => {
      // The page's sync step 2 (message 0, step 2) lost on the way.
      if (link.dropStep2 && typeof message !== 'string' && message[0] === 0 && message[1] === 1) {
        link.dropped++;
        return;
      }
      server.send(message);
    });
  });
  const id = freshNoteId();
  const page = await context.newPage();
  await openNote(page, id);
  await editor(page).click();
  await page.keyboard.type('Shared start');
  await expect(pill(page)).toHaveText(/^Saved · /);

  link.blocked = true;
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await appendLine(page, 'Restored line');
  await expect(pill(page)).toHaveText('Offline · saved on this device');
  await settleWrites(page);
  await page.reload();
  await expect(pill(page)).toHaveText('Connecting…');

  // Back, but the step 2 carrying the restored line never arrives.
  link.blocked = false;
  link.dropStep2 = true;
  await expect.poll(() => link.dropped, { timeout: 30_000 }).toBeGreaterThan(0);
  await page.waitForTimeout(5000);
  await expect(pill(page)).not.toHaveText(/^(Synced|Saved) · /);
  expect(await storedRows(page, id)).toBeGreaterThan(0);
  expect(noteText(await readRawNote(baseURL!, id))).not.toContain('Restored line');

  // A new connection gets it through: the echo confirms it, and only then does the copy go.
  link.dropStep2 = false;
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(pill(page)).toHaveText(/^Saved · /, { timeout: 30_000 });
  await expect
    .poll(async () => noteText(await readRawNote(baseURL!, id)))
    .toContain('Restored line');
  await expect.poll(() => storedRows(page, id), { timeout: 15_000 }).toBe(0);
  const other = await otherContext.newPage();
  await openNote(other, id);
  await expect(editor(other)).toContainText('Restored line');
});

test('after Clear local copies, the open note’s unsynced edits are said to be only in this tab until the next edit', async ({
  context,
  otherContext,
}) => {
  const id = freshNoteId();
  const page = await context.newPage();
  await openNote(page, id);
  await editor(page).click();
  await page.keyboard.type('Shared start');
  await expect(pill(page)).toHaveText(/^Saved · /);
  await context.setOffline(true);
  await appendLine(page, 'Typed, then cleared');
  await expect(pill(page)).toHaveText('Offline · saved on this device');
  await settleWrites(page);

  await page.getByTestId('dock').getByRole('button', { name: 'More' }).click();
  await page.getByTestId('local-copies-item').click();
  const panel = page.getByTestId('local-copies-panel');
  await panel.getByTestId('local-copies-clear').click();
  await expect(panel).toContainText('Local copies cleared.');
  await page.keyboard.press('Escape');
  expect(await storedRows(page, id)).toBe(0);
  // Only in this tab now: counted, said, and leaving asks.
  await expect(pill(page)).toHaveText(/^Offline · [1-9]\d* edits? waiting$/);
  await expect(page.getByTestId('local-problem')).toContainText('Local copies were cleared');
  await context.newPage();
  const dialog = page.waitForEvent('dialog');
  void page.close({ runBeforeUnload: true });
  const leave = await dialog;
  expect(leave.type()).toBe('beforeunload');
  await leave.dismiss();

  // The next edit stores the note again, the cleared line included.
  await appendLine(page, 'Typed after clearing');
  await expect(pill(page)).toHaveText('Offline · saved on this device');
  await expect(page.getByTestId('local-problem')).toHaveCount(0);
  await settleWrites(page);
  expect(await closeAndRecordPrompts(page)).toEqual([]);
  await context.setOffline(false);
  const again = await context.newPage();
  await openNote(again, id);
  await expect(editor(again)).toContainText('Typed, then cleared');
  await expect(editor(again)).toContainText('Typed after clearing');
  const other = await otherContext.newPage();
  await openNote(other, id);
  await expect(editor(other)).toContainText('Typed after clearing');
});

test('Clear local copies in one tab restarts another tab’s copy, so what it types next is kept whole', async ({
  context,
  otherContext,
}) => {
  const id = freshNoteId();
  const a = await context.newPage();
  const b = await context.newPage();
  await openNote(a, id);
  await openNote(b, id);
  await editor(b).click();
  await b.keyboard.type('Shared start');
  await expect(pill(b)).toHaveText(/^Saved · /);
  // B works offline and types; A clears this browser's local copies.
  await b.getByTestId('status-pill').click();
  await appendLine(b, 'B before the clear');
  await expect(pill(b)).toHaveText('Offline · saved on this device');
  await settleWrites(b);
  await a.getByTestId('dock').getByRole('button', { name: 'More' }).click();
  await a.getByTestId('local-copies-item').click();
  await a.getByTestId('local-copies-clear').click();
  await expect(a.getByTestId('local-copies-panel')).toContainText('Local copies cleared.');
  // B hears of it: its unsynced edit is only in that tab now.
  await expect(pill(b)).toHaveText(/^Offline · [1-9]\d* edits? waiting$/);
  await expect(b.getByTestId('local-problem')).toContainText('Local copies were cleared');
  // B types again: the note is kept whole again, and closing loses nothing.
  await appendLine(b, 'B after the clear');
  await expect(pill(b)).toHaveText('Offline · saved on this device');
  await settleWrites(b);
  expect(await closeAndRecordPrompts(b)).toEqual([]);

  const again = await context.newPage();
  await openNote(again, id);
  await expect(editor(again)).toContainText('B before the clear');
  await expect(editor(again)).toContainText('B after the clear');
  const other = await otherContext.newPage();
  await openNote(other, id);
  await expect(editor(other)).toContainText('B after the clear');
});

test('a copy on this device with a row that doesn’t read: the page says so, and what reads goes into the note once', async ({
  context,
  otherContext,
}) => {
  const id = freshNoteId();
  const page = await context.newPage();
  await openNote(page, id);
  await editor(page).click();
  await page.keyboard.type('Shared start');
  await expect(pill(page)).toHaveText(/^Saved · /);
  await page.getByTestId('status-pill').click();
  await appendLine(page, 'Kept from the readable rows');
  await settleWrites(page);
  await appendLine(page, 'In the row that breaks');
  await settleWrites(page);
  expect(await closeAndRecordPrompts(page)).toEqual([]);

  // A later row of that copy stops reading (the store didn't write it so).
  const tamper = await context.newPage();
  await tamper.goto('/');
  await tamper.evaluate(
    (id) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('lexical-y-offline');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('updates', 'readwrite');
          // The newest row: every earlier one still reads.
          const cursor = tx
            .objectStore('updates')
            .openCursor(IDBKeyRange.bound([id], [id, []]), 'prev');
          cursor.onsuccess = () => {
            const at = cursor.result;
            if (at !== null) {
              at.update({ ...(at.value as object), u: new Uint8Array([255, 255, 255]) });
            }
          };
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    id,
  );

  const back = await context.newPage();
  await openNote(back, id);
  await expect(back.getByTestId('load-problem')).toContainText(
    'Part of this device’s copy of the note couldn’t be read',
  );
  await expect(editor(back)).toContainText('Kept from the readable rows', { timeout: 15_000 });
  await expect(editor(back).getByText('Kept from the readable rows')).toHaveCount(1);
  const other = await otherContext.newPage();
  await openNote(other, id);
  await expect(editor(other)).toContainText('Kept from the readable rows');
});
