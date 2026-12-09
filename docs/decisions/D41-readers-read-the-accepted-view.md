# D41: Readers outside the editor read the accepted view or the preview

Status: `PROPOSED`

## Context

With suggestions (D39) a note holds both texts of a replacement. Anything that turns the
note into text outside the editor would show "Q3Q4": the page title, the recent notes'
title and excerpt (D30), Copy your version (D38), a recovery record's Copy text (D34), and
jot AI's Markdown of its target (D21). `@lexical/mark` gives the accepted view (pending
insertions left out) and the preview (as if every suggestion were accepted).

## Decision

- **The accepted view** for what describes the note: the page title and the recent notes'
  title and excerpt. A pending suggestion is not agreed.
- **The preview** for copies made to keep words (Copy your version, a record's Copy text):
  the person's suggested words are what they are keeping. A note without suggestions is
  copied as before (`innerText`).
- **jot AI refuses** a target that holds a suggestion ("Accept or reject them before jot AI
  rewrites them"): a rewrite would read one view and replace both texts with plain text,
  deciding the suggestion silently. Ask AI is also off while the page suggests (D39).
- Export (a record's raw Yjs bytes) stays lossless.

## Consequences

- A title or excerpt changes when a suggestion to it is accepted, not when it is made.
- Blame keeps painting both texts: it describes the editor's content, suggestions included.
