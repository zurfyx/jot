# Product

jot is a full-page note that anyone with the link can edit at the same time. It lives at
**jot.rovira.sh** and exists to put Lexical's Yjs 14 collaboration binding, `@lexical/y`, in
front of people as Lexical's `main` has it, ahead of its npm releases: a public playground
for the near-production version of the engine.

## What a person can do

- **Start a note.** The landing page's "Start a new note", ⌘↵ (Ctrl+Enter off Mac), any key
  typed on the page outside a field, the New note card or the footer's New note opens a new
  note at its own link, `/n/<id>`, connected and ready to share from the first keystroke.
  ⋯ → New note and ⌘K → New note do the same from a note. An old `/new` link opens a fresh
  note too (D23).
- **See the example.** "See the example" and the example card open `/new?example`, which
  creates a real shared note at once, fills it with an offsite plan and moves to its link,
  `/n/<id>`. Two demo collaborators, "Ana (demo)" and "jot AI (demo)", edit it live for
  about 20 s: Ana adds a to-do and a table row, then jot AI turns the agenda sentence into a
  bulleted list while "you" type in it. Blame is on, so three authors show. They run in
  the visitor's own tab as real Yjs peers, so a second window on the link sees their edits
  and carets through the relay. A banner above the title says "Example note · Ana and jot
  AI are demos in your browser", with Copy link and Start blank (a new note); ⋯ → Replay demo
  runs it again. Only the tab that created the example runs them (a duplicate of that tab
  waits, and takes over if the original closes); leaving the page stops them, and a reload
  brings them back idle. They stop writing as soon as the note is full or read only.
  Examples expire like any note (D20).
