# D39: Suggestions on `@lexical/mark`'s flavors; authors in the note; decisions ordered by the room

Status: `PROPOSED`

## Context

jot is the live test bed for Lexical's Suggesting mode (meta/lexical#10080, experimental in
`@lexical/mark`). A suggestion is an id on ordinary leaves in two mark flavors
(`suggestedInsertionIds`, `suggestedDeletionIds`); a replacement is a pending deletion
followed by a pending insertion under one id. The library records edits as suggestions and
decides them (`$acceptSuggestions`, `$rejectSuggestions`), and leaves three things to the
app: who made a suggestion and when, how two people deciding one suggestion differently are
ordered (merged, an accept and a reject delete both texts), and the chrome.

## Decision

- **The editing is the library's.** Every jot editor carries `SuggestionExtension` (off)
  and `SuggestionMarkupExtension`; the note page's session turns Suggesting on per page
  (Editing by default, remembered for the tab in `sessionStorage`). The switch sits in the
  dock after Aa, and ⌘⌥S (Ctrl+Alt+S) and ⌘K switch it. While Suggesting, what the library
  can't record is off: Aa, the markdown shortcuts, the code block's language picker, ⌘K →
  Insert table, and Ask AI (jot AI writes as a collaborator, not as a suggestion). A refusal
  (`SUGGESTION_REFUSED_COMMAND`) is a short notice above the dock that says why.
- **Authors live in the note.** A third root, `jot-suggestions` (`SUGGESTIONS_ROOT`), maps
  suggestion id to `{ p: person id, t: Unix seconds }`, the person id of the people registry
  blame reads (D19), so names, colours and "You" come from there. A page writes the record
  for an id it minted once the id reaches the document (`registerMarkIDsListener`), in a
  transaction of its own (`SUGGESTIONS_ORIGIN`, not counted as an edit waiting); the first
  record of an id stays. `isOwnSuggestion` is "this page minted it, or the record names this
  browser's person", so a reload still joins its own suggestions. Records are about 40
  bytes, under the 2 MB cap (D05), and are not deleted when a suggestion is decided (an undo
  brings the suggestion back, named). Ids are `s` and 22 base64url characters.
- **Decisions are ordered by the room.** The page asks the note's object to decide
  (`MESSAGE_DECIDE`: a request number, a verdict, up to 256 ids); the object records the
  first verdict per id in SQLite (`suggestion_decisions`, one transaction per message) and
  answers only the sender (`MESSAGE_DECIDED`: per id allow, deny or refused, and the verdict
  it holds). The page applies only what is allowed, in one editor update with the batch
  functions. The object imports no Lexical and never looks at the note: it orders ids.
  - The same verdict again is **allowed**: applying a decision twice changes nothing, and it
    lets anyone finish a decision whose page went away before applying it.
  - A socket the fence keeps out (D34), or a stuck note, decides nothing (every id refused).
    Past 20,000 decisions in one note, new ids are refused (D16). The record goes with the
    note at expiry (D06).
  - Deciding needs a connection: offline, the page says so and applies nothing.
  - **A decision is the room's, not the page's: it is not on anyone's undo stack.** The page
    applies an allowed decision to the note's Y.Doc, not through its editor: a headless edit
    (`editYState`) of the note's state with the batch functions, written as one "jot
    decisions" writer per page and applied under its own origin. The binding reads it as a
    collaborator's change, so Undo takes back the person's own last edit and never brings a
    decided suggestion back; nothing reopens a verdict in the room. A suggestion that comes
    back anyway (a replica that kept it, someone's later edit under its id) is finished with
    the room's verdict, which is the only one it allows.

- **Review.** A card for the suggestion at the caret (or under the pointer) shows the
  author, what they suggested and when, with Accept and Reject. It never covers the lines
  after the suggestion: beside the text when the window has room on the right, under the
  line when nothing follows it, otherwise above the line; only when the line sits at the top
  of the window with text after it does it go under the line, and then presses go through
  it to the text, but for its buttons; ⌘⌥N / ⌘⌥P move between
  suggestions, ⌘⌥A / ⌘⌥R decide the one at the caret; a dock chip ("3 suggestions") holds
  Next, Previous, Accept all and Reject all. A polite live region announces the suggestion
  the caret enters. The markup's `describe` gives "suggested deletion by Ana" and `details`
  points at the card.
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
- First-writer-wins per id in the Durable Object is the smallest server that makes "two
  people, two verdicts" safe, and it keeps the Worker free of Lexical (D03, D34).

## Consequences

- Undo can't take back a decision; deciding is final, as on a server. The person's undo
  after it takes back their own last edit, which can be the suggestion they typed (then its
  text goes the way collaborative undo always goes: their own insertions out).
- A decision is a headless edit of the whole note: proportional to the note's size (2 MB at
  most), once per click.
- A decision whose page dies between the room's answer and its own update leaves the
  suggestion pending; its verdict is the only one the room accepts for it.
- Records outlive their suggestions (tens of bytes each).
- Suggesting mode inherits the library's limits (text within one paragraph; see its docs).
