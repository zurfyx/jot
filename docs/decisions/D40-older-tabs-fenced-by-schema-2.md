# D40: Older tabs open notes with suggestions read only, through schema version 2

Status: `PROPOSED`

## Context

A tab opened before the release with suggestions (D39) keeps running beside newer ones
(D10). It does not register the suggestion flavors, so it would render a replacement's two
texts as plain text ("Q3Q4") and edit them as such, and its edits would land under someone's
pending deletion. `@lexical/y` gives two read-only mechanisms: the app's schema version
(D29: the highest recorded wins, note-wide, recorded with a client's first write), and
feature requirements (`lexical-y-require:<feature>`), which only the library defines
(`SUPPORTED_FEATURES` is the library's own set) and so can't name an app feature.

## Decision

- Raise `SCHEMA_VERSION` to 2 (D29). Every client of this release binds with 2, so its
  first write records `lexical-y-schema:2`; a version 1 tab then turns read only with the
  reload banner on that note, and every note with a suggestion was written by a version 2
  client.

## Why

- It is the binding's own fence, already tested and already explained by the banner.
- A version recorded only when the first suggestion is made would need a binding rebuilt
  mid-session (its schema version is fixed when it binds) or a feature the library doesn't
  let apps define.

## Consequences

- An older tab goes read only on any note this release writes to, not only notes with
  suggestions, until it reloads. D29 accepts that cost.
- An older tab that edits in the moment before the version record reaches it can still
  write once; what it writes is ordinary text, possibly inside a pending deletion (the
  library's known limit for Editing-mode text there).
