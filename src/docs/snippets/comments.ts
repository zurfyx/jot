import { buildEditorFromExtensions, getExtensionDependencyFromEditor } from '@lexical/extension';
import { $addMarkID, MarkStateExtension, registerMarkIDsListener } from '@lexical/mark';
import { RichTextExtension } from '@lexical/rich-text';
import { createYCollabConfig, createYServerLayoutUpgrade, type YDoc } from '@lexical/y';
import { $getSelection, $isRangeSelection, defineExtension } from 'lexical';

export interface ThreadSummary {
  id: string;
  resolved: boolean;
  orphaned: boolean;
}

/**
 * Anchors live on text leaves as set-valued NodeState (`markIds`).
 * Thread bodies live outside the text: in a Yjs root for link-keyed docs,
 * or in server records keyed by the same id once your app adds permissions.
 */
export function createCommentEditor(doc: YDoc, threads: Map<string, ThreadSummary>) {
  const editor = buildEditorFromExtensions(
    defineExtension({
      name: 'my-app/comments',
      dependencies: [
        RichTextExtension,
        MarkStateExtension,
        createYCollabConfig({
          doc,
          schemaVersion: 2,
          layoutUpgrade: createYServerLayoutUpgrade(),
          synced: true,
          onYStatus: null,
        }),
      ],
    }),
  );
  const marks = getExtensionDependencyFromEditor(editor, MarkStateExtension).output;

  const syncVisibility = () => {
    const open = new Set([...threads.values()].filter((t) => !t.resolved).map((t) => t.id));
    marks.isMarkIDShown.value = (id) => open.has(id);
  };
  syncVisibility();

  // When commented text is deleted, mark the thread orphaned instead of deleting it.
  const stopListening = registerMarkIDsListener(editor, MarkStateExtension, ({ ids }) => {
    for (const thread of threads.values()) {
      thread.orphaned = !ids.has(thread.id);
    }
  });

  return {
    editor,
    /** Overlapping comments add a second id to the same TextNode. */
    attachAnchor(id: string): boolean {
      let marked = false;
      doc.transact(() => {
        editor.update(
          () => {
            const selection = $getSelection();
            if ($isRangeSelection(selection) && !selection.isCollapsed()) {
              marked = $addMarkID(id, selection).length > 0;
            }
          },
          { discrete: true },
        );
      }, 'comments');
      if (marked) {
        threads.set(id, { id, resolved: false, orphaned: false });
        syncVisibility();
      }
      return marked;
    },
    setResolved(id: string, resolved: boolean) {
      const thread = threads.get(id);
      if (thread !== undefined) {
        thread.resolved = resolved;
        syncVisibility();
      }
    },
    dispose() {
      stopListening();
      editor.dispose();
    },
  };
}
