/**
 * On every page load, once the page is idle, local copies older than 90 days
 * go (D38), those of notes this browser never opens again included. The
 * check runs without `@lexical/y/offline`: only where its database exists is
 * the editor's offline module fetched to purge, so a visit to the landing
 * page or the docs loads nothing more and creates nothing.
 */

/** `@lexical/y/offline`'s database (its default name; offline.test.ts checks they agree). */
export const LOCAL_COPIES_DATABASE = 'lexical-y-offline';

export async function hasLocalCopies(
  idb: Pick<IDBFactory, 'databases'> | undefined = globalThis.indexedDB as IDBFactory | undefined,
): Promise<boolean> {
  try {
    if (idb === undefined || typeof idb.databases !== 'function') {
      return false;
    }
    const names = (await idb.databases()).map((database) => database.name);
    return names.includes(LOCAL_COPIES_DATABASE);
  } catch {
    return false;
  }
}

export function purgeLocalCopiesWhenIdle(): void {
  const run = () => {
    void hasLocalCopies().then(async (has) => {
      if (has) {
        const { purgeExpiredOnStartup } = await import('./editor/offline');
        await purgeExpiredOnStartup();
      }
    });
  };
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(run, { timeout: 10_000 });
  } else {
    setTimeout(run, 3000);
  }
}
