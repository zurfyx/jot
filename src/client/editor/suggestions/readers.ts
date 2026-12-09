/**
 * Reading a note outside the editor (D39): anything that turns the note into
 * text (its title, the recent notes' excerpt, a copy of it) reads the accepted
 * view or the preview, never both texts of a suggestion ("Q3Q4").
 *
 * - The accepted view (pending insertions left out, deletions kept): what is
 *   agreed. The title and the excerpt.
 * - The preview (as if every suggestion were accepted): what someone wrote.
 *   Copies made to keep words (Copy your version, a record's Copy text).
 */
import {
  $getAcceptedTextContent,
  $getSuggestionPreviewTextContent,
  SuggestedDeletionExtension,
  SuggestedInsertionExtension,
} from '@lexical/mark';
import { getExtensionDependencyFromEditor } from '@lexical/extension';
import {
  $createRangeSelection,
  $isElementNode,
  type LexicalEditor,
  type LexicalNode,
} from 'lexical';

/** A selection over the whole of `node`, to read it; never set on the editor. */
function $wholeOf(node: LexicalNode) {
  const selection = $createRangeSelection();
  if ($isElementNode(node)) {
    selection.anchor.set(node.getKey(), 0, 'element');
    selection.focus.set(node.getKey(), node.getChildrenSize(), 'element');
  } else {
    selection.anchor.set(node.getKey(), 0, 'text');
    selection.focus.set(node.getKey(), node.getTextContentSize(), 'text');
  }
  return selection;
}

/** `node`'s text in the accepted view. */
export function $acceptedTextOf(node: LexicalNode | null | undefined): string {
  if (node === null || node === undefined) {
    return '';
  }
  return $getAcceptedTextContent($wholeOf(node));
}

/** Whether the editor's note holds any pending suggestion. */
export function hasSuggestions(editor: LexicalEditor): boolean {
  return [SuggestedInsertionExtension, SuggestedDeletionExtension].some(
    (flavor) =>
      getExtensionDependencyFromEditor(editor, flavor).output.markIDNodeKeys.peek().size > 0,
  );
}

/**
 * The note as text to copy: as the page shows it (`innerText`), or, when it
 * holds suggestions, their preview, so the words someone suggested are kept and
 * the words they would delete are not doubled up with them.
 */
export function copyableText(editor: LexicalEditor): string {
  if (!hasSuggestions(editor)) {
    return editor.getRootElement()?.innerText ?? '';
  }
  return editor.getEditorState().read(() => $getSuggestionPreviewTextContent());
}
