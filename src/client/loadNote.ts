/**
 * The note page's chunk: the editor, Lexical and Yjs. The landing page never
 * imports it statically; it prefetches it on intent (hovering a start action)
 * so the view transition into the editor doesn't wait on the network.
 */
export const loadNotePage: () => Promise<typeof import('./editor/NotePage')> = import.meta.env.SSR
  ? // The note page renders only in the browser (D31): the server build never bundles it.
    () => new Promise<never>(() => {})
  : () => import('./editor/NotePage');

/** The read-only snapshot viewer (/s#..., D46): shares the lazy editor chunk so /s -> Edit a copy is instant and no editor CSS leaks into the landing entry. */
export const loadSnapshotPage: () => Promise<{
  default: typeof import('./editor/SnapshotPage').default;
}> = import.meta.env.SSR
  ? () => new Promise<never>(() => {})
  : () => loadNotePage().then((module) => ({ default: module.SnapshotPage }));

/** Lazy .jot file importer for the landing page's left fan card (D46). */
export const loadImportFromFile: () => Promise<typeof import('./editor/importFromFile')> =
  import.meta.env.SSR
    ? () => new Promise<never>(() => {})
    : () => import('./editor/importFromFile');

let prefetched = false;

export function prefetchNotePage(): void {
  if (prefetched) {
    return;
  }
  prefetched = true;
  loadNotePage().catch(() => {
    prefetched = false;
  });
}
