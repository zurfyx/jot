# Testing

Four layers: unit and Durable Object tests in Vitest, end-to-end tests in Playwright (the
dev server and the production build), and the visual suite. CI (`.github/workflows/ci.yml`,
D10) runs them in these jobs:

- `static`: lint, typecheck, format check and `pnpm build`;
- `test`: `pnpm test`, both Vitest projects;
- `e2e-shard`: `pnpm e2e` in the Playwright image (D27), in three shards at once
  (`e2e (1/3)` to `e2e (3/3)`), with every Playwright project, the visual ones included;
- `e2e`: waits for the shards and passes only when every one of them did;
- `zizmor`: audits the workflows themselves.

`static`, `test` and `e2e` are the required checks.

## Unit (`pnpm test`, project `unit`)

Vitest in Node, next to the code (`src/shared/**/*.test.ts`, `src/client/**/*.test.ts`,
`src/docs/**/*.test.ts`, `scripts/**/*.test.ts`):

- note ids: 22 base64url characters, 128 bits, no repeats, strict validation (the last
  character must be one of A, Q, g, w; no fixed words such as `public`);
- link and code parsing for the paste field, including hosts that only look like jot's;
- link normalisation for Aa's link field (no `javascript:` links);
- cap logic: the warn and full thresholds and the update bound; the page's size estimate
  is what the relay would store, not the deleted content an undo stack keeps alive;
- size and copy formatting for the pill and Note info ("238 KB", "1.72 MB", "2 MB", edits
  waiting, the kept-until date);
- the read-only banner (`editor/readOnly.test.ts`): a newer schema or layout (or no cause)
  asks for a reload, an older layout says it is being upgraded, an edit the note can't keep
  asks to copy first and then reload, and content or records this release can't read ask for a
  copy without promising a reload;
