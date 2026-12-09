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
  dock after Aa, named by the mode it shows ("Editing" or "Suggesting"; on a phone the word
  is read, not shown, and the pen gains a plus); ⌘⌥S (Ctrl+Alt+S) and ⌘K switch it. While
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
  id; nobody can write under another browser's client id). A record goes with its
  suggestion: in the decision's own write, or when its author's page sees the suggestion
  leave the note (an undo; a redo writes it again). Ids are `s` and 22 base64url characters.
- **Decisions are ordered by the room.** The room orders decisions and their effects, not
  just verdicts:
  - Every decision the room grants gets the next number, logged in SQLite
    (`decision_log`), beside the first verdict for each id (`suggestion_decisions`). The
    page's write of a decision records that number in a fourth root, `jot-decisions`
    (`DECISIONS_ROOT`, key `seq`), in the same Yjs transaction as its effect.
  - A page asks (`MESSAGE_DECIDE`: request number, verdict, the last decision its copy holds,
    up to 256 ids). The room grants decision n + 1 only when its own copy of the note holds
    decision n and the page's copy does too; otherwise the page asks again shortly. So every
    decision is computed on a copy that holds every earlier one, and two decisions made at
    once apply one after the other, whatever they overlap. Only the sender hears the answer.
  - Per id: never decided, the verdict is recorded and allowed; decided the same way, it is
    allowed again (it finishes a suggestion that came back, under a new number); decided the
    other way, denied; not in the note's text at all, missing, with the verdict it was decided
    with if it was (the room reads which suggestion ids the note's Yjs items carry, never
    Lexical), and missing ids cost nothing.
  - A decision granted to a page that never wrote it (closed, offline, refused) is not lost:
    after a 4 s grace the room hands it, with its number, to whoever asks next, and to every
    page that connects; that page applies it first. Whoever finishes it applies exactly the
    room's verdict.
  - The page applies a granted decision to the note's Y.Doc, not through its editor: a
    headless edit (`editYState`) of the note's state with the batch functions, written as one
    "jot decisions" writer per page, applied under an origin naming the binding, so the
    offline session keeps it on the device like the page's own edits (D38), and the binding
    reads it as an applied update, on no undo stack.
  - **A decision is final on every page's undo.** When a transaction that sets
    `jot-decisions` lands on a page (its own decision or another's, through the relay), every
    undo and redo step there forgets the parts that would take the decided suggestion back:
    the text an accepted insertion kept (undoing its typing would delete agreed text) and text
    inside a decided mark that was deleted before the decision (undoing that would restore
    text nobody decided on). The rest of each step stays undoable.
  - A socket the fence keeps out (D34), a stuck note, or a socket past 60 requests a minute
    decides nothing; past 20,000 decided ids in one note, new ids are refused (D16). Deciding
    needs a connection: offline, the page says so and applies nothing. The records go with
    the note at expiry (D06).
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
  decision on the copy it has. Numbering decisions, carrying the number in the note, and
  granting the next one only on a copy that holds the last makes the effects sequential
  without the Worker running Lexical (D03, D34): the room reads two things from Yjs items
  (the number and which suggestion ids are present) and never the document's meaning.

## Consequences

- Decisions on one note are serial: a page whose copy lags waits for the last decision
  (about one relay round trip, more on a slow link, up to 8 s before it says so).
- Undo can't take back a decision; deciding is final, as on a server. An undo right after
  it takes back the person's own last edit, without the decided parts.
- A decision is a headless edit of the whole note: proportional to the note's size (2 MB at
  most), once per click.
- A decision write the relay refuses at the cap (D05) stays missing; after the grace every
  page that asks is handed it and is refused the same way, so decisions on a full note stop.
- Deploys: a page sends `decide` (66) only to a room that knows it; Workers deploys the
  Worker, its Durable Object class and the assets together, and a code update restarts the
  objects, so a page and its room run one release. A page of this release meeting an older
  room (only while a deploy rolls) has its socket closed on 66 and reconnects; the decision
  is not made and the page says the note didn't answer.
- Suggesting mode inherits the library's limits (text within one paragraph; see its docs).
