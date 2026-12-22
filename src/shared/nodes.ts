import { CodeExtension } from '@lexical/code-core';
import { LinkExtension } from '@lexical/link';
import { CheckListExtension, ListExtension, ListItemBlocksExtension } from '@lexical/list';
import {
  MarkStateExtension,
  SuggestedDeletionExtension,
  SuggestedInsertionExtension,
} from '@lexical/mark';
import { RichTextExtension } from '@lexical/rich-text';
import { TableExtension } from '@lexical/table';
import { configExtension, defineExtension } from 'lexical';

/**
 * What a jot note can hold: its node types, the configuration that changes
 * what is stored, `@lexical/mark`'s default mark flavor (`markIds`, for comment
 * anchors, D45) and the two suggestion flavors (D39), whose ids are stored on
 * text as NodeState. No styles, theme or DOM behaviour, so headless reads use
 * it too: offline edits and records (`readYState`, D34, D38) and a decision's
 * update (`editYState`, D39). A list item can hold several blocks (D49). The page's editor adds the rest
 * (`jotEditorExtension`).
 */
export const jotNodesExtension = defineExtension({
  name: 'jot/nodes',
  dependencies: [
    RichTextExtension,
    ListExtension,
    CheckListExtension,
    ListItemBlocksExtension,
    CodeExtension,
    LinkExtension,
    MarkStateExtension,
    SuggestedInsertionExtension,
    SuggestedDeletionExtension,
    configExtension(TableExtension, { hasCellMerge: false, hasCellBackgroundColor: false }),
  ],
});