- the migration from local drafts (D23): a leftover draft moves to the new note's pending
  copy under the Web Lock (none taken without a draft); of two tabs claiming at once only
  one gets it, and the draft is re-read inside the lock; with no room for the copy the
  draft stays; denied storage or a refused lock never throw, and `newNotePath` still gives
  a fresh note; a stored copy reads back as its Yjs update, and anything else (bad JSON, an
  empty state, bad base64, bytes that aren't an update) reads as nothing; only
  `jot:pending:` keys count as copies;
- the generation fence's wire forms (`src/shared/fence.test.ts`): the handshake round-trips
  through the socket URL, is absent for a client from before the fence and refused when
  malformed; the upload envelope round-trips and refuses trailing bytes, other versions
  and bad fields; the handoff (`editor/handoff.test.ts`) quiesces first, uploads the same
  bytes on every retry with backoff, resolves only on an acknowledgement of exactly that
  upload (a bare hash, or one for another note, replica, generation or version, is not),
  keeps a draft only for what could not be committed, stops at a refusal, and a copy gives
  up after its attempts; a record's source view renders with jot's nodes
  (`recovery/render.test.ts`), one recording a higher schema version too, and bytes that
  are no state say so;
- confirmation: the server's state vector confirms inserts it covers, never deletes; what a
  document restored from this device holds beyond its base, deletions included, is
  unconfirmed, and without a base the whole document is (D38);
- the save state (D37): "Saving…" shows the moment an update is unacknowledged and ends 600
  ms after everything is acknowledged, however long that took; a run of keystrokes keeps it
  on without a flicker, and a pending end never ends a newer "Saving…"; the pill's words for
  every state (`status.test.ts`), the binding's seed reading as "Connecting…", a write that
  isn't an edit as "Saving…" without the hold, and across every combination of connection,
  sync, Work offline, edits waiting, merged, edited and binding status it never says Saved
  or Synced while anything is unacknowledged, or while "Saving…" is held after an edit; the
  network listeners (`network.test.ts`): `offline` closes a connected or connecting socket
  and leaves one retry loop (none while the page keeps the provider off); `online` connects
  at once between retries, or closes the attempt in flight and lets its retry run, with the
  backoff reset (not while the page keeps the provider off); both go when stopped; the leave
  guard asks only while its signal is true and listens for `beforeunload` only then; the
  pill says "Offline" (tooltip "Offline · saved on this device · <size>") while the edits
  waiting are kept on this device, and "Offline · N waiting" where they aren't (D38, D44);
- local edits (`editor/offline.test.ts`, D38, IndexedDB from `fake-indexeddb`, Web Locks
  faked): a page's edits are stored under the note and its generation and a reload starts
  from them, with a client id none of the stored rows has; a tab still open keeps its rows;
  nothing is stored once the server holds everything; a note opened again in the same page
  (in-app navigation) waits for the session that let go of it and starts from what it
  stored; a note that moved on gets them as leftovers at the top under the label, the
  note's version of a block both sides changed kept (paragraphs, list items, headings, code
  blocks, check items), in what the binding stored as well as what the editor shows, and one
  undo takes them out; a store that won't open is tried again by the next page and reads as
  `unavailable`; slots and captures past 90 days go (every note's), a slot that old is never
  loaded, and the startup purge creates no database where there was none; Clear local
  copies counts the notes with unsynced edits and clears them all; a slot with a row that
  doesn't read is kept as a capture of the rows that do, once however many pages read it at
  once, and so is a copy set aside because the note couldn't be built from it; a capture
  whose resolved mark is refused, or never lands because the tab closes, goes in once on the
  next open after the stale-claim time, and another capture taken at the same moment by a
  tab that died is not recorded as written and still goes in; a failed preflight capture
  enumeration fails closed without entering replay, preserves pending captures, and recovers
  cleanly on the next open once reads succeed; a failed preflight delete disables replay and
  does not duplicate receipted leftovers; receipted captures are kept until the server holds
  the document across serial and overlapping unsynced refreshes; a remote receipt arriving
  before claim, during claim, or during the post-claim existence check blocks duplicate
  insertion; two tabs concurrently restoring one closed writer on a moved generation make one
  capture and insert leftovers once (J-008; IME composition preservation across remote delete
  and code re-tokenization for J-010 is covered upstream in `@lexical/y`'s
  `CompositionRetokenizeOnDelete.test.ts`); the failed-recovery fallback omits
  already-receipted captures while listing unreceipted ones; `putOnce` fails closed on a
  failed read instead of overwriting a claimed or resolved capture, and `legacy.ts` keeps the
  localStorage copy to retry on a failed read while uploading when there is no store or a
  write is refused; a D18 copy taken by two pages at once is one capture;
- blame: two peers' documents turn into lines of runs (a heading, bold text, a line break,
  a list, typing inside someone else's line), matching Lexical's lines; shares in
  characters; unregistered clients stay unattributed; two people with one colour are
  kept apart; nested blocks and inline nodes in hand-built deltas; malformed deltas never
  throw; line matching skips unknown lines, never pairs an unreadable one (a line with an
  embed it can't measure), and finds a block a peer moved out of storage order;
- blame and moves: the binding writes no move records (`↷`), so a moved line is written
  again by its mover; when Bea moves her line "same" above Ana's "same" the two are painted
  Bea then Ana, never swapped; a line joined from a moved one ("onefour") gets its main
  author, and the others keep theirs; when the walk of the note's lines (`moves.ts`, which
  still reads the move records of layout 2) disagrees with the delta, every line is marked
  unreadable;
- painting: runs map onto text nodes and line breaks in one sweep, linear on long lines;
  the recompute debounce still runs at least once a second while updates keep coming;
- the people registry: entries parsed defensively, the newest entry names a person, a
  last-seen time from the future is ignored, "you" only for this browser's client ids
  (a stranger claiming your person id is someone else); a tab writes its entry on its
  first edit or deletion (not on remote updates) and refreshes it at most every ten
  minutes; blame's flash after a reconnect, a choice made during it keeps the snapshot
  and focus, and a restarted flash;
- facepile and presence helpers (`editor/people.test.ts`, D47): desktop (3) and phone (2) face
  slicing with `+N` overflow, `"People and sharing, N online"` accessible labels, Unicode-safe
  initials, and defensive awareness cursor validation;
- in-tab peers (D20): a peer starts from the note and syncs both ways without echoing,
  writes under its own client id with its registry entry (kind and `askedBy`), relays its
  presence and caret (resolvable by the page's binding) into the note's awareness, comes
  back after the provider drops remote states on disconnect, stays visible to another client
  after the relay's removal of the page's states, writes nothing while the note is read only
  or full (or its host says no), writes its registry entry on its first change and refreshes
  it at most every ten minutes, gets a new client id every time it is re-created (only
  showing its caret writes nothing), removes its presence and its listener on dispose while
  its writes stay, and never throws from an edit;
- the example's controller: an empty note is seeded once, marked played, adopted and
  played; a note with content is never seeded; a played example brings the collaborators
  back idle under new client ids, writing nothing to the note; it waits for the first
  sync and a writable note, checked again when the queued join runs; the script stops
  when the note turns full or read only, and Replay then does nothing; a duplicated tab
  stays out while the original holds the lock and takes over, idle, when it closes; a
  Strict Mode remount still starts it; two creators that both saw an empty note make
  one plan;
- Ask AI (D21): the Prompt API is found only with both methods, availability is asked with
  the options `create` gets and never throws, download progress reads as a fraction; a
  heading, bold text and a list export as Markdown, and so do blocks that start or end with
  a line break and code blocks with blank first and last lines; a caret in a list targets
  the list (and the field says "the whole list") and a selection every block it touches,
  tables are refused; a reply replaces its blocks (an empty one changes nothing), rewriting
  blocks of the same kind in place, code blocks round-trip, only http, https and mailto
  links survive, and only an unambiguous `markdown` fence is unwrapped (single and multiple
  code blocks keep theirs); the snapshot sees underline and alignment that Markdown drops.
  With a fake model on a real binding: nothing is sent before Ask; jot AI joins only once
  the model is ready, writes the reply under its own client id with its registry entry (kind
  `ai`, `askedBy`) and its caret, and is credited only with the words it changed (the old
  block keeps its text nodes, and takes the reply as one splice per changed run of words);
  on someone else's note, an asker who has typed nothing is recorded as this browser's own
  and named by `askedBy`; it writes into an empty block, shows the download, runs one
  request at a time, and a cancelled request never resets a newer one; it writes nothing
  (registry included) when cancelled, when the target changed meanwhile (underline
  included), when the note turned read only, has no room or the passage is over the context
  window; a request that settles after the field closed forgets its target; it refuses
  without a target, on a read-only note and with an empty reply, and leaves the note a while
  after writing or when the page closes, coming back under a new client id as the same
  person in blame;
- jot AI's splices: the word diff turns random pairs of texts into each other with
  ordered hunks apart, changes whole words and never splits a character; applied to a text
  node it reaches the target and keeps the node; under `@lexical/y` jot AI's client holds
  only the words it changed; and a rewrite racing a peer who types inside a word the
  rewrite keeps leaves the peer's text in that word, on both clients;
- Ask AI's models (D26): phones (UA-CH, the user agent, an iPad's touch), little memory and
  small screens count as small; the default is Chrome's model when available, else Small or
  Larger with WebGPU, else Chrome's download, else none, and a chosen model that can't run
  gives way to it; each WebLLM model picks its f16 or f32 build from the adapter, and its
  state reads Ready, Downloaded, Partly downloaded, Needs download or Not supported; the
  reasons for no model; the choice is kept and unknown values ignored; both builds of Small
  and Larger are still in WebLLM's prebuilt list at the URLs and context window jot uses.
  WebLLM's cache, over an in-memory Cache Storage: complete only with the manifest, every
  shard, the tokenizer, the config and the WebGPU library (each missing one makes it
  partial), another model's files don't count, and clearing removes a build's files and no
  one else's; the stage of each WebLLM progress text. The WebLLM backend, over a fake worker
  and cache: it starts no worker for a model that is missing or partial and asks for
  consent; a yes downloads with "Downloading" while fetching and "Loading" once loading; a
  complete model loads offline as "Loading" from its first report; a `NeedsDownload` from
  the offline load asks for consent; cancelling a download stops the worker and clears its
  files, and a retry started at once waits for that cleanup (so it never deletes the retry's
  download); cancelling a cached load keeps them; a reply interrupted on abort keeps the
  model; a cut-off reply is refused; the worker stops five idle minutes after its last use
  (fake timers) and at once after a failed load; the worker's script is served with
  `Referrer-Policy: no-referrer` (`public/_headers`), which Hugging Face needs from a
  workers.dev Preview; a reply's budget is about twice the passage, within what the prompt
  leaves of the context window; and a Qwen3 reply loses an empty thinking block at its start
  and nothing else. The controller, with a downloadable backend: it asks before downloading
  and Not now downloads nothing, downloads after a yes with progress and then writes, asks
  again (and downloads nothing) when the model changed after the question, runs nothing on a
  yes for a download the model no longer needs, asks again for an evicted model without jot
  AI joining, forgets its target and asks nothing when the field closed during the cache
  check, drops a stale question when the field opens again, refuses a passage over the
  model's limit before anything is sent, writes nothing for a cut-off reply, an overlong
  prompt or a model that won't load, and Esc during the download writes nothing;
- the chunk boundaries also keep WebLLM out of every page: only its worker imports it;
- the example's script: Ana seeds the offsite plan; the demo (all at once) ends with Ana's
  to-do and row, jot AI's list and "your" words, three authors in blame; `resetDemo` puts
  the seed back and a replay reaches the same end; steps whose part was edited away are
  skipped; an abort stops it;
- a click on the blank page: below the text it aims at the end of the note (a note
  without blocks too), beside a line at the nearest point inside it, above the title
  into the first line, and the point stays inside even a box narrower than its insets;
- recent notes (D30): a visit goes to the top and keeps the title it had, at most 20 notes
  with the oldest dropped, the example's label survives a reopen; titles fall back to
  "Untitled note", collapse whitespace and are clipped on a word; remove (with its
  tombstone) and clear (with `clearedAt`); a title update never re-adds a removed note, and
  a visit stamped before a removal or a Clear is not recorded while a later one is; notes
  not opened for 90 days are pruned at read, with no write; malformed state, bad or repeated
  ids read as nothing; denied or full storage never throws; `<html>` carries the rows the
  landing page reserves, and a stale mark (cleared in another tab while nobody listened) is
  fixed on subscribe; another tab's write arrives through the `storage` event (other keys
  ignored, a cleared storage counted); the list is the same object until storage changes.
  With fake Web Locks: two tabs' visits at once both stay, every write happens inside the
  lock, a title write racing another tab's Clear can't bring the note back, changes still
  apply without locks or when a lock request throws or rejects, and a sync (`pagehide`)
  write doesn't wait for a held lock. A title write queued behind the lock reads the note
  when it runs, so after the same tab's newer `pagehide` write, and after another tab wrote
  in between, the newer title stays; with the recorder a write still waiting for the lock
  leaves `pagehide` something to write (all three fail if the note is read when the write is
  queued); across tabs the last title write wins, with a clock a minute behind and in the
  same millisecond; a write that finds the note unlisted reads nothing, stays pending and
  lands once it is listed; a note left while its write waits for the lock writes its last
  title at once, and the queued write then writes nothing, so another tab's newer title
  stays (it fails without the dispose); a lock-free write that read before another tab's
  Clear or removal doesn't undo it. At most the newest 100 tombstones are kept. A subscriber
  that throws stops neither the others nor the change, which runs once. The title recorder
  reads the note only when it writes: at once, then at most every 2 s with the latest text,
  and on a flush; a flush with nothing pending reads nothing. The relative times;
- the landing page's keys: ⌘↵ and Ctrl+Enter, which keys count as printable, fields, and
  space always left to scrolling, and the shortcut label per platform;
- the landing page's destinations (`/new` and the example's route), the two-windows
  phases and steps, and the feature tabs (four, advancing every 3 s);
- the docs: routes, the groups (Start, Concepts, Features, Server) and the page order with
  Previous and Next, and that every landing page link names a docs page; the highlighter
  keeps every character; excerpts cut whole declarations and fail on a missing one; jot's
  own code is shown linked to its exact lines, and the install snippet names the packages
  jot pins; the inspector's rows for headings, lists, bold, links, line breaks and tables,
  paired with Lexical's line elements; the binding's links name the pinned Lexical commit;
  and the chunk boundaries, from the source's static imports: the landing page reaches no
  docs or editor code, and the docs reach no Lexical or Yjs outside the lazy inspector;
- the docs' snippets do what the pages say: the merge converges, the headless seed is
  deterministic and reads back as Markdown, the registry maps clients to people whose runs
  jot's content map attributes, the in-tab peer writes as its own client and follows the
  note without echoes, the suggesting editor switches modes, reads the accepted view and
  accepts or rejects a replacement, the comments snippet attaches overlapping `markIds` without
  reparenting, hides resolved threads with `isMarkIDShown` and flags orphaned anchors, Work
  offline counts only local edits, and the network
  snippet closes the socket on `offline` and reconnects on `online` unless working offline
  (the quick start runs end to end, below);
