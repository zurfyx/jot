/**
 * Decisions are final on every page's undo (D39). A decision's write records
 * its number in DECISIONS_ROOT, in the same transaction as its effect; when a
 * transaction like that lands (this page's own decision, or another page's
 * through the relay), every undo and redo step on this page forgets the parts
 * that would take the decided suggestion back:
 *
 * - the text an accepted insertion kept (the live content between the
 *   insertion mark's opener and end the decision deleted): undoing the step
 *   that typed it would delete text the room has agreed to;
 * - text inside a decided suggestion that was deleted before the decision
 *   (the deleted content between any decided mark's opener and end): undoing
 *   that deletion would put back text nobody decided on.
 *
 * Everything else on the stacks stays: a step that also did unrelated work
 * keeps it. The decision itself is on no stack (it is applied as a
 * collaborator's change).
 */
import * as Y from '@y/y';

import { DECISIONS_ROOT } from '../../../shared/protocol';

/** The prefixes of a suggestion mark's stored key (layout 4; see worker/decisions.ts). */
const INSERTION_KEY = 's:suggestedInsertionIds\u001f';
const DELETION_KEY = 's:suggestedDeletionIds\u001f';

/** What a decision's transaction makes final: ids no undo or redo may insert or delete again. */
export interface DecidedItems {
  /** Accepted insertion text, live: no step may delete it again by undoing its insertion. */
  kept: Y.IdSet;
  /** Text inside a decided mark that was already deleted: no step may restore it. */
  gone: Y.IdSet;
}

function isEnd(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0;
}

/** The items a decision's transaction made final, from the mark items it deleted. */
export function decidedItems(tr: Y.Transaction, root = 'lexical-y'): DecidedItems {
  const kept = Y.createIdSet();
  const gone = Y.createIdSet();
  const store = tr.doc.store;
  const rootType = tr.doc.get(root);
  tr.deleteSet.forEach((range, client) => {
    const structs = store.clients.get(client);
    if (structs === undefined) {
      return;
    }
    let index: number;
    try {
      index = Y.findIndexSS(structs, range.clock);
    } catch {
      return;
    }
    for (; index < structs.length; index++) {
      const struct = structs[index]!;
      if (struct.id.clock >= range.clock + range.len) {
        break;
      }
      if (!(struct instanceof Y.Item) || !(struct.content instanceof Y.ContentFormat)) {
        continue;
      }
      const key = struct.content.key;
      const insertion = key.startsWith(INSERTION_KEY);
      if ((!insertion && !key.startsWith(DELETION_KEY)) || isEnd(struct.content.value)) {
        continue;
      }
      // An opener the decision deleted: walk to its end, the same key nested.
      let parent = struct.parent as Y.Node | null;
      while (parent !== null && parent !== rootType && parent._item !== null) {
        parent = parent._item.parent as Y.Node | null;
      }
      if (parent !== rootType) {
        continue;
      }
      let depth = 1;
      for (let it = struct.right; it !== null && depth > 0; it = it.right) {
        if (it.content instanceof Y.ContentFormat) {
          if (it.content.key === key) {
            depth += isEnd(it.content.value) ? -1 : 1;
          }
          continue;
        }
        const set = it.deleted ? gone : insertion ? kept : null;
        if (set !== null) {
          set.add(it.id.client, it.id.clock, it.length);
        }
      }
    }
  });
  return { kept, gone };
}

/** Whether a transaction is a decision's write (it changed DECISIONS_ROOT). */
export function isDecision(tr: Y.Transaction): boolean {
  return tr.changed.has(tr.doc.get(DECISIONS_ROOT) as unknown as Y.Node);
}

interface Stacked {
  inserts: Y.IdSet;
  deletes: Y.IdSet;
}

/** Forgets the final items from every step of an UndoManager's stacks. */
export function forgetDecided(manager: Y.UndoManager, decided: DecidedItems): void {
  if (decided.kept.isEmpty() && decided.gone.isEmpty()) {
    return;
  }
  for (const stack of [manager.undoStack, manager.redoStack] as unknown as Stacked[][]) {
    for (const step of stack) {
      // Undoing a step deletes what it inserted and restores what it deleted;
      // redoing an undo's step does the same with what that undo did.
      step.inserts = Y.diffIdSet(step.inserts, decided.kept);
      step.deletes = Y.diffIdSet(step.deletes, decided.gone);
    }
  }
}

/**
 * Keeps `manager` (a binding's, looked up when a decision lands) from undoing
 * decided suggestions. Returns the unsubscribe.
 */
export function guardUndoAgainstDecisions(
  doc: Y.Doc,
  manager: () => Y.UndoManager | null,
): () => void {
  const onTransaction = (tr: Y.Transaction) => {
    if (!isDecision(tr)) {
      return;
    }
    const um = manager();
    if (um === null) {
      return;
    }
    try {
      forgetDecided(um, decidedItems(tr));
    } catch (error) {
      console.warn('jot: undo could not forget a decided suggestion', error);
    }
  };
  doc.on('afterTransaction', onTransaction);
  return () => doc.off('afterTransaction', onTransaction);
}
