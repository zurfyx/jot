# D46: Portable `.jot` export/import, `/s#...` read-only snapshots, and the landing import card

Status: `DECIDED` (2026-12-16)

## Context

Notes in jot expire 90 days after their last visit (D06) and live in one Durable Object per
note (D01). Visitors who build an interesting rich-text note with Blame attributions,
pending Suggestions, and Comment threads had no way to back it up, share a permanent
read-only copy that never expires and never creates a Durable Object, or bring a saved note
back into a fresh live room. On the landing page, the left card of the hero fan was a
decorative "Recipe" mock while its two siblings were live interactive entry points.

## Decision

- **One portable binary format (`JOT1`).**
  - Wire layout: 4-byte ASCII magic header `JOT1` (`0x4A, 0x4F, 0x54, 0x31`) followed by
    compacted `Y.encodeStateAsUpdate(doc)` (compacted through a gc-on scratch doc so dead
    undo-stack items drop out while keeping every live item in `lexical-y`, `jot-people`,
    `jot-suggestions`, `jot-comments`, and `schemaVersion`).
  - Untrusted-input validation (`src/client/editor/snapshot.ts`): every `.jot` file and
    `/s#...` fragment is verified for magic header, non-empty well-formed Yjs update with zero
    missing dependencies (`pendingStructs === null && pendingDs === null`), `<= NOTE_MAX_BYTES`
    (2,000,000 bytes), and layout 4 + schema compatibility via `readYState` (rejecting
    unreadable, incomplete, pre-freeze/older-layout, and future-schema payloads cleanly per
    D43).
  - Zip-bomb protection: `/s#...` decompression feeds compressed input to
    `DecompressionStream('deflate-raw')` in bounded 4 KB slices while awaiting `writer.ready`
    and reading output chunk-by-chunk, aborting both reader and writer immediately if total
    decompressed bytes exceed `NOTE_MAX_BYTES + 4` (2,000,004 bytes). Output is never buffered
    unbounded and an oversized bomb is never inflated up front.
  - Attribution safety: loading a snapshot or importing into a fresh `/n/<id>` note applies
    the validated state with `Y.applyUpdate(doc, state)` so original client IDs and clocks
    stay untouched. Imported structs are never added to `ownClients` or `ownClientClocks`, so
    strangers' blame entries, suggestions, comments, replies, and `+1` reactions never appear
    as "You" (D19, D39, D45).
  - Durable handoff (`src/client/editor/importHandoff.ts`): staged imports are persisted per
    `noteId` in IndexedDB (`jot-pending-imports`, handling up to 2 MB cleanly without
    `sessionStorage` quota limits, sweeping abandoned records older than 7 days) backed by an
    in-memory map, and cleared only once the new `/n/<id>` room confirms the imported update
    (or already holds remote content). When IndexedDB is unavailable or fails (`durable:
false`), the session warns that the import is kept in this tab only and activates the
    `beforeunload` leave guard until the room confirms it. The new session connects with
    `generation: null, material: false` so `NoteRoom` answers `bootstrap` on the pristine
    room, shows a quiet waiting notice while offline/connecting, then applies
    `Y.applyUpdate(doc, state, IMPORT_ORIGIN)` before `binding.initialize()`, syncing the full
    state reliably to the new Durable Object and marking `localWrites = true` for any
    subsequent reconnect.
- **Permanent read-only snapshot links (`/s#<base64url-deflated>`).**
  - Worker & SEO: `/s` and `/s/` are in `wrangler.jsonc`'s `run_worker_first`, serve
    `n/shell.html` with status `200` (including the `<noscript>` notice) and
    `X-Robots-Tag: noindex, nofollow`, are disallowed in `robots.txt` via `Disallow: /s$` and
    `Disallow: /s/` (keeping `/sitemap.xml` allowed), and stay excluded from `sitemap.xml`.
  - Viewer (`src/client/editor/SnapshotPage.tsx`): 100% client-side and read-only, opening
    zero WebSockets and creating zero Durable Objects. Renders rich text, toggleable Blame,
    readable Suggestions (Accept/Reject disabled), and readable Comments (reply hidden,
    Resolve/`+1` disabled). Top bar shows a quiet `Snapshot · read-only` pill (size in
    tooltip) and a primary `Edit a copy` button that forks into a fresh live `/n/<id>` note.
    Invalid, empty, corrupt, unsupported-schema/layout, or oversized fragments show a calm
    error state with links to start a new note or go home.
  - Creation (`⋯ → Copy snapshot link`): compresses `JOT1 || state` with
    `CompressionStream('deflate-raw')` and base64url-encodes it into `${origin}/s#<encoded>`.
    URLs up to 16,000 characters copy to the clipboard ("Snapshot link copied"); larger notes
    or browsers lacking `CompressionStream` show a clear notice with a one-click
    "Download `.jot` file instead" button.
- **`.jot` export/import & left hero fan card on `/`.**
  - `⋯` on a live note adds `Copy snapshot link`, `Export .jot`, and `Import .jot` (opening
    a fresh `/n/<id>` without overwriting the current note). `⋯` on `/s#...` offers
    `Show blame`, `Copy snapshot link`, and `Export .jot`.
  - The landing hero's decorative `Recipe` card becomes an interactive `Import · .jot` card
    (`Open a .jot file`, click picker + full drag-and-drop with accent highlight, inline
    `role="alert"` error for invalid files, hovering/focusing lifts it and tilts the center
    `New note` card right). The landing bundle never statically imports Yjs, Lexical, or
    editor code: `loadImportFromFile` loads `importFromFile.ts` dynamically only when a file
    is chosen or dropped.

## Why

- One binary container (`JOT1`) shared by `.jot` files and deflated `/s#...` URLs keeps the
  format tiny, self-describing, lossless across every Yjs root (`lexical-y`, `jot-people`,
  `jot-suggestions`, `jot-comments`), and easy to validate in one place.
- Applying imported bytes through `Y.applyUpdate` after `NoteRoom` bootstraps the fresh
  pristine room avoids both client-ID laundering and stale-generation fence rejections.
- Sharing the lazy `NotePage` chunk for `SnapshotPage` keeps editor StyleX rules out of the
  landing stylesheet, keeps the landing JS delta under 1 kB gzipped, and makes clicking
  `Edit a copy` on `/s#...` instantaneous.

## Consequences

- Notes gain portable backups and permanent zero-server read-only links while keeping jot's
  no-accounts playground model unchanged.
- Landing JS grows by under 1 kB gzipped (`+0.89 kB` gz: `89.18 kB` to `90.07 kB` gz) and
  loads zero Yjs/Lexical until a visitor drops or picks a `.jot` file.
- Every browser with `CompressionStream`/`DecompressionStream` creates and opens `/s#...`
  links; older browsers degrade cleanly to `.jot` file downloads.