- the link-preview cards (D31, `scripts/og.test.ts`): every public page has its own
  1200×630 PNG under `public/og/`, carrying the hash of the card drawn from its head as it
  is now (a stale or missing card fails; `pnpm og-images` redraws them);
- the discovery files (D32): the converter behind `/docs/<slug>.md`
  (`scripts/markdown.test.ts`) writes headings, paragraphs, bold, italic and inline code,
  absolute links, a code block whole with its language and without its Copy button, lists
  (nested blocks too, and numbered ones), a table with its header row, a callout as a quote;
  leaves out what is hidden from assistive technology, an animation's moving frame and SVG;
  escapes formatting characters, link syntax and raw HTML in text, and a line that would
  start a heading, a quote, a bullet or a numbered item (but not the same characters
  mid-line, or `#hashtag`, `-1`, `2.5`); fences inline code and code blocks longer than any
  run of backticks in them, padding code that starts or ends with one; reads character
  references, and fails without the part to convert. `scripts/discovery.test.ts`: every docs
  page's Markdown address sits next to its own; `robots.txt` keeps `/n/`, `/api/` and `/new`
  out and names the sitemap at its production address; the sitemap lists every public page
  by its canonical URL, escaped; `llms.txt` opens with jot's name and summary, names the
  site, and lists every docs page under its group in reading order with its Markdown link
  and its line, then a link to the full text; and `llms-full.txt` holds every page in order
  under its address;
