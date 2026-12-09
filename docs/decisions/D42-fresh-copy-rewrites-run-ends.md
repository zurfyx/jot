# D42: The fresh copy rewrites paired-run ends to its own ids, and refuses an unpaired one

Status: `PROPOSED`

## Context

When a migration would pass the 2 MB cap, the note becomes a fresh document (D34,
`copy.ts`): every live item copied into new items under one new client id. Layout 4 stores
formats and NodeState (a suggestion's ids, D39) as paired runs of Yjs format items, and a
run's end names the start it closes by clock offset in its own client (`[1]`: one clock
back); a start that masks an outer run of the same key is `[]` until its own end names it.
The copy kept those values as they were, so in the copy an end named whatever item sat that
many clocks back: a masked run lost its mark. A random test of suggestion edits (40 seeds)
lost a deletion mark in one seed and italic in another; review found the same by reading.

## Decision

- The copy rewrites every run end's offsets to the copy's clocks (the start's new clock is
  known: starts come before their ends in order).
- An end whose start the copy does not hold (deleted, or after it) refuses the copy
  (`UnpairedFormatError`): the note is stuck, as for a copy still over the cap, rather than
  changed silently.

## Consequences

- The copy reads exactly as the original for formats and suggestion marks (unit-tested
  through jot's editor over 120 random sequences, and a hand-built masked run).
- It depends on how `@lexical/y` and Yjs pair runs; a change there needs this file again.
  A copy the library made itself would not.
