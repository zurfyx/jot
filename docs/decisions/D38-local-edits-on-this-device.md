# D38: Local edits: every edit the server hasn't taken is kept on this device

Status: `DECIDED`

## Context

A page used to keep its unsynced edits in memory only (D13): a reload, a closed tab or a move
to another note in the app lost them. The leave prompt (D37) asked first where the browser
allowed, but not on iOS Safari, not when a phone swipes a tab away or Chrome discards a
background tab, and never for navigation inside the app. The jot explorer showed both halves
(J-001, J-003). `@lexical/y/offline` (meta/lexical#9899, with replay and leftovers from #9924,
in the build jot pins) is the Yjs 14 IndexedDB store D13 waited for: a store keyed by a
document key and the epoch (generation) the document was made against, and an offline session
on the binding that stores edits as they are made, lets them sync at the same epoch, and on a
moved epoch freezes the editor and keeps them as a capture, described block by block and
written back. Meta Artifacts runs the same layer for its live docs. Gerard chose it as the one
fix for edits lost on navigation, reload or close (2026-11-30).

## Decision

- **Always on, no flag.** Wherever the browser has IndexedDB, each note session attaches the
  offline session at stage `replay` with `persist: 'unsynced'`: from the first local edit, the
  slot holds the document's base and every update since, written the moment it is made (no
  write delay; a flush on `pagehide` and when the note page goes). Nothing is kept while a note
  is in sync.
- **The epoch is the note's generation** (D34): a page starts from the newest slot no live tab
  holds, presents its generation in the handshake, and the fence decides. Admitted, the edits
  sync with the note; stale, they become a capture. A tab still open keeps its own rows.
- **Synced means the server echoed it, and held it for a while.** Edits restored from the
  device are unacknowledged like any local edit (the relay's echo of the page's sync step 2
  confirms them, never the sync alone), so the pill says "Saved" only once they are back. The
  `'same'` verdict's `markSynced()` runs once the page is synced, nothing is unacknowledged and
  that has held for 3 s, longer than the relay takes to write the note to storage (D37); never
  after the relay refused an update.
- **Captures go into the note.** After the first confirmed sync, slots left at another
  generation become captures, and each capture is written into the note once, as one undo step
  (`autoReplay: 'replayable'`). jot stores no block ids, so no block is replayable: every block
  the person added or changed goes in at the top as leftovers, under "Offline edits that didn't
  merge · <time>", as quotes, and nothing is written over anyone's text. A capture the note
  already holds in full is deleted; one that can't be read or written stays on this device,
  under ⋯ → Offline edits ("On this device": View, Export, Remove). Copies from D18 builds
  become captures the same way.
- **Once.** What went into the note is recorded in it, by capture id, in the same task as the
  write, and counts only where the note also holds that write (the relay can refuse the
  leftovers at the cap and take the receipt), so a capture whose own resolved mark was lost (a failed write, a closed tab) is
  deleted rather than written again; copies restored untouched by two tabs at once, or salvaged
  or set aside twice at once, are one capture.
- **Failures keep the words reachable and say why** (after Artifacts' knob-on hardening):
  - a store that won't open (a private window, storage off, a timeout) runs the page without
    one, says so above the note while edits wait ("This browser isn't keeping edits on this
    device…, so edits waiting to sync are only in this tab"), counts the edits in the pill,
    and is tried again by the next note page rather than remembered;
  - a write the store refuses (quota, a limit, a blocked database) says why the same way; a
    later write that succeeds clears it;
  - a capture the store doesn't keep on a stale verdict goes to the note's offline edits as
    a record (D34); if that fails too, the page keeps it read only with Copy your version;
  - a slot whose rows don't all read becomes a capture of what does, and the page says part of
    its copy couldn't be read; a slot the note can't be opened from (building it throws) is set
    aside as a capture and the note opens from the server, saying so; a recovery whose preflight
    cannot list captures fails closed and puts recovery off until the next open (keeping every
    capture); a recovery that throws lists the unwritten captures as stored; a session that
    throws while attaching runs without a store.
- **The leave prompt asks only where this device keeps nothing**: an unacknowledged edit and
  no store, or a store that is failing, or a write to the device still on its way (a few
  milliseconds after a keystroke, longer on a busy device). Otherwise nothing asks, because
  nothing is lost.
- **The pill** says "Offline · saved on this device" while edits wait on this device, and
  "Offline · N edits waiting" where they don't. "Saving…" and "Saved" still mean the server's
  acknowledgement (D37).
- **The 2 MB cap.** An update the relay refuses is never acknowledged, so it stays on the
  device; the full banner says so ("Your last edits didn't fit, so they're kept on this
  device") with Copy your version, and a reload offers them again, refused again, never
  dropped.
- **Shared computers: both.** Local copies expire with the note's 90-day rule (D06): any slot
  or capture whose newest write is older is purged on every page load once idle (where the
  database exists, so a visit that never opened a note creates nothing), and never loaded into
  a note. ⋯ → Local copies says how many notes hold unsynced edits here and clears them all,
  warning that unsynced edits are lost. Every open note hears of it (in this tab and, over a
  BroadcastChannel, in others): its session starts over, its unsynced edits are said to be only
  in that tab (counted, and leaving asks) until its next edit stores the note again.

## Why

- A reload, a crash, a closed tab or a move inside the app no longer loses typed text, on
  every browser, with or without a prompt.
- One layer for jot and Artifacts: the store, the session, the replay and the leftovers are
  `@lexical/y`'s, tested there; jot keeps the product parts (the epoch, the pill, the banners,
  the privacy rules).
- Leftovers in the note, rather than in a panel, mean nothing typed waits somewhere the person
  might never look.

## Consequences

- The copy is per browser: another browser, or a cleared site, doesn't have it.
- A tab closed in the same instant as a keystroke can lose that keystroke where the browser
  doesn't ask (each update is its own IndexedDB transaction).
- A page still needs the server to open a note: a note opened with no connection shows nothing
  until it syncs (D13's limit, unchanged).
- A copy written into a note that moved on lands at the top with its label, in front of
  everyone; block ids would let unchanged blocks go back in place, and would be their own
  decision.
- A copy outlives its note only if the note expired within 90 days of the copy's last write;
  such a copy goes into the note created again under the same link as labelled leftovers, as
  D34's records do.
- Supersedes D13. D37's leave prompt now asks only where this device keeps nothing.
