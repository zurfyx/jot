# D45: Comment anchors on `@lexical/mark`, threads in `jot-comments`, and the storage boundary

Status: `DECIDED` (2026-12-15)

## Context

jot is a public playground for `@lexical/y` and `@lexical/mark`, where anyone with the link
can edit a note (D02) and one Durable Object relays and stores the note's Yjs document (D01,
D03). Real threaded comments put `@lexical/mark`'s default mark flavor (`MarkStateExtension` /
`markIds`) in front of people alongside Suggesting mode (D39), while also testing where a
collaborative document stops being the right home for application state.

## Decision

- **Anchors live in `lexical-y` through `MarkStateExtension` (`markIds`).**
  - `MarkStateExtension` joins `jotNodesExtension` (`src/shared/nodes.ts`). Comment ids are
    minted as `c` followed by 22 base64url characters (128 random bits, distinct from
    suggestion `s` ids).
  - Because `markIds` is a set-valued `NodeState` (`arraySetValue`), `@lexical/y` layout 4
    stores each id as its own paired run (`s:markIds\u001f<id>` = `true`) on text and line
    break leaves. Overlapping comments add multiple ids to the same `TextNode` without
    reparenting text or introducing `MarkNode` wrappers, and plain text, accepted-view and
    Markdown readers (D41) stay unaffected.
  - Active (unresolved) comment marks render with jot's warm amber highlight tokens
    (`--comment-bg`, `--comment-bg-overlap`, `--comment-bg-active`, `--comment-rule`), distinct
    from Suggesting's green/red marks and Blame's underlines. Resolved threads stay anchored in
    `markIds` while `MarkStateExtension`'s `isMarkIDShown` signal hides their DOM highlight so
    reopening restores the highlight in place.
  - **`SCHEMA_VERSION` stays at `2`.** `MarkStateExtension` introduces no new node type, and
    layout 4 (`@lexical/y`, already shipped on schema version 2) preserves unknown set-valued
    `NodeState` via `UNKNOWN_SETS` / `LEARNED_SETS` without warnings or text corruption. Unlike
    suggestions (D40), where an older tab without `SuggestionExtension` would render both texts
    of a replacement ("Q3Q4") as plain text and edit over deletions, a schema-2 tab from before
    comments sees the exact document text and keeps `markIds` intact.
- **Threads live in a `jot-comments` Yjs root (`COMMENTS_ROOT = 'jot-comments'`).**
  - Zero new server endpoints: the Durable Object relays and stores `jot-comments` as opaque
    Yjs content, subject to the same 2 MB note cap (D05) and 90-day expiry (D06).
  - Each thread at attribute `<commentId>` is a nested `Y.Node`: `{ p, t, q, r?, rb? }`
    (author person id, created Unix seconds, saved quote capped at 200 chars, optional resolved
    time and resolver person id), a `replies` `Y.Node` list of `{ id, p, t, b }` (body capped at
    2000 chars), and a `reactions` `Y.Node` map `{ [personId]: 1 }` (strictly idempotent `+1`:
    retrying or double-tapping keeps count 1; tapping again removes the key).
  - **Trust and validation (D19, D39).** Every field is parsed defensively on read: malformed
    records are skipped without crashing, timestamps more than five minutes in the future read
    as unknown (`0`), the display name `"You"` is reserved (remote peers named `"You"` render as
    `"Someone"`), and an author, reply, resolver or `+1` reads as `"You"` only when the person
    id matches this browser AND the Yjs item's `(client, clock)` falls strictly below the
    maximum clock this browser locally wrote under that client id (so a stranger reusing a
    publicly visible retired client id at higher clocks fails the check). Under D02 there are no
    accounts or cryptographic signatures, so this is a best-effort client-side guard rather than
    cryptographic authorship: a malicious peer who tampers with existing Yjs state or rewrites
    below a previously recorded bound in a forked state cannot be stopped without server-verified
    identities.
  - **Undo isolation.** Creating a comment wraps both `$addMarkID` and the `jot-comments`
    thread write in one `doc.transact(..., COMMENTS_ORIGIN)` transaction; replies, reactions,
    and resolve/reopen also use `COMMENTS_ORIGIN`. `@lexical/y`'s `UndoManager` tracks only the
    binding's origin, so text undo is never polluted and anchor + thread sync atomically.
  - **Orphaned anchors and D34 recovery.** If commented text is deleted (or becomes D34
    leftovers), the thread stays visible in the Comments tab with its saved quote and a quiet
    "Original text removed" label, and remains replyable, reactable, and resolvable. Undoing
    the deletion restores the leaves and un-orphans the thread automatically. Across a D34
    generation change, `recoverIntoNote` replays un-synced `jot-comments` threads, replies,
    reactions and resolution flips into the new generation (re-attaching to surviving `markIds`
    anchors or landing as orphaned threads with their saved quote), and never marks a capture
    resolved or deletes it while un-recovered comment data remains (e.g. on a read-only or full
    note).
  - **Cap and read-only bounds (D05).** Comment writes check `editor.isEditable()`, `cap`, and
    byte headroom against `NOTE_MAX_BYTES` before writing, and disable comment actions cleanly
    when a note is read only or full.
- **The critical storage boundary.**
  - **Yjs-root comment threads are valid ONLY under D02 ("anyone with the link can edit").**
  - The moment an app adds roles (such as comment-only viewers who cannot edit the document),
    author verification, moderation, notifications or mentions, unread state per user, or
    cross-note queries and search, **anchors remain `@lexical/mark` IDs in the document while
    threads move to server records keyed by the same comment ID.**

## Why

- Putting comment anchors on `MarkStateExtension` exercises `@lexical/mark`'s intended design
  on `@lexical/y` layout 4: overlapping annotations merge cleanly as set-valued NodeState.
- Storing threads in `jot-comments` keeps jot zero-account, offline-capable, and free of extra
  server endpoints under D02, while documenting the exact line where real production apps
  should split threads out into server storage.

## Consequences

- Comments count toward a note's 2 MB cap and expire with the note after 90 days (D05, D06).
- Because anyone with the link can write to the Yjs document (D02), jot makes no promise of
  per-comment ownership, cryptographic attribution, or moderation: defensive parsing prevents
  crashes, future-timestamp clamping prevents ordering abuse, reserving `"You"` and checking
  locally recorded `(clientID, maxClock)` bounds block casual spoofing and retired-client-id
  append forgery within D02's non-cryptographic model.
- `/docs/comments` teaches both the `@lexical/mark` anchor pattern and the two-tier storage
  boundary directly to Lexical developers.
