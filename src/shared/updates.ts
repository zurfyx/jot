import * as Y from '@y/y';

/**
 * Whether `doc` already holds everything `update` says: every item it inserts
 * and every deletion it makes. Throws if `update` isn't a Yjs update.
 */
export function holdsUpdate(doc: Y.Doc, update: Uint8Array): boolean {
  const missing = Y.excludeContentIds(
    Y.createContentIdsFromUpdate(update),
    Y.createContentIdsFromDoc(doc, true),
  );
  return missing.inserts.isEmpty() && missing.deletes.isEmpty();
}
