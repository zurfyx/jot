import { buildEditorFromExtensions, getExtensionDependencyFromEditor } from '@lexical/extension';
import {
  $acceptSuggestions,
  $getAcceptedTextContent,
  $rejectSuggestions,
  SuggestionExtension,
  SuggestionMarkupExtension,
} from '@lexical/mark';
import { RichTextExtension } from '@lexical/rich-text';
import { configExtension, defineExtension } from 'lexical';

/** The document holds only ids: who made each suggestion is the app's to keep. */
const authors = new Map<string, string>();

export function createSuggestingEditor(me: string) {
  const editor = buildEditorFromExtensions(
    defineExtension({
      name: 'my-app/suggesting',
      dependencies: [
        RichTextExtension, // Suggesting mode prepares each edit; the editor makes it
        configExtension(SuggestionExtension, {
          author: me,
          createSuggestionID: () => {
            const id = `s${crypto.randomUUID()}`;
            authors.set(id, me);
            return id;
          },
          isOwnSuggestion: (id, author) => authors.get(id) === author,
          suggesting: false, // Editing until the person switches
        }),
        // <ins> and <del>, described for screen readers.
        configExtension(SuggestionMarkupExtension, {
          describe: (kind, ids) =>
            `suggested ${kind} by ${ids.map((id) => authors.get(id) ?? 'someone').join(', ')}`,
          details: () => 'suggestion-card',
        }),
      ],
    }),
  );
  const { suggesting } = getExtensionDependencyFromEditor(editor, SuggestionExtension).output;
  return {
    editor,
    setSuggesting(on: boolean) {
      suggesting.value = on;
    },
    /** Several at once: insertions are settled before deletions, as the previews show. */
    decide(verdict: 'accept' | 'reject', ids: string[]) {
      editor.update(
        () => (verdict === 'accept' ? $acceptSuggestions(ids) : $rejectSuggestions(ids)),
        { discrete: true },
      );
    },
    /** The text as agreed so far: pending insertions left out, pending deletions kept. */
    acceptedText: () => editor.read(() => $getAcceptedTextContent()),
  };
}