- **Share it and see who is here.** Clicking the bare facepile top right opens the People &
  Share popover (D47): everyone currently connected (with live `editing` / `idle` status, `"jot
AI · writing"` while Ask AI runs, and one-click jump to any remote collaborator's live caret),
  **Copy live link** (or ⌘⇧C, or ⋯ → Copy link), **Copy snapshot link**, **Export `.jot`**, and
  the note's size against its 2 MB cap. The link is the whole access model.
- **Share a permanent read-only snapshot.** Copy snapshot link in the People & Share popover (or
  ⋯ → Copy snapshot link) packs the note's full Yjs
  state (rich text, Blame attributions, pending Suggestions, and Comment threads) into a
  self-contained `/s#<base64url-deflated>` link up to 16,000 characters. Opening `/s#...`
  renders the note 100% in the browser with zero WebSocket connection and zero Durable Object:
  Blame is toggleable, Comments and Suggestions stay readable in the side panel with writes
  disabled, and **Edit a copy** forks the snapshot into a fresh live `/n/<id>` note. Notes too
  large for a link (or browsers without `CompressionStream`) fall back cleanly to downloading a
  `.jot` file (D46, D47).
- **Back up and import `.jot` files.** Export `.jot` in the People & Share popover (or ⋯ →
  Export `.jot`) downloads `<slug-or-jot-note>.jot`
  (the `JOT1` binary format, up to 2 MB) from any live note or `/s#...` snapshot. ⋯ → Import
  `.jot` or the landing page's left hero card (**Open a `.jot` file**, click or drag-and-drop)
  validates the file and opens a fresh live `/n/<id>` note with its text, Blame, Suggestions,
  and Comments intact without overwriting any open note (D46).
- **Come back to one.** The landing page lists the notes this browser opened, right below
  the hero under "Your recent notes": each note's first line (or "Untitled note"), the start
  of its text and when it was last opened, the example marked as such. Six show, then Show
  all; a note can be removed from the list, or the whole list cleared after a question.
  The list lives only in this browser, nothing about it reaches the server, and a note not
  opened here for 90 days drops off, since it may have expired. With no recent notes the
  landing page shows no list (D30).
- **Join one.** Paste a jot link or just its code into the landing page's quiet "Or paste a
  note link to join it." line. It says which note it opens, or that the text isn't a note
  link or code.
- **Write together.** Rich text with headings, bold, italic, underline, strikethrough,
  inline code, links, bulleted, numbered and todo lists, quotes, code blocks (highlighted,
  with a language picker) and tables. Markdown shortcuts while typing; **Aa** in the bottom
  dock for block types and formats; a ⌘K menu (New note, Copy link, Toggle theme, Add comment,
  Switch Editing / Suggesting, Insert table, Add paragraph to list item, Go home). Collaborators' carets show their name and
  colour, and their faces sit in the bare facepile top right (D47).
- **Comment on text.** Selecting non-empty text in the note offers a quiet floating Comment
  button near the selection (also ⌘⌥M, Ctrl+Alt+M off Mac, or ⌘K → Add comment). Submitting
  anchors the thread to the selected range through `@lexical/mark` (`markIds`) and stores the
  thread in the note's `jot-comments` Yjs root, synced live across everyone on the note and
  offline-ready. Open comment anchors show a warm highlight in the text; clicking a highlight
  opens the side panel's `Comments` tab at that thread, and clicking a thread jumps back to its
  anchor. Threads support inline replies, idempotent `+1` reactions, `Resolve` / `Reopen`
  (hiding active highlights on resolved threads while keeping their anchors so reopening
  restores them), and an `Open` / `Resolved` filter. If commented text is deleted, the thread
  stays visible with its saved quote and a quiet "Original text removed" label, and remains
  replyable and resolvable (D45). The dock's side panel toggle badge counts open comments plus
  pending suggestions.
- **Suggest instead of editing.** The dock's icon-only Suggesting pen (or ⌘⌥S, Ctrl+Alt+S off
  Mac) turns Suggesting on: what you type is underlined in green, what you delete stays,
  struck through in red, and replacing a word keeps both until someone decides. A compact
  numeric badge on the pen shows how many suggestions wait. Everyone on the note sees the
  suggestion arrive with your name. Moving the caret into one (or pointing at it, or ⌘⌥N /
  ⌘⌥P) opens an inline card: who suggested what, when, Accept and Reject (⌘⌥A, ⌘⌥R). Opening
  the **side panel** (`Suggestions` tab) lists every pending suggestion in document order with
  click-to-jump, per-item Accept and Reject, confirmed Accept all and Reject all when several
  wait, and real decisions committed during this session with their room `#N` sequence number
  (D39, D44). Decisions are final: once one lands, nobody's undo reaches back past it. The
  note takes them one at a time: if two people decide at once, the second is decided again on
  top of the first (or told the first already settled the same suggestion). Deciding needs a
  connection. Suggesting covers text within a line: new lines, formatting, block types, to-do
  boxes, tables, code (its text and its language) and Ask AI wait for Editing, and the page
  says so when something can't be suggested (D39).
- **See who wrote what.** ⋯ → Show blame underlines each person's text in their colour and
  puts a bar with their name beside each run of lines they wrote most of. A "Blame" chip
  in the dock opens the legend: each person's share in characters; a click on a name
  fades everyone else; Hide blame. Hovering text says who wrote it and when they were
  last active (for jot AI, who asked). Deleted text is not shown (D19).
