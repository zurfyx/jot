# D43: Layout 4 is the floor; a note that can't be migrated to it is refused

Status: `DECIDED` (2026-12-15, supersedes D25)

## Context

D25 kept notes in an older `@lexical/y` layout read only, with no conversion, and promised
that blame would still paint them. Since then the note's object migrates a note to layout 4
on its first open (D34, D36), with the frozen steps `@lexical/y/migrate` ships (`1to2`,
`2to3`, `3to4`), and the pinned binding reads and writes layout 4 only (`MIN_LAYOUT`).

Notes written by builds of jot from before `@lexical/y` froze its layouts record
`lexical-y` = `1` or `2` on the root, not a `lexical-y:<n>` layout record. No step reads
them, and the library describes such a root as unreadable (`describeYRoom`).

## Decision

- **Layout 4 is the floor**, the same choice as Artifacts. A note recorded at layout 1, 2
  or 3 migrates to it on its first open (D36).
- **A note that can't be migrated to it isn't supported.** Its object marks it `stuck` and
  refuses every page (`refuse-layout`, or `stale` for a page that holds edits of its own):
  nobody is admitted, and nothing of it is converted or shown.
- Blame's walk of move records (`moves.ts`) stays, but runs on no note jot serves.

## Why

- Nobody relies on notes from before layout 4. A converter, or a read-only reader, for
  layouts nobody writes would be a second binding to keep correct in a playground whose
  notes expire (D06).
- One floor with Artifacts: the two apps on `@lexical/y` keep the same contract.

## Consequences

- A note from before the layouts froze can't be opened again; its readers start a new
  note. Each refused visit still counts as a visit, so it is deleted 90 days after the
  last one (D06).
- When a release raises the floor again, the same rule holds: notes the bundled steps
  reach migrate on their first open, and the rest are refused.
