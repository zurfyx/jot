# D39: Suggestions on `@lexical/mark`'s flavors; authors in the note; decisions ordered by the room

Status: `PROPOSED`

## Context

jot is the live test bed for Lexical's Suggesting mode (meta/lexical#10080, experimental in
`@lexical/mark`). A suggestion is an id on ordinary leaves in two mark flavors
(`suggestedInsertionIds`, `suggestedDeletionIds`); a replacement is a pending deletion
followed by a pending insertion under one id. The library records edits as suggestions and
decides them (`$acceptSuggestions`, `$rejectSuggestions`), and leaves three things to the
app: who made a suggestion and when, how decisions made on different copies of the note
are ordered (merged, an accept and a reject of one replacement delete both texts, and two
allowed decisions on overlapping suggestions give another result than one after the other),
and the chrome.

## Decision

- **The editing is the library's.** Every jot editor carries `SuggestionExtension` (off)
  and `SuggestionMarkupExtension`; the note page's session turns Suggesting on per page
  (Editing by default, remembered for the tab in `sessionStorage`). The switch sits in the
  dock after Aa, a toggle named "Suggesting" and pressed while the page suggests (on a phone
  the word is read, not shown; pressed, the pen gains a plus); ⌘⌥S (Ctrl+Alt+S) and ⌘K
  switch it. While
  Suggesting, what the library can't record is off: Aa, the markdown shortcuts, the code
  block's language picker, ⌘K → Insert table, a to-do's box, and Ask AI (jot AI writes as a
  collaborator, not as a suggestion; switching stops a running request, and its write checks
  the mode again). A refusal (`SUGGESTION_REFUSED_COMMAND`, or jot's own for to-dos) is a
  short notice above the dock that says why. The shortcuts act only while the note, its card
  or its dock has the focus, and never for AltGr (which Windows reports as Ctrl+Alt).
- **Authors live in the note.** A third root, `jot-suggestions` (`SUGGESTIONS_ROOT`), maps
  suggestion id to `{ p: person id, t: Unix seconds }`, the person id of the people registry
  blame reads (D19), so names and colours come from there. A page writes the record for an
  id it minted once the id reaches the document (`registerMarkIDsListener`), in a transaction
  of its own (`SUGGESTIONS_ORIGIN`, not counted as an edit waiting); the first record of an
  id stays. A record is untrusted: a time from the future reads as unknown, and a record is
  "You", and counts for `isOwnSuggestion`, only when it names this browser's person **and**
  one of this browser's own Yjs client ids wrote it (anyone with the link can copy a person
  id; nobody can write under another browser's client id). A record is deleted only in its
  decision's write; one an undo brings back without its record is written again. Ids are
  `s` and 22 base64url characters.
- **Decisions are committed by the room.** The room orders decisions and their effects, not
  just verdicts, and owns their sequence:
  - The page computes the decision's Yjs update against its copy of the note (a headless
    edit, `editYState`, with the batch functions, deleting the decided suggestions' records,
    as the page's "jot decisions" writer, which continues one client id while the page holds
    its last update) and sends it (`MESSAGE_DECIDE`: request
    number, verdict, `base` = the number of the last decision its copy holds, up to 256 ids,
    the update).
  - The room commits it only when no id has the other verdict and `base` is its stored
    decision number, and stages it first: it applies the update to a copy of the note, which
    must hold everything the update depends on, differ from the note and fit the cap. One
    SQLite transaction then stores that state as the note, records the verdicts of the ids
    the note carries as suggestions (others cost nothing) and takes the next number. Only
    once it commits does the update reach the live note, and every page that connected with
    the `jd` parameter gets it with its number and the committed ids + verdict in `held` in
    one message (`MESSAGE_DECIDED`, request 0, status `DECIDED_COMMIT`), so the page applies
    the update, logs the exact room verdict, and clears its undo history in one callback; a
    page without it (an older release's tab) gets a plain sync update. A failed transaction
    leaves the note and every page as they were. On connect the room sends the number
    before the sync step 2, and the page takes it as its base only once synced.
  - Otherwise nothing is applied: **stale** (another decision went first, or the update
    depends on edits the room doesn't hold yet) carries the number to catch up to, and the
    page waits for it, computes again and resends, waiting longer each time (stale requests
    cost nothing); **denied** names the ids decided the other way,
    with their verdicts, and the page decides the rest; **refused** is a fenced socket
    (D34), a stuck note, an update that changes nothing, a note at its cap (D05), a socket
    past 60 commits a minute, past 20,000 decided ids (D16), or a transaction that failed. The same verdict again is committed (it finishes a suggestion
    that came back, a replica's copy).
  - A decision is in the room's state, with its verdict, or it isn't: nothing is left for a
    page to write later.
  - Deciding needs a connection: offline, the page says so and applies nothing. The records
    go with the note at expiry (D06).
  - **A decision clears every page's undo history.** When one lands on a page (its own, or
    another page's number rising past the one it held), the binding's UndoManager forgets
    both stacks. Undo never reaches a decided suggestion's text, wherever it sits (a table,
    a run nested in another).
- **Review.** A card for the suggestion at the caret (or under the pointer) shows the
  author, what they suggested and when, with Accept and Reject, each named for its suggestion
  ("Accept Ana's suggested replacement: …"). It never covers the lines after the suggestion:
  beside the text when the window has room on the right, under the line when nothing follows
  it and the dock leaves room, otherwise above the line; when none of those fits (a line at
  the top of a phone's window, with text after it) it goes over the text, between the top bar
  and the dock, and lets presses through but for its buttons. It follows every edit. ⌘⌥N /
  ⌘⌥P move between suggestions, ⌘⌥A / ⌘⌥R decide the one at the caret; a dock chip ("3
  suggestions") holds Next, Previous, Accept all and Reject all, which ask first, with the
  count ("Accept all 3 suggestions? This can't be undone."). A polite live region announces
  the suggestion the caret enters, and one status region, always mounted, carries the
  notices. The markup's `describe` gives "suggested deletion by Ana" and `details` points at
  the card.
- **Look.** Inserted text underlined, deleted text struck through, each on a tint of its own
  token (`--suggest-ins`, `--suggest-del`, light and dark, above 5:1 on their tints), never
  colour alone; visually hidden start and end cues and a forced-colours rule in
  `globals.css`, in the `reset` layer, since the markup's `<del>` and `<ins>` carry no class
  (D28).

## Why

- The library owns the hard part (what an edit becomes); jot only adds what it says apps
  must: authorship and ordering.
- The registry already maps browsers to people for blame; one more small root keeps
  suggestions attributable after reloads and across tabs without accounts.
- A per-id first verdict orders verdicts but not their effects: each page computes its
  decision on the copy it has. Committing the computed update in the room, against the
  room's own sequence, makes the effects sequential without the Worker running Lexical
  (D03, D34), and leaves nothing for a page to write later: no number in the note to forge
  or roll back, no decision granted but missing.
- Clearing the undo history is sound for every shape a suggestion can take (inside a table,
  nested in another run); taking only the decided parts out of undo steps would have to
  follow every one of them.

## Consequences

- Decisions on one note are serial: a page whose copy lags computes again once it holds the
  last decision (about one relay round trip, more on a slow link, up to 8 s before it says
  so).
- Undo can't take back a decision, and no edit made before a decision (on any page) can be
  undone after it; edits after it undo as usual.
- A decision is a headless edit of the whole note, on the page: proportional to the note's
  size (2 MB at most), once per click and per stale retry.
- Deploys: a page sends `decide` (66) only to a room that knows this form; Workers deploys
  the Worker, its Durable Object class and the assets together, and a code update restarts
  the objects, so a page and its room run one release. A page of this release meeting an
  older room (only while a deploy rolls) has its socket closed on 66 and reconnects; the
  decision is not made and the page says the note didn't answer.
- Suggesting mode inherits the library's limits (text within one paragraph, nothing inside
  code; see its docs).