- **Ask AI.** Clicking the dock's sparkle `✦` (or pressing ⌘J / Ctrl+J) morphs the
  dock inline into a single-line prompt for an instruction ("Make it a list", "Shorter", or
  anything; D44). It applies to the selected blocks, or the block with the caret, tinted
  while open or running; nothing is sent until the person presses Ask. A model on the device
  does the work, never a server: Chrome's built-in Gemini Nano on desktop Chrome and Edge,
  or, wherever WebGPU runs (phones included), a small (300 MB) or larger (990 MB) open model
  through WebLLM. jot picks the one that fits the device, and ⋯ → AI model (or the side
  panel's `AI` tab) lets the person choose, see what each downloads and delete a download. A
  WebLLM model downloads only after the person agrees in a card rising above the morphed dock
  ("Ask AI needs a 300 MB model on this device… Download it?", with a mobile-data note on
  phones), with live progress and Stop; where no model can run, the card says why. The answer
  is written by **jot AI**, a collaborator of its own in violet with a named caret, so
  everyone on the note sees the edit arrive and blame credits jot AI with what it changed,
  asked by the person. It doesn't rewrite tables, or blocks that hold suggestions until they
  are decided. One request at a time; Esc or Stop cancels it (D21, D26, D44).
- **See the note's state.** The status pill shows the concise state alone: "Synced", "Saving…"
  the moment you type, "Saved" once the server has acknowledged every edit you made,
  "Connecting…", "Offline" (as soon as the browser reports the network gone, or "Offline · N
  waiting" when this browser can't keep edits on this device), "Saving 3 edits…" while
  reconnecting, "Back online · merged", "Note full", or "Read only" (D44). It never says Saved
  or Synced while an edit of yours is still on its way. The note's Yjs size lives in the
  pill's tooltip and in ⋯ → Note info, alongside the 2 MB cap meter, who is here, and until
  when the note is kept.
- **Work offline on purpose.** ⋯ → Work offline, or a click on the pill, disconnects the
  note and keeps it editable, so a merge can be tried: edit in two windows, then
  Reconnect; blame then shows for four seconds, so the merge is visible. Losing the network
  behaves the same way.
- **Keep typing through anything.** Every edit the server hasn't taken yet is kept on this
  device (the browser's IndexedDB) until it has. Reload, close the tab, go to another note
  and back, or lose the network: the note opens with those edits next time and sends them.
  Nothing asks before you leave, because nothing is lost; only where this browser can't keep
  them (a private window, storage turned off or full) does the page say so, count the edits
  waiting, and ask before the tab closes (D38).
- **Clear what this device keeps.** On a shared computer, ⋯ → Local copies says how many
  notes hold unsynced edits here and clears them all, warning that unsynced edits are lost.
  Local copies also expire on their own 90 days after they were written (D38).
- **Read how it works.** `/docs` is a short guide for Lexical developers: a quick start
  that opens a jot note in an editor of your own, how a note is stored in Yjs (with a live
  inspector: type, and watch the Yjs tree change), presence, offline merging, blame,
  suggestions, comments (and the Yjs-root vs server-records storage boundary), the AI peer, size
  limits, the relay and server-side editing. Every code block is a real, compiling file from the
  repo, or a declaration cut from one.

## Promises

- **The link is the key.** Ids are 128 random bits; there are no accounts and no listing.
  Anyone with a link can read and edit that note (D02). The recent notes list is this
  browser's own, kept in its storage (D30).
- **Notes expire.** A note is deleted 90 days after its last visit (D06).
- **Notes stay out of search engines.** Note pages, snapshot pages (`/s`) and the API are
  marked `noindex, nofollow` and, with the links that create a note, disallowed in
  `robots.txt`; only the landing page and the docs are indexable, listed in the sitemap, and
  the docs are also Markdown for assistants (`llms.txt`) (D17, D32, D46).
- **Notes are small.** A note holds up to 2 MB of Yjs state. At 1.6 MB the page says
  "This note is almost full"; when an edit no longer fits, the page goes read only and says
  "This note is full. Start a new note to keep writing.", and that the edits that didn't fit
  are kept on this device, with Copy your version (D05, D38).
- **Offline edits are never lost.** Edits kept on this device go into the note the next
  time it opens. If the note changed underneath them meanwhile (it was created again after
  expiring, or upgraded to a newer layout), they go in as leftovers, at the top under
  "Offline edits that didn't merge · <time>", for the person to merge; a copy that can't be
  put back waits under ⋯ → Offline edits, read only, to copy back in (D34, D38).
- **Layout 4 is the floor.** A note stored in an older `@lexical/y` layout is migrated to
  layout 4 the first time it opens; one from before the binding froze its layouts can't be,
  and doesn't open (D36, D43).
- **A newer note is never misread.** A tab running an older jot never writes over what it
  can't read. A note in a document layout its binding can't read refuses it, and the page
  reloads into the release that can (D34); a note with suggestions opens read only in a
  tab from before them (D29, D40).

## Not in scope

Accounts, permissions, version history, search, private drafts, and keeping live notes on the
device: this device keeps only edits the server hasn't taken yet, and opening a live note
still needs the server (portable `.jot` backups and `/s#...` snapshots are explicit user
copies, D46). jot is a playground, not a place to keep things.