- code blocks (D35, `editor/code/*.test.ts`): the highlighter is fetched only once a code
  block appears (typed, in the note as it opens, beside other blocks, or in a whole new
  state), once, and fetched and registered only while the editor is editable (a read-only
  note with code fetches nothing until it turns editable); an editor disposed while
  it loads gets nothing, disposing unregisters it, and a failed fetch is tried again with
  the next change to a code block; every token type Prism makes for a sample of each listed
  language has a colour (or is meant to keep the text's); the picker's list is
  `@lexical/code-prism`'s, each with a grammar, aliases (`ts`, `python`) read as their
  language, and a block with no language read as JavaScript; and, from the source,
  only the lazy `editor/code/highlight.ts` imports `@lexical/code-prism`, which no page,
  note or inspector reaches statically;
- suggestions (D39, `editor/suggestions/suggestions.test.ts`, `place.test.ts`,
  `shared/decisions.test.ts`), with pages joined through a relay whose room commits
  decisions as the Durable Object does (a page's incoming updates and decision numbers can
  be held, in order): the decide and decided messages round-trip and refuse empty,
  oversized and malformed requests, reading a truncated one as malformed; minted ids are
  what the room takes; records parse defensively, a time from the future reads as unknown,
  and each carries its writer's client id; the controller records the ids it mints and
  names authors from the people registry, and a stranger's record claiming this person's id
  is "Someone" and not theirs; a decision applies only once the room commits it, on every
  page, without its record; a committed decision's update and the history reset happen in
  one callback (the page never holds the accepted text with undo left); a decision that
  lands clears every page's undo and redo (an
  unrelated earlier step can't be undone, a later one can), and the author's undo after an
  accepted replacement, one inside a table she made, and one with another suggestion nested
  in it all keep the accepted text; deleting her own suggestion and undoing that keeps its
  record; an insertion and a deletion over one word, decided by two pages while one doesn't
  see the other's decision, commit in room order (the stale one computed again on top) and
  end as one after the other does, both orders checked; a denial names who won and the rest
  of the batch commits; nothing is decided offline (with the notice); Accept all decides
  every suggestion jot minted and skips others; the review card's place: beside the text
  where the margin holds it (narrowed to it), under the last line, above a line text follows
  or the dock would cover, over the text at the top of a phone's window, always between the
  top bar and the dock and inside the window; the title reads the accepted view and a copy
  the preview, never both texts; jot AI refuses a block that holds a suggestion; pending
  suggestions sort in document order, `focus(id)` moves selection to a suggestion, and local and
  remote `DECIDED_COMMIT` messages record exact room verdicts (`accepted` / `rejected`) with
  real `decision_seq` numbers `#N` including overlapping insert+delete and repeated-substring
  cases (D44); and a release at schema version 1 can't open a note this release wrote as
  editable (D40);
- comments (`editor/comments/comments.test.ts`, D45): `c`-prefixed 22-char base64url ids
  distinct from suggestion `s` ids; defensive parsing skips malformed threads/replies/reactions,
  clamps future timestamps to unknown (`0`), and enforces quote (200 chars) and body (2000
  chars) caps; reserving `"You"` (a peer named `"You"` reads as `"Someone"`) and checking locally
  recorded `(clientID, maxClock)` bounds on thread authors, replies, resolvers and `+1` reactions
  (rejecting both forged `personId` under another client id and higher-clock items appended under
  a retired client id); `+1` reactions in `{ [personId]: 1 }` are strictly idempotent on retries
  and removed on toggle; overlapping `markIds` merge on the same `TextNode` without reparenting
  and sync across peers; `Resolve` / `Reopen` toggles `MarkStateExtension.isMarkIDShown` while
  keeping anchors intact; comment anchor + thread writes use `COMMENTS_ORIGIN` and stay isolated
  from text `UndoManager`; quoting across a pending Suggesting replacement omits pending
  deletions instead of concatenating both texts; deleting commented text orphans the thread with
  its saved quote while keeping it visible, replyable and resolvable, and undoing restores the
  anchor; D34 recovery replays offline new comments and reply-only edits across a generation
  change and retains unresolved exportable captures when read-only or at cap, and leaves every
  format item of 120 random two-writer notes in place (`recovery.test.ts`); `readYState`,
  accepted view, copyable text, Ask AI Markdown export/rewrite (coalescing split inline-code
  runs and preserving `markIds` by character offset), and schema-2 editors without
  `MarkStateExtension` read and preserve `markIds` cleanly with zero warnings; cap/read-only
  bounds refuse writes cleanly; and `placeSelectionChip` places below the selection and flips
  above near the dock;
- portable `.jot` snapshots and import (`editor/snapshot.test.ts`, D46): `JOT1` encode/decode
  round-trip across rich text, Blame (`jot-people`), pending Suggestions (`jot-suggestions` +
  marks) and Comment threads (`jot-comments` + `markIds`), both directly and through
  `/s#<base64url-deflated>`; rejection of empty, wrong-magic, truncated, corrupt,
  missing-dependency (`pendingStructs`), uninitialized and oversized (`> 2 MB`) inputs;
  rejection of future `schemaVersion` and pre-freeze/older or future layouts per D43; streaming
  `DecompressionStream('deflate-raw')` zip-bomb abort on a deflated 100 MB payload exceeding
  `NOTE_MAX_BYTES + 4`; 16,000-character URL length cap and missing-`CompressionStream`
  fallback; attribution non-laundering on import (original client IDs and clocks stay untouched
  via `Y.applyUpdate`, so strangers claiming the browser's `personId` or `"You"` never read as
  `"You"`); durable IndexedDB `stageImport`/`loadPendingImport`/`clearPendingImport`/`sweepStaleImports`
  handoff surviving reloads, sweeping records older than 7 days, flagging `durable: false` when
  IndexedDB throws, and never touching `sessionStorage`; and `.jot` filename slugification;
- the build's `_headers` rules (D33, `scripts/headers.test.ts`): a content-hashed name is
  told from any other; each text file gets its type and each hashed asset a year's
  `immutable` caching, file by file, with no pattern, nothing for HTML and nothing for a
  name without a hash; rules are counted one per path, against Cloudflare's 100;
- the merge gate (`scripts/ci-workflow.test.ts`, read from `ci.yml`): the `e2e` job needs
  the shards and runs whatever happened to them (`always()`), and its step passes for a
  shard result of `success` only, never for `failure`, `cancelled`, `skipped` or none.

## Durable Object (`pnpm test`, project `workers`)

`@cloudflare/vitest-plugin` (the successor of `@cloudflare/vitest-pool-workers`) runs the
real Worker and `NoteRoom` inside workerd with SQLite storage (D11). A small Yjs 14 client
(`src/worker/test-client.ts`) speaks the same protocol as `@y/websocket`.

- two WebSocket clients converge, and a late joiner gets the merged document;
- awareness is relayed and a departure is announced; the relay's encoding round-trips and
  refuses malformed updates, keeps each client's newest state, forgets a client that
  removes itself and announces a departure with a newer clock (`awareness.test.ts`);
- an update that would pass 2 MB is rejected, its sender told, and others never see it;
- state survives eviction with hibernated sockets, and a reload from storage;
- stored bytes load whole: text a client integrated past an update it never received stays
  in the note the room loads, where a plain apply would hold it back;
- the last client leaving saves at once;
- the expiry alarm is 90 days out and deletes storage when it fires;
- malformed frames close only their socket;
- an abnormal close (1006) or a socket error saves and closes without throwing, a dead
  peer during a departure's awareness removal throws nothing, and a failed save is
  logged with its handler and close code, still closes the socket and is retried;
- deleted content is compacted out of the stored row;
- format items the clients keep (a bold around text another client deleted) are stored
  and relayed as they are: the room's document has Yjs's format cleanup off and sends no
  deletions of its own;
- suggestion decisions (D39, `decisions.test.ts`): a committed decision's update reaches
  every client with the new number after it, and the verdict is recorded; the other verdict
  is denied with the verdict held and nothing applied; a decision computed on a stale base
  gets the number to catch up to and commits once based on it; two sent at once commit one
  (the other denied for one id, stale for two); the same verdict again commits, keeping the
  first record; the effect, the verdict and the number are stored together and a page that
  connects after an eviction is told the number; a transaction forced to fail leaves the
  live note and the other page untouched; an update built on edits the room doesn't hold is
  stale, recording nothing; ids the note doesn't carry are not recorded, and an update that
  changes nothing is refused; a committed decision reaches a page as one message
  (`DECIDED_COMMIT`) with its number and committed ids + verdict in `held`, and an older tab
  (no `jd`) gets a plain update and no decision message; a
  hibernated socket decides after eviction,
  and decisions go at expiry; a socket the fence keeps out commits nothing; stale requests
  cost nothing, commits past 60 a minute are refused, and new ids past the per-note limit
  are refused; a malformed decide (or update) closes only its socket;
- malformed ids, `public` included, get 400 on both routes;
- note and API responses (400, 404, 426 and the 101 upgrade) carry
  `X-Robots-Tag: noindex, nofollow`.

Migration (D34, D36, `src/worker/migration.test.ts`, with the 1to2, 2to3 and 3to4 steps and
the floor of 4): a layout 1 note migrates in place on its first open (layout 4 and an epoch
recorded, its generation naming that migration, its text unchanged, its base kept, one
in-place transition) and a second open writes nothing; an update applied just before is in
the migrated state (the seal) and its socket closes with 4000; a replica at the old
generation is stale and gets nothing; a note with an unreadable root is stuck and admits
nobody; a layout 1 record's view is migrated for rendering and nothing is stored; the fresh
copy of a note migrated to layout 2, 3 or 4 has the same live items in order, unit for unit
(formats, a deleted word's history gone, `jot-people` kept), no id of the original, and
reads the same; the fresh copy keeps every format and suggestion mark (`copy.test.ts`, D42):
a replacement, a deletion over someone's insertion, overlapping deletions, and 120 random
sequences of suggestion marks, edits and formats read the same through jot's editor (two of
them lost a mark under a mask before ends were rewritten), a hand-built masked run's ends
name their own starts, ends in both forms (`[d]`, and `[client, clock]` naming another
client's opener, at clock 0 too) in a note without suggestions are rewritten to `[d]`, a
name the binding doesn't pair is copied as it is, an end whose opener was deleted names
nothing, and an end naming an id the note lacks refuses the copy; a note whose migrated
state passes a lowered cap becomes a fresh document under a new incarnation. Shadow receipts
(`shadow.test.ts`): a copy of a layout 1 note migrates to the last bundled layout (4) and
the receipt reports it, and a note over the size cap is skipped.

Layout 3 notes, as every live note is before layout 4 (`src/shared/testing/layout3.ts`:
states the layout 3 release seeded and edited with jot's node set, every node type and
format jot stores, edits by three writers, and what that release's editor read from each):
served at the layout 3 floor, a page of that release bootstraps; after the deploy the
first open migrates the note to layout 4 in place, and it reads exactly as the layout 3
release read it (editor state JSON, the client's copy too), with every character, marker
and node keeping its Yjs id and none added, `jot-people` untouched, one transition, the
same bytes on the next open, and this release can edit it (unmigrated, its editor refuses
it). A layout 3 page open across the deploy is closed with 4000 at the migration (its last
edit in the migrated note); reloaded as the same release it is refused the layout, and one
holding edits against the old generation is stale; neither receives anything of the note,
and its handoff is a record whose view renders at layout 4 while the note stays byte for
byte. A page from before the fence receives only the read-only signal.

The generation fence (D34, `src/worker/fence.test.ts`):

- the incarnation is made at the first visit, kept across eviction, inherited by a note
  that had a stored row, and new after the expiry alarm (a copy of the earlier note is then
  stale);
- every verdict: admit, bootstrap, stale (another, unknown or no generation with edits; an
  unreadable layout with edits; another seed layout with edits), refuse-layout, and a
  malformed handshake (400); a fenced socket receives no sync payload at all;
- a client from before the fence is admitted as before on an inherited note, and captured
  on a new one, gc on and off: its whole document kept, the signal built on it (its own
  text survives, nested content and its deletions included), nothing of the note sent, the
  note untouched, the record listed as holding new edits, the raw export served;
- an admitted socket whose generation is no longer the note's has its updates kept, not
  applied;
- uploads: the hash checked, the acknowledgement after the write, the same upload once,
  records surviving eviction, their source view served whole, 2.6 MB stored in two parts
  and given back whole, a copy behind the note taken and judged as holding nothing new
  (one with a deletion the note lacks as holding something), malformed (400) and
  oversized (413) uploads refused.

## End to end (`pnpm e2e`)

Playwright (project `chromium`) against its own dev server on port 5174: the real client,
Worker and Durable Objects, over real WebSockets.

- the landing page: its title, headline, buttons, links and sections, with no em dashes;
  "Start a new note" (with its `aria-keyshortcuts`), ⌘↵ (Ctrl+Enter) and a printable key
  outside the paste field each open a note, while space only scrolls; hovering the New note
  card and the example card lifts them and shows Open, and clicking each opens a fresh
  `/n/<id>`, synced, or `/new?example` (which lands on `/n/<id>` with the example banner),
  as do "See the example" and the footer links; the feature tabs advance every 3 s, stop
  when one is chosen, and follow the arrow keys; the Blame tab's stage lays out as a narrow
  name column, a bar of at most 4px as tall as its row and flowing text (a paragraph on one
  or two lines, names never on the state pill or on each other) at 1440 and 390px; opening
  from the New note card, the example card and "Start a new note" runs a 450ms view
  transition (held paused to read it) whose group starts at the card's width and ends at the
  page's, with both pictures filling it (cover, never pinned top-left) and the cross-fade
  over by a quarter (card picture at 0, page at 1), and under reduced motion only a 150ms
  cross-fade with no card named; and the switch to the note page, inside the transition,
  takes under 750 ms (it waits for the note page's root, marked from its first render, with
  a 1.5 s limit); under reduced motion nothing animates and the final states show; it loads
  without the editor chunk, or the note page's and the docs' styles; and the quick start's
  code is in Geist Mono and binds with jot's own `SCHEMA_VERSION`;
- recent notes (D30): with none the section takes no space and `<html>` has no mark; a note
  opened from "Start a new note" is listed as "Untitled note" at once, and back on the
  landing page it shows its first line, the start of its text and "Just now", linking to its
  page; a reload keeps the title typed last; the example says "Example · Just now"; clicking
  a row opens the note; removing one (its button hidden until hover) moves the focus to the
  next note, and removing the last hides the section and focuses the hero's "Start a new
  note"; Clear all asks with the focus on Clear, Cancel and Escape keep the list and focus
  Clear all, Clear empties it and focuses the hero's action; six show, then Show all shows
  eight inside the section and focuses the seventh; a note opened 91 days ago is gone; the
  times move from "Just now" to "2 min ago" and a note 91 days old drops off with the page
  left open (Playwright's clock); from the keyboard, focus in a row shows its remove button,
  Enter on it removes the note and the focus moves to the next one, or the previous one
  after the last; on a touch screen the button is always shown, answers taps 3px outside its
  26px circle on every side, and a tap removes; the notes are a list (`role="list"`) of list
  items; a second tab follows a note opened, retitled and the list cleared without a reload;
  a Clear in another tab sticks while a note stays open and is edited, and going back leaves
  no empty slot and no mark on `<html>`; with the app's script held, `<html>` already
  carries the rows, and the empty slot has the filled one's height; `index.html`'s count
  skips a removed entry, one from before the last Clear, an expired one, a duplicate and a
  bad id, as the app does (both reserve the same rows); and with localStorage throwing, the
  landing page and a new note still work;
- the paste field validates in place and opens links and bare codes;
- a malformed note link is a 400, `/n/public` included, and the landing page links no
  fixed note;
- a note page carries `X-Robots-Tag: noindex, nofollow`, and the landing page does not
  (`robots.txt` is built with the pages, so the production project checks it);
- the status pill shows the concise state alone (with the formatted Yjs size in its tooltip,
  the People & Share popover footer, and Note info), and the bare facepile top right shows
  collaborator faces at both 1440 and 390px with no Share box or Copy link button at rest (1,
  3 and 6+ people with `+N` overflow, and no Suggesting label in the top bar); `e2e/facepile.spec.ts`
  (with `dock-panel.spec.ts`, `editor.spec.ts`, and `interactions.spec.ts`, D47) covers opening
  the People & Share popover by click and keyboard, Esc and click-outside dismissal with focus
  restoration, automatic dismissal when focus moves to another control (such as `⋯`) or when the
  390px modal sheet makes the top bar inert so Escape never leaks, Copy live link (`"Link
copied"`), Copy snapshot link (including real > 16 KB fallback, `CompressionStream`
  unsupported, and `CompressionStream` throwing), Export `.jot`, accessible clipboard-failure
  errors preserving focus, `⌘⇧C` showing the transient `"Link copied"` chip beside the facepile,
  live `"jot AI · writing"` while Ask AI runs, and activating a remote collaborator row by click
  or Enter scrolling to their live caret (smoothly and under reduced motion) while restoring
  focus to the facepile without scrolling back (peers without a caret stay non-interactive);
- two pages on one note type and converge, the title follows the first line, and the
  other page shows a remote caret;
- a reload keeps the note;
- People & Share popover Copy live link copies the link, and so does ⌘⇧C;
- replacing a 450 KB passage five times leaves the note "Saved" at about one passage's
  size (under 700 KB), still editable, not "Full";
- the page's height: an empty note doesn't scroll at 1440 and 390px, in light and dark,
  nor does an emptied example note with its banner; a note taller than the window does,
  and scrolled to the bottom its last line clears the dock; typing forty lines keeps the
  caret line above the dock after every line;
- a click on the blank page writes, at 1440 and 390px: below an empty note it focuses the
  editor without scrolling; below the text the typing lands at the end of the last line; in
  the margin beside a line, in that line, also with only `caretRangeFromPoint` (older
  Safari); below a note ending in a code block or a quote, on a new line after it; a tap
  below the text on a touch screen writes at the end; a press outside an open menu only
  closes it (the caret stays put), a click beside the dock writes, and a drag from the text
  onto the blank page keeps its selection;
- markdown shortcuts, and Aa's Bold and Link (no toolbar appears over a selection);
- the quote shortcut: `> ` starts a quote, Enter after it starts a paragraph, and a lone
  `>`, or one just before bold text, stays text through Enter, with nothing added;
- the dock (`dock.spec.ts`, `dock-panel.spec.ts`, D44): Aa, the icon-only Suggesting pen
  (with pending count badge and shortcut tooltip), the speech-bubble side panel toggle
  (`aria-expanded` and indicator badge/dot), the icon-only neutral-ink sparkle (no "AI" text
  label; inline morph on click or ⌘J/Ctrl+J, Esc and click-outside collapse, consent card
  rising only when needed, instant under reduced motion), and ⋯; Aa's block types (Heading 2,
  Todo list, Code), the ⋯ items (Show blame first), Escape, the Dark theme switch, and arrow
  keys in ⋯;
- the right side panel on desktop and modal bottom sheet on 390px (`dock-panel.spec.ts`, D44,
  D45): open and close, keyboard tab navigation across `Comments · Suggestions · AI`, focus
  trap, inert background, shortcut suppression (`⌘J`, `⌘⌥S`, `⌘⌥M`), and focus restoration;
  non-overlapping layout beside editor text and blame margin; Suggestions in true document order
  with click-to-jump and real Accept/Reject/Accept all/Reject all through the room, Decided
  section updating after real local and remote commits with real room `#N` sequence numbers,
  empty state switching to Suggesting; AI tab showing the real model, inline Change picker,
  Download consent working on pointer click with unique DOM ids and a single assertive live
  region, `⌘J` leaving default untouched when Ask AI cannot open in Suggesting mode, and live
  progress with Stop;
- comments (`comments.spec.ts`, D45): selecting text shows the floating Comment chip below the
  selection and hides on collapse, blur (including moving focus to the dock), menus, dialogs,
  Ask AI, Suggesting's review card and Suggesting refusal; dismissing the side panel or 390px
  sheet clears an unfinished new-thread draft so the Comment chip reappears; IME composing Enter
  does not submit new comments or replies; creating a thread via chip, `⌘⌥M` / `Ctrl+Alt+M`
  (AltGr ignored, blocked when modal sheet open) and `⌘K` → Add comment (returning editor focus
  when the caret is collapsed); two-window live sync of anchor highlight, thread, inline reply
  (preserving unfinished reply text across concurrent resolution), idempotent `+1` toggle, and
  `Resolve` / `Reopen` (hiding and restoring the document highlight, updating `Open` / `Resolved`
  filter and dock panel toggle badge counting open comments + pending suggestions); two-way
  navigation (clicking highlighted text opens that thread and switches filters back to `Open`
  even when the same thread was already focused; clicking a thread jumps to its anchor);
  deleting commented text orphans the thread with "Original text removed" while keeping it
  replyable and resolvable; offline comment creation merges cleanly on reconnect; Ask AI on
  partially commented inline code keeps valid Markdown and preserves the anchor on the commented
  word; and read-only and full notes disable comment writes cleanly (`/docs/comments` rendering
  is covered in `docs.spec.ts`, and its prerendered HTML, `.md`, `sitemap.xml`, `llms.txt` and
  OG card are checked in `production/discovery.spec.ts`, `production/prerender.spec.ts` and
  `scripts/og.test.ts`);
- Note info shows a size matching the pill, the 2 MB meter, both people (the first with
  "(you)" and "editing"), and the 90-day line;
- Work offline in two windows (from ⋯ and from the pill): each side's edits stay on that
  side, "Offline" (tooltip "Offline · saved on this device"), both stay editable, Reconnect
  merges both and shows "Back online · merged", then "Saved"; the browser's `online` event
  doesn't end Work offline;
- a dropped socket shows "Offline" and syncs on reconnect;
- edits typed into a link that died silently (the page still connected, its content
  swallowed) keep the pill on "Saving…", read "Offline" once the drop is noticed, and merge
  when the link is back;
- with the page's content held back (`page.routeWebSocket`), reconnecting stays "Saving N
  edits…" until the server has the edits, then shows "Back online · merged";
- the save state (`save-state.spec.ts`, D37, D38, D44): typing goes "Synced" → "Saving…" →
  "Saved" (recorded from the pill, with the size in its tooltip), and a reload then asks
  nothing; a collaborator's edits leave the pill on "Synced" with no leave prompt; with the
  page's content held back while connected, the pill stays "Saving…" and nothing asks (the
  edit is on this device), then "Saved" once it is released; with IndexedDB refusing to open,
  the same held edit says why above the note and a reload asks first; an edit whose echo is
  lost is acknowledged by the next connection's sync step 1 alone, with its step 2 held back:
  the pill says "Connecting…" within 500 ms of step 1 (not at the provider's own 4 s status
  check); cutting the network (`context.setOffline`, the jot explorer's J-001 repro) shows
  "Offline" within 2 s, closing the tab five seconds later asks nothing, and the note opens
  online with the edit, which another browser then has; with Work offline edits waiting
  (J-003), a reload asks nothing and the note opens with them;
- local edits (`local-edits.spec.ts`, D38): with the note's sockets refused, an edit typed,
  a reload, then the server back: the edit merges, and another browser has it; offline,
  typed, the tab closed, reopened online: the edit is replayed, the copy goes once the
  server holds it, and after two more reloads the note holds the line once (on the page,
  on the server, in another browser); a copy reopened twice before it syncs still applies
  once; ⋯ → New note then Back, offline, and again online the moment after typing, loses
  nothing; two clients, one offline with its tab closed, merge on reopen; with IndexedDB
  refusing to open, the pill counts the edits, the page says why, ⋯ has no Local copies,
  and closing asks; an edit the relay refuses at the 2 MB cap keeps the note full, says the
  edits are kept on this device with Copy your version, stays stored, and is refused again
  after a reload; a copy older than 90 days is gone after the landing page loads with the
  clock moved on; ⋯ → Local copies counts two notes, clears them, and the note then opens
  as the server has it; edits restored from the device whose sync step 2 is dropped keep the
  pill off Saved and the copy stored, and a new connection gets them through, echoed, before
  the copy goes; after Clear local copies, the open note's unsynced edit is counted, said to
  be only in this tab, and closing asks, until the next edit stores both lines again, and the
  same when another tab clears; a copy with a row that doesn't read says so above the note
  and writes what reads into it once;
- new notes (D23): "Start a new note" opens a synced `/n/<id>` that a second browser joins
  and that survives a reload; `/new` replaces itself with a fresh note each time; ⋯ → New
  note and ⌘K → New note open another empty one; a `jot:draft` left by the earlier version
  goes into the next new note once, as labelled leftovers (D38): its two lines and nothing
  else, under the label, reach a second browser, and the draft is cleared; with the editor
  chunk held back, a start claims nothing and the draft survives the page closing; with
  `localStorage` throwing, `/new` and "Start a new note" still open fresh notes; a
  `jot:pending:<id>` copy goes into its own note (not the new one) as leftovers when a page
  opens it, another browser has them, and it is cleared; a copy the server already holds,
  with a deletion, is cleared and asks nobody to look at it; a copy is taken onto this
  device once and never uploaded;
- Aa is disabled on a read-only note, and an open Aa menu closes when the note turns read
  only;
- blame, with two people in separate browser contexts: off, nothing is painted; on,
  `CSS.highlights` holds one highlight of `StaticRange`s per person over exactly the text
  each typed, the margin names both ("You" for oneself), the legend shows character shares,
  a name focuses that person, Hide blame clears it all; hovering text shows who wrote it;
  the registry on the server holds the writer's entry and none for a reader; reconnecting
  from Work offline shows blame for a few seconds; a table row written by Gerard, Ana and
  Gerard gets three margin bars, with no duplicate React keys;
- the example (D20): `/new?example` lands on `/n/<id>` with the offsite plan and its
  banner; both demo carets show in that tab and, through the relay, in a second browser
  where the banner does not show; the script plays to the same content in both; blame is
  on with three people (You, Ana (demo), jot AI (demo)), and the other window's blame
  shows three too; under reduced motion it plays at once and Replay demo plays it once
  more, not twice over; a reload brings the collaborators back idle under new client ids,
  without seeding or playing again; Start blank opens a fresh note, the page sends their
  removal itself before its socket closes, and the collaborators leave the note for the
  other window while the content stays; Copy link copies the note's link;
- Ask AI, with a fake `window.LanguageModel` from `addInitScript`: opening the field and
  choosing a suggestion sends nothing; the target is tinted; Ask sends the instruction and
  that block alone; jot AI's list appears with its caret, in a second browser too; blame
  names jot AI and You, its highlight covers the list, and its hover card says "asked by
  You"; without `LanguageModel` or WebGPU (and when the model is unavailable) the panel
  only explains why and nothing is created; Esc cancels a running request and nothing is written;
  Stop (pointer, Enter, Space and held auto-repeating Enter) cancels a running request without
  resubmitting or overwriting the note, keeps focus in the field so Esc returns to the note and
  a later Ask still runs, and clicking Ask keeps focus in the panel so Esc or a completed write
  returns focus to the note;
  on a new note, a downloadable model shows its download, then writes; on someone else's
  note, asking before typing shows "asked by You" in the asker's blame and "asked by
  <name>" in the writer's; the target tint goes when a request settles (cancelled or
  failed) after the field closed;
- Ask AI's models, with the device faked from `addInitScript` (Chrome's model or not,
  WebGPU or not, a phone by UA-CH) and a stub for the WebLLM worker
  (`window.__jotWebLLMWorker`) that reports WebLLM's stages and writes its files into the
  page's real Cache Storage: ⋯ → AI model lists the three with their downloads and states,
  the laptop default is Larger, a choice survives a reload, and looking starts no worker;
  on a phone, Ask with Small asks first with the mobile-data note and the focus on
  Download, and Not now and Esc download nothing; Download shows "Downloading", then
  "Loading", then jot AI writes the list, credited in blame and asked by You, and the
  setting shows Ready and its labelled Delete clears it; after a reload a downloaded model
  loads offline as "Loading", without asking; Esc during a download stops the worker and
  leaves no files, Stop during a download does the same without reopening the consent
  question, and double-clicking Stop at the overlapping edge during a cached load does not
  restart Ask; a switch to another model withdraws the question and asks again for
  the new size; a model missing its WebGPU library is Partly downloaded and asks first, a
  partial download can be deleted, and every file makes it Downloaded; Chrome's ready
  model is the default with no download; without WebGPU or built-in AI the panel explains
  why and every model reads Not supported; and the setting says "Downloading", then
  "Loading", then "Ready" while a download runs, as the field does;
- the ⌘K menu toggles the theme;
- scrollbars, in light and dark: the page, the ⋯ menu, the docs nav and its code blocks
  compute a transparent track, a thin width and the theme's thumb; the landing page's dark
  code block has the light thumb;
- a note a newer jot wrote opens read only with its banner (Aa disabled);
- the generation fence (`e2e/fence.spec.ts`): a page offline while its note moved on (a
  development-only route gives the note a new incarnation and closes its sockets) keeps its
  edits on this device and reconnects into the note as it is, with them written in as
  leftovers, which the other page and the server then have, and nothing left under Offline
  edits; with no store in that browser, it hands them off instead: they are under its banner
  and ⋯ → Offline edits (another visitor's in another browser), read only, and never in the
  note; local edits across a moved generation (`e2e/offline-device.spec.ts`): a reload syncs
  what Work offline kept, a tab closed before the note moved on has its edit written in as
  leftovers once, a line both sides changed keeps the note's version with the person's
  beside it under the label, and a store that refuses writes says so and still syncs on
  reconnect; a client from before the fence, on a note it may not join, receives only the
  signal and an empty sync step 2, keeps its own text, and its document shows under Offline
  edits; a note this release cannot read reloads the page once, then says so;
- migration end to end (`e2e/migration.spec.ts`, a development-only test setting holds one
  note's floor at 3 for the Worker until the test raises it to 4; the offline tab must be a
  page of the release before, which edits layout 3, an R build's `dist/client` in
  `JOT_E2E_R_DIST`, else the spec skips, as it does in CI): a layout 3 note, an R tab
  offline with an edit, the floor raised, the next open migrates it (layout 4 and an epoch
  recorded), the offline tab reconnects and hands off, is refused the newer layout and
  loads this build: its edit stays out of the note, under Offline edits (the banner and the
  record's view, the bold kept), and both tabs keep editing the migrated note;
- an older jot against this Worker (`e2e/old-tab.spec.ts`; its pages are a pre-fence build's
  `dist/client` in `JOT_E2E_OLD_DIST`, else the spec skips, as it does in CI): an older tab
  with offline edits on a layout 1 note that migrates meanwhile reconnects to "This note was
  written by a newer version of jot", read only, its own text still on its screen; the edit
  is never in the note and shows under ⋯ → Offline edits in a current tab; an older tab on a
  new note seeds nothing and opens read only;
- suggestions (`suggestions.spec.ts`, D39), two people in separate browsers: a replacement
  typed in Suggesting mode shows as `<del>` and `<ins>` in both windows with "suggested
  deletion by Ana" (and "by You" in her own), `aria-details` naming the card and spellcheck
  off on deletions; the other person's card and live region name Ana and the change, and
  their Reject restores the text on both; Enter in Suggesting mode is refused with its
  notice, and so is Tab, at a line's start (no indent) and inside it (no tab); ⌘⌥N and ⌘⌥A
  accept from the keyboard; Accept all and Reject all ask with the count, then decide two at
  once; two people deciding at once without seeing each other (their incoming updates held):
  the second is told it was already accepted and applies nothing, and two decisions pressed
  in the same moment converge on one outcome, never both texts deleted; after a decision
  neither window's undo changes anything before it, and a later edit undoes as usual; the
  author's undo after her replacement was accepted keeps the accepted text; an insertion and
  a deletion over one word, decided by two people while one doesn't see the other's
  decision, end in room order (the word gone); a to-do's box is refused while suggesting
  while a press on its text places the caret, and Ctrl+Alt with AltGr never switches the
  mode; suggesting inside a code block is refused with its notice;
  the review card never covers the lines after the suggestion (beside the text at 1280,
  letting presses through at the top of a 390 window) and the next line takes a click while
  it shows; after a reload the suggestion, its author and the mode stay, and the author's
  typing still joins their suggestion; Aa and Ask AI are disabled and markdown shortcuts off
  while suggesting, and ⌘⌥S switches modes;
- the keyboard and pointer paths between features: Aa from the keyboard (the first item
  takes the focus, arrows wrap past the last enabled item, Home goes back, Enter applies and
  gives the caret to the note); Aa → Link focuses its field and Esc returns to the note; Esc
  after ⋯ opened from the keyboard gives the focus to the note, while Esc after a
  pointer-opened Aa closes it and leaves the note, as Esc does anywhere in it; a second
  click closes a dock menu and opening one closes the other; Tab runs pill, the facepile button,
  the note (where Tab indents, so Esc leaves it), then Aa, the Suggesting pen, the side panel
  toggle, Ask AI (`✦`), Blame (when on), ⋯, and Shift+Tab back; Note info and the AI model
  setting open from the keyboard, take the focus, and close with Esc (arrow keys move the model
  choice, which holds); Ask AI's morphed field takes the focus, Tab reaches Close, Esc returns
  to the note; ⌘K
  filters, moves with the arrows, closes with Esc, a click on the scrim or ⌘K again (the
  pointer picks the option under it); blame's legend from the keyboard; the status pill and
  its Reconnect from the keyboard; ⋯ → Work offline from the keyboard keeps the menu open;
  the facepile and People & Share popover from the keyboard (Enter opens, arrows move between
  rows, Copy live link copies, Esc restores focus to the facepile); the feature tabs' Home, End
  and wrapping arrows with one tab in
  the tab order; the landing page's tab order; the docs' Pages button on a phone;
- code blocks (D35, `code.spec.ts`): a note without one never asks for the highlighter;
  ` ```ts ` fetches it, and code typed then shows its keywords, numbers and comments in
  their colours; a second page shows the same code with the same tokens, a line it types
  arrives highlighted, and both typing into the block at once converge on one text and one
  set of tokens; the picker shows the language, Plain text takes the colours away on both
  pages and Python brings them back as Python, and the picker goes when the caret leaves the
  block; a note that opens with a code block fetches the highlighter, shows the block as
  stored, and highlights it once it is edited;
- portable `.jot` export/import and `/s#...` read-only snapshots (`snapshots.spec.ts`, D46):
  rich note with Blame, pending Suggestion and Comment copied as `/s#...` snapshot link, opened
  in a fresh browser context with zero `/api/` WebSocket requests, read-only rendering,
  toggleable Blame attributing the original author (never `"You"`), readable Comments (reply
  absent, Resolve and `+1` disabled) and Suggestions (Accept and Reject disabled), and clicking
  **Edit a copy** forking into a fresh live `/n/<id>` note synced to a second browser with all
  content, comments and suggestions intact and editable; exporting `.jot` (`JOT1` magic) and
  importing via the landing page's left fan card (click-picker and drag-and-drop with accent
  drop highlight) and via `⋯ → Import .jot` (opening a fresh note without overwriting the open
  one), with accessible inline error on invalid `.jot`; empty, corrupt and 100 MB zip-bomb
  `/s#...` fragments rejecting quickly with the calm error state and zero `/api/` WebSockets;
  pre-sync `.jot` import and **Edit a copy** surviving a page reload while WebSockets are
  blocked and syncing cleanly once reconnected, plus a tab-only warning and active
  `beforeunload` leave guard (cleared on sync) when `indexedDB.open` throws; and the one-click
  **Download `.jot` file instead** fallback when snapshot compression is unavailable;
- the docs: every page renders with no em dashes; code blocks have their file name, a GitHub
  link and a working Copy; the quick start's `openNote`, loaded from the dev server into a
  page of its own, is admitted by the fence, shows what jot's own page wrote, and what is
  typed in it reaches jot's page; a copy it opened and only read, offline while the note
  expires (`POST /api/test/n/<id>/alarm`, a development-only route, fires the alarm), is
  refused as stale when it reconnects and freezes, and the note created again holds none of
  its text; the nav, Previous and Next and in-page links move without a reload; an unknown
  docs page is the 404 page, whose link goes home; the landing page links open them; on a
  phone, Pages opens the nav; the inspector shows the tree, follows typing and markdown
  shortcuts, pairs lines and rows on hover and with the caret (whichever moved last, so a
  pointer move after typing takes the lead back), and Tab leaves it; code in the docs is in
  Geist Mono.

## Production build (`pnpm e2e`, project `production`)

Playwright's second server runs `pnpm build`, then `wrangler dev` on the built Worker, its
static assets and the prerendered pages, on the port after the dev server's
(`e2e/production/serve.ts`); a test can slow or hold some of its files on the way, and a
note's socket never connects there. Their contexts come from the `newContext` fixture
(`e2e/helpers.ts`), a browser of its own each under `JOT_E2E_SINGLE_PROCESS`.

Caching and load order (D33, `caching.spec.ts`): the files in `assets/` are exactly the
ones Vite's manifest names (`dist/client.manifest.json`), and each is served
`public, max-age=31536000, immutable`; a missing asset is the 404 page
with the default `public, max-age=0, must-revalidate`, and so is everything else (the
pages, a note's shell and `/new`, `robots.txt`, the sitemap, the `llms` files, the Markdown
copies, a preview image, the favicon); every page, the 404 page and the shell load
the app's one module script with `fetchpriority="low"`, and every docs page's
`modulepreload` links carry it too.

The code highlighter (D35, `code.spec.ts`): Prism and its grammars are one chunk of their
own, and no other chunk carries Prism; a note page loads its own chunk but not that one.

What crawlers and assistants read (D32, `discovery.spec.ts`), the guard. They are static
files, the same on every host, a Preview included (where Cloudflare's `noindex` makes
production's sitemap harmless), so the guard checks that what is served is the built file:

- `robots.txt` (`text/plain`, UTF-8) is the built file, disallows `/n/`, `/api/`, `/new`, `/s$`
  and `/s/` (keeping `/sitemap.xml` allowed) and names the sitemap;
- `sitemap.xml` (`application/xml`, UTF-8) is the built file, parses as XML in the sitemaps
  namespace, its `<loc>`s are every public page's canonical URL in order (excluding `/s`), and
  each is that page's own canonical;
- `llms.txt` (`text/plain`, UTF-8) names the site and has a line for every docs page with
  its Markdown link and its line, and every link in it is served;
- every docs page's Markdown (`text/markdown`, UTF-8) has the page's heading, no markup
  and its text, and is in `llms-full.txt` under its address; no bold label runs into the
  word after it (`**Worker**routes`) in any page or in the full text, code left out; code
  keeps its language (`ts`, `sh`); an unknown `.md` path is the 404 page, as HTML.

The prerendered pages and the Worker's answers (D31, `prerender.spec.ts`):

- `/` and every docs page are HTML with their real text, title, description, canonical URL,
  Open Graph and Twitter tags, JSON-LD and the Geist preload, and their preview image is
  served; the landing page's start actions are links to `/new` and `/new?example`, every
  one `rel="nofollow"`;
- they hydrate without a single console warning or error, in light with motion and in
  dark with reduced motion, and so does the 404 page, for any path and for an unknown docs
  page; with the docs' chunk held back 1.5 s, the wait for `data-hydrated` still covers the
  docs' own hydration, and a mismatch injected into their HTML is caught; on a CPU slowed
  eight times, a mismatch injected into `/`, a docs page, the 404 page or an unknown docs
  page is reported before `data-hydrated` appears;
- the landing footer's year is the build's: with the browser's clock in 2040 it stays, and
  nothing is reported;
- moving from `/docs/blame` to `/docs/ai` in the app brings the head `/docs/ai` has when
  loaded (title, description, canonical, Open Graph, Twitter, JSON-LD); an unknown docs
  page reached in the app has the 404 page's (`noindex`, no canonical), and back restores
  it; a note opened from the landing page has none of the public tags, and back on the
  landing page its head is the one it loads with; with the head module held back, going
  home and on to the note again leaves the note's head when the module arrives, and home
  again brings the whole landing head; offline, a note (from a prefetched editor) gets its
  head without the module, home keeps the right title with nothing uncaught, and back online
  the next move home brings the whole head;
- with scripts off, `/new`, `/new?example`, `/s` and a note show that jot needs JavaScript to
  edit notes, and the link home opens the landing page; with scripts on, a note shows no
  notice;
- every path gets its real status: 200 for the pages, 404 for an unknown path or docs page
  and for `/404` and `/404.html` themselves (the 404 page, `noindex`), 307 from a trailing
  slash to the page, 400 for a malformed note link (`/n/public` and the shell's own path
  included), 200 and the empty shell for a note, `/new`, `/new?example`, `/s` and `/s/`, and
  `noindex, nofollow` on `/n/*`, `/s`, `/s/` and `/api/*`;
- recent notes on the prerendered landing page (`recent.spec.ts`, D30): with a stored list
  of 3 or 8 notes and the app's script held back, the HTML has the section's slot and no
  rows, and the head script has reserved its height; once the page hydrates the rows fill
  that slot with the same box, nothing below it moves, and no warning is logged, at 1440
  and 390 px; with no list the slot takes no space;
- no jump on load (`nojump.spec.ts`): every prerendered page, captured whole, is the same
  picture with scripts off and right after it hydrates, in light and dark at 1440 and 390
  px, and the landing page under reduced motion too (its illustrations rest on their end
  from the first paint). Left out on purpose, and listed in the spec: time (the hydrated
  page's clock is held and CSS motion is off in both, so the landing page's animations stay
  on their opening frame), the live inspector (its chunk is held, so its loading frame
  stays) and the shortcut's ⌘ label on Apple platforms.

And the StyleX output (D28):

- every StyleX rule ships in exactly one stylesheet, the one the build chose for it, with no
  marker left; the note page's and the docs' own rules are in their chunks, and few rules
  are moved to the entry;
- only the listed global rules (color-scheme, the dark tokens and the landing page's and
  the docs' dark sets, the shortcut's label, `<body>`, reduced motion, `::highlight()`, a
  table selection's `::selection`, the inspector's code, the recent notes' slot) sit
  outside a layer, since unlayered CSS beats every component style;
- the entry stylesheet puts `reset` and every `stylex.p<priority>` layer in priority order
  before its first rule, and every layer any stylesheet uses is in that order;
- in dark and in light, the theme's background is on the page before the app's script runs
  (the script is held back), and the prerendered landing page in its own colours;
- a lazy page's stylesheet that arrives 1.5 s late, the docs' reached from the landing
  page, is in before the page's heading is;
- the docs page and a note page compute the same styles for every element whether opened
  directly or reached from the landing page or each other (their stylesheets load in a
  different order).

Unit tests run the prerender itself on a stand-in for the client build
(`scripts/prerender.test.ts`): it writes every page with its content and the shell's notice,
`robots.txt`, the sitemap, `llms.txt`, each docs page's Markdown, `llms-full.txt` and their
types, the entry script and a docs page's `modulepreload` at low priority and a year's
caching for the hashed font; it writes exactly 100 `_headers` rules (Cloudflare's limit)
when the assets call for them and fails the build at 101,
and it fails the build (a non-zero exit, nothing written) when a page throws inside a
Suspense boundary or renders without its heading (`scripts/fixtures/prerender-broken.tsx`).

Plain unit tests (`scripts/vite-stylex.test.ts`) cover the plugin: a module imports its own
rules, layered by priority; the order declaration; a priority it can't order fails loudly;
where the build places rules (once, shared ones in the entry, a property's conditions kept
in one order); and `src/client/theme/tokens.test.ts` keeps the dark token lists in step with
the light ones, the landing page's and the docs' included.

## Visual (`pnpm e2e:docker`)

Screenshots of every screen and state, compared with `toHaveScreenshot` against the
baselines in `e2e/visual/baselines/<project>/` (D27). Four projects run the suite: light
and dark, at 1440x900 and 390x844. A phone-only screen (the docs' page list) runs in the two
390 projects, and the motion spec in light 1440 alone.

- the landing page, under reduced motion so its loops rest on their final states: the hero,
  the fan hovered and with each of its three cards lifted (`import-card`, `new-note-card`,
  `example-card`: four different pictures), the two windows at the end of their story, each
  feature tab, the developers section, the questions, the ending, the footer and the whole
  page; and with eight recent notes (D30), the first screen, the section, a row hovered, Show
  all and Clear all's question;
- a note: empty; with every block and format (headings, the three lists with a checked
  to-do, a quote, a code block, a table, a link, bold, italic, underline, strikethrough and
  inline code); a highlighted code block with its language picker; the dock, Aa, Aa's link
  field, ⋯, Note info, Local copies (one note with unsynced edits), the AI model setting,
  ⌘K, the open People & Share popover (two people, light and dark at 1440 and 390px), the
  transient `"Link copied"` chip after ⌘⇧C (the page's timers held, so `"Link copied"` is still
  up at the capture), and focus rings from the keyboard;
- the status pill in each state, with the top bar: Synced, Connecting, Saving, Saved,
  Offline with edits saved on this device, Saving after an offline spell, Back online (the
  page's timers held once it shows: it lasts four seconds), near the cap (amber, with its
  notice) and Full (red, with the full-note banner);
- offline edits (D34, D38, `recovery.spec.ts`): edits that didn't merge, written into the
  note under their label; edits saved apart where a browser has no store: the banner, the
  record viewed, ⋯ → Offline edits in another browser, and "Saving offline edits…" while
  the upload waits; edits not saved on this device (a full store, "Offline · 3 edits
  waiting" with its notice); and a note this release cannot read ("Reload to edit");
- two people: each one's view of the other's caret and selection; blame on, its legend, a
  focused author and the hover card; the example with its banner and both demo carets;
- Ask AI: the morphed dock, the download question on a phone, the download's progress, the
  unavailable message, jot AI's caret after it writes, and the side panel's AI tab;
- every docs page, whole, the phone's page list, the inspector following a hovered row, and
  the inspector with a typed quote and highlighted code block (its own size at every width);
- suggestions and comments (D39, D44, D45): the dock in Suggesting mode with a replacement and
  a deletion, the review card in the other person's window, the side panel's Comments tab
  (`side-panel-comments.png`, with open threads, replies, `+1`, and highlighted anchors),
  Suggestions tab (with both a pending suggestion and a real room-committed `#1` decision), and
  a refusal's notice;
- read-only snapshots (`snapshots.spec.ts`, D46): a rich `/s#...` snapshot (`snapshot-view`),
  its read-only Comments side panel (`snapshot-panel`), and the invalid-fragment error state
  (`snapshot-error`);
- a read-only note, a malformed link and the 404 page.

`e2e/visual/motion.spec.ts` runs in the light 1440 project only. For the landing page's
load, the fan's lift, a dock menu, the status pill changing, the transient `"Link copied"` chip
confirming a copy, blame's legend and the view transition into a note, it records every animation
and transition
started (target, property, duration, delay, easing, iterations, fill; no names) as a JSON
baseline, and screenshots frames with every animation paused at the same moment. Under
reduced motion the note page's triggers start nothing.

What would vary is fixed rather than masked (`e2e/visual/setup.ts`): the clock, each
person's name and colour, the magnitude and order of Yjs client ids, block ids, and the
length of capture and writer ids; shots load both web fonts outright and wait for the status
pill's size to settle (failing if it never does), and a state a timer ends is captured with
the page's timers held. A still shot fails past a colour threshold of 0.1 or 40 differing
pixels; a mid-motion frame past 0.3% of its pixels. The screenshot projects never retry, in
CI either: a shot that passes only on a second try is a flaky baseline.

### Running it and updating baselines

The baselines are the Playwright image's pixels, so run the suite in that image:
`pnpm e2e:docker` runs `playwright test` inside the same image as CI (pinned in
`.github/workflows/ci.yml`; emulated x86-64 on Apple silicon), with its own
`node_modules` in a Docker volume. Arguments go to Playwright:

```bash
pnpm e2e:docker e2e/visual                      # the visual suite only
pnpm e2e:docker e2e/visual/note.spec.ts --project=visual-dark-390
pnpm e2e:docker e2e/visual --update-snapshots   # rewrite baselines on purpose
```

Update baselines only for an intended change to the look or motion, in the same PR as the
change, and look at every PNG and JSON that changed before committing. A failing run leaves
`<name>-actual.png`, `<name>-expected.png` and `<name>-diff.png` in `test-results/` (CI
uploads them as `playwright-traces-<shard>`, one per shard that failed). Outside the image,
`pnpm e2e` leaves the visual projects out (CI, or `JOT_E2E_VISUAL=1`, turns them on).

## Traces and ports

Traces are kept on failure and uploaded by CI. In sandboxed macOS shells that can't run
Chromium's multi-process mode, set `JOT_E2E_SINGLE_PROCESS=1`. `JOT_E2E_PORT` moves the
dev server off 5174 (and the production build's server off 5175, the port after it), so two
checkouts on one machine don't share a server. `JOT_E2E_WORKERS` sets Playwright's worker
count (`pnpm e2e:docker` passes it, and `JOT_E2E_PORT`, into the image).

The landing page, the docs and the 404 page arrive prerendered and show before they
hydrate. `goto` and `reload` from `e2e/helpers.ts` wait for the app too (`data-hydrated` on
`<html>`), unless the test asks for `commit` or `domcontentloaded`, as one that holds the
script back or turns scripts off does.

## By hand

After UI changes, run the visual suite, open the landing page and a note in light and dark
at 1440px and 390px, and type into one note from two windows.
