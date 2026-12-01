# D34: A generation fence per note; offline edits it cannot take wait under Offline edits

Status: `PROPOSED`

## Context

`@lexical/y` is moving to stored layouts that only a server may convert (its D102): the
note's Durable Object migrates a note in place on load, and a page that held edits against
the note as it was must not sync them into the note as it is (an old format item lands in a
new layout; a stale parent deletion can erase text written since). The same holds for a
note that expired and was created again under the same link (D06): a tab or a stored copy
from its earlier life must not merge into the new one. The pages at risk are the ones open
across such a change, the edits a closed tab left on the device (D38), and the
`jot:pending:<id>` copies D18 builds left behind.

## Decision

- **Generation.** Each note's object keeps a random 128-bit incarnation, made at the first
  visit that finds none and again whenever the note is created afresh after its expiry,
  and serves its generation (`@lexical/y/server`'s `getYGeneration`, version `g1`: the
  incarnation and each served root's last migration, none until a note migrates; opaque to
  everyone else). It is stored, never recomputed from the document per
  update. A note that already existed when the fence shipped gets an _inherited_
  incarnation.
- **Handshake.** A note page presents, in its socket URL, the version 1 handshake its
  `@lexical/y` builds: the generation its document belongs to (adopted only when a full
  sync with the note completed), whether it holds edits of its own, the layouts its release
  reads, the layout its seed records and the features it implements. The
  object answers with a verdict (`checkYSession`, message 65, sent only to sockets that
  presented the handshake): admit, bootstrap, stale or refuse-layout.
- **Stale: hand off, then open afresh.** A page whose edits were made against another
  generation never syncs. It stops its writers (in-tab peers too) and keeps what the editor
  holds as a capture on this device (D38), which the fresh page writes into the note as
  leftovers. Where the device can't keep it (no store, or the store refuses), the page
  commits what the editor holds (`binding.quiesce()`), uploads its whole document as one
  record and waits for the object's durable acknowledgement of exactly that upload (scoped
  to the note, the replica and its source generation, naming the upload's SHA-256),
  retrying the same bytes; only then does it open the note afresh. A page that cannot read
  the note reloads once.
- **Pages from before the fence** keep editing a note with an inherited, never-migrated
  incarnation as they always did. Anywhere else (a new note, a note created again, a
  migrated note) their whole document is kept as a record (a sync step 1 with an empty
  state vector makes their step 2 a standalone snapshot), and they are turned read only by
  an update built on that snapshot recording a schema version above jot's: the banner
  they already have says "reload to edit". Nothing of the note is ever sent to them.
- **Migration on first open.** A note whose layout is below the floor migrates in its
  object before anything is served, in place, behind a barrier with no await, the old
  state kept as the base of its generation. A note whose migrated state passes the 2 MB
  cap becomes a fresh document under a new incarnation.
- **Replay.** A capture on this device is written into the note by
  `recoverYOfflineEdits` (D38): with no block ids, every block the person added or changed
  goes in as labelled leftovers, never over the note's text. A record uploaded to the
  object waits under Offline edits for the person to copy back in.
- **Offline edits.** Records are kept in the object's SQLite (parts under the 2 MB row
  cap) for 90 days and go with the note at its expiry. ⋯ → Offline edits lists those that
  hold something the note lacks, with this device's captures that could not be written
  into the note ("On this device"); a banner shows this browser's own. A record or capture
  is read with jot's node set and shown read only beside the note, with Copy text and a
  lossless Export.
- **Copies from D18 builds** become captures on this device (D38), written into their note
  as leftovers; without a store they are uploaded as records of their own, never merged
  into the note, and cleared from storage once acknowledged (D23).

## Why

- A generation outside the Yjs document is the only check that holds against an old
  update: a state vector cannot tell old pending edits from new ones, and a recreated note
  under the same link accepts an old copy's items (`@lexical/y` D102's reproductions).
- Saving the edits apart is what keeps the promise that nothing typed is lost, without
  merging edits made against content the note no longer has.

## Consequences

- A tab open across the deploy of a release that migrates notes is captured once and
  turns read only; its edits are under Offline edits. Notes not yet migrated are not
  affected.
- A page whose note changed while it was offline reconnects into a fresh copy of the
  note; its offline text is one click away, not in the note.
- Every record counts toward a per-note limit (256 records, 64 MB); past it, uploads are
  refused and the page keeps its edits on screen.
