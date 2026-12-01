# D13: Offline edits stay in memory until a Yjs 14 IndexedDB provider exists

Status: `SUPERSEDED` by D38 (2026-11-30): `@lexical/y/offline` is the provider this waited for, and every edit the server hasn't taken is now kept on the device. Kept for its reasoning.

## Context

There is no IndexedDB persistence provider for Yjs 14 (`@y/y`) yet; `y-indexeddb` targets
Yjs 13.

## Decision

A note's offline edits (from losing the network, or from Work offline) live in the page's
`Y.Doc` and sync when the socket reconnects. The pill says "Offline · N edits waiting".
Closing the tab while offline loses the unsynced edits; the page asks first where the
browser allows (D37). Every note is shared from its first moment (D23), so this holds for
all of them.

## Revisit when

A Yjs 14 IndexedDB provider ships. Then the pill can say "Saved on this device".
