# D42: The fresh copy rewrites paired-run ends to its own ids, and refuses only a missing opener

Status: `PROPOSED`

## Context

When a migration would pass the 2 MB cap, the note becomes a fresh document (D34,
`copy.ts`): every live item copied into new items under one new client id. Layout 4 stores
formats and NodeState (a suggestion's ids, D39) as paired runs of Yjs format items. A run's
end names the opener it closes, on the names `@lexical/y` pairs (`f:`, `w:`, `p:`, `s:`,
`t`, `k`), in one of two forms, as the binding's `storedTarget` reads them: `[d]`, the item
`d` clocks before it in its own client, or `[client, clock]`, an absolute id (an opener
another client wrote, and undo's repaired copies). `[]` opens a run that masks an outer one
and names nothing. Copied as they were, ends name other items, or none, in the copy: a
format or a suggestion mark is lost. Any note can hold such ends, with or without
suggestions.

## Decision

- The copy resolves every end on a paired name by both forms and rewrites it to `[d]` in the
  copy's clocks, naming the copy of its opener (openers come before their ends, so it is
  known); it checks the opener is a live item of the same name in the same container.
- `[]` and the values of names the binding doesn't pair are copied as they are.
- An end whose opener the original holds but not as such (deleted, of another name, in
  another container, after it), and a malformed `[d]`, name no open run in the original: the
  copy writes `[0]`, which names none either.
- An end naming an id the original doesn't hold at all (none there, or a Skip's gap) refuses
  the copy
  (`UnpairedFormatError`): the note is stuck, as for a copy still over the cap, rather than
  changed silently.

## Consequences

- The copy reads exactly as the original for formats and suggestion marks: unit-tested
  through jot's editor over 120 random sequences, a hand-built masked run, both end forms
  (with an opener at clock 0 too) in a note without suggestions, a deleted opener, and a
  missing one.
- It depends on how `@lexical/y` and Yjs pair runs; a change there needs this file again.
  A copy the library made itself would not.
