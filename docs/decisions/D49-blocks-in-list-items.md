# D49: A list item can hold several blocks

Status: `PROPOSED` (2026-12-22)

## Context

A list item held one line of text. A second paragraph, a table or a code block put in one
split the list around it. Lexical's `ListItemBlocksExtension` lets an item hold a paragraph
and any blocks after it.

## Decision

- `jotNodesExtension` registers `ListItemBlocksExtension`, so the page, the in-tab peers and
  every headless read hold the same items. ⌘K → Add paragraph to list item adds a paragraph
  after the one the caret is in. Enter and Shift+Enter keep their meaning.
- A to-do's box is an element of its own (`role="checkbox"`) before the item's text, no longer
  the item's `::before`: the item stays a list item for a screen reader.
- `SCHEMA_VERSION` stays `2`. A note whose items hold only text is stored as before, and any
  jot can edit it. The first extra block records on the note that it needs a reader of such
  blocks (`lexical-y-require:owned-lines-v1`), so an older tab opens that note read only,
  with the banner D29 describes, until it reloads.
- `@y/y` moves to `14.0.0-rc.31`, the version this `@lexical/y` is built on. It dropped
  `snapshotContainsUpdate`; `src/shared/updates.ts` asks the same question of the content ids.

## Why

- A schema bump would make every note an updated tab writes read only in older tabs. The
  requirement does so only for the notes that use the feature.
