# D37: "Saved" means the relay acknowledged it; leaving with edits unacknowledged asks first

Status: `PROPOSED`

## Context

The pill said "Synced · 238 KB" whenever the socket was open and the last sync was
confirmed. Two holes (jot explorer J-001, 2026-11-30):

- jot listened only for the browser's `online` event. When the network dropped, the socket
  stalled without closing, and the provider noticed only after its message timeout, about
  45 s. All that time the pill said "Synced", the edits typed went nowhere, and closing the
  tab lost them. D13 accepts losing offline edits on close because the pill says
  "Offline · N edits waiting"; here it didn't.
- Nothing ever said whether the server had the edits just typed. Meta Artifacts shows
  "Saving…" and "Saved" for this; Gerard asked for the same (2026-11-30).

The provider already tracks the truth: `unconfirmedUpdates` holds every local update until
the relay's echo (or its sync step 1, `confirm.ts`) covers it.

## Decision

- **Believe `offline`.** The browser's `offline` event closes the socket at once; the
  provider retries with backoff and `online` reconnects at once. A wrong `offline` costs
  one reconnect. A link that dies without the event (a captive portal, a dead VPN) is
  still noticed only by the timeout, but the pill says "Saving…" meanwhile, never
  "Synced".
- **The pill's save state comes from `unconfirmedUpdates`**, never a timer:
  - "Saving…" the moment it holds anything after the first confirmation (the binding's
    seed, before it, reads as "Connecting…");
  - "Saved · <size>" once it is empty and this page has made an edit; "Synced · <size>"
    when the page has made none (it only reads the note);
  - "Offline · N edits waiting" without a connection, and "Saving N edits…" while a
    reconnect's edits are confirmed.

  It never says Saved or Synced while anything is unacknowledged. "Saved" waits until
  everything has been acknowledged for 600 ms, so typing doesn't flicker the pill; nothing
  else waits.

- **What the acknowledgement is:** the relay echoes an update once it has applied it to
  the note's document in memory; it writes the document to storage within about two
  seconds (sooner when a socket leaves). A Durable Object restart in that window loses
  what it held, as it always could; the open tab sends it again on its next sync.
- **A leave prompt** (`beforeunload`) while `unconfirmedUpdates` holds anything: online
  that is a split second after each keystroke, offline it is until the reconnect. Leaving
  anyway loses the edits, as D13 says. The browser decides whether to ask: not before the
  person has interacted with the page, not in iOS Safari, and not when a phone swipes the
  tab away or Chrome discards a background tab. The fence's automatic reload (D34) asks
  too while edits are unacknowledged, so they can be copied first.
- The in-tab peers' writes (D20) are the page's edits, so the example note says "Saved"
  once its demo collaborators have written.
- A note whose migration failed (D34) applies nothing and keeps what arrives in a record,
  with no echo, so its pill stays on "Saving…" and leaving asks, although the server holds
  a copy under Offline edits.

## Revisit when

A Yjs 14 IndexedDB provider ships (D13): edits kept on the device change what the leave
prompt guards (and close the gap where browsers never ask), and the pill could say "Saved
on this device" offline.
