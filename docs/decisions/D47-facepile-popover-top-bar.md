# D47: Bare top-right facepile and People & Share popover

Status: `DECIDED` (2026-12-16)

## Context

In D44, collaborator avatars moved inside a bordered top-right `Share` button whose only action
was copying the note's live URL. With portable `.jot` backups and `/s#...` read-only snapshot
links (D46), sharing is now more than one copy action, while at rest the bordered `Share` button
added unnecessary box weight next to the calm status pill on an otherwise pure page. Meanwhile,
seeing who is online and jumping to where a collaborator is working required opening `⋯ → Note
info`, which offered no navigation to a collaborator's caret.

## Decision

- **Ultra-calm top bar at rest on live note pages (`/n/<id>`).**
  - Left: `<StatusPill>` (`● Saved` / `● Synced` / etc., unchanged from D44).
  - Right: only the bare, borderless facepile button (`src/client/editor/Facepile.tsx`). No
    bordered `Share` box and no `Copy link` button appear in the top bar at rest.
  - Shows your own small coloured avatar circle when solo, or overlapping 20px circles plus `+N`
    overflow when 2+ people are connected (up to 3 faces on desktop, 2 under 640px). Subtle
    hover fill (`--hover`), crisp `:focus-visible` ring, `aria-haspopup="dialog"`,
    `aria-expanded`, and accessible name `"People and sharing, N online"`.
  - Global `⌘⇧C` / `Ctrl+Shift+C` stays active and shows a brief quiet `"Link copied"` chip
    beside the facepile when triggered while the popover is closed.
  - Snapshot pages (`/s#...`) keep their top-right `Snapshot · read-only` pill and primary
    `Edit a copy` button untouched (snapshots have no live presence).
- **People & Share popover (`role="dialog"`, `aria-label="People and sharing"`).**
  - Anchored cleanly below the top-right facepile, clamped inside the viewport on 390px phones
    and clear of the 360px right side panel on desktop. `Escape` and click-outside dismiss and
    return focus to the facepile button; keyboard navigation supports `Tab` / `Shift+Tab` and
    `ArrowUp` / `ArrowDown` / `Home` / `End` across interactive rows.
  - **Here now:** real connected collaborators from awareness (`usePeople`), each with their
    coloured avatar, name, `"You"` badge on your own row, and live status (`editing` / `idle`,
    plus `"jot AI · writing"` in violet while Ask AI runs). When solo, quiet copy reads `"Just
you. Share the link to edit together."` Clicking any remote collaborator row with an active
    live caret smoothly scrolls their caret into view (respecting `prefers-reduced-motion`),
    reveals their caret label, and closes the popover; rows without an active caret stay
    non-interactive.
  - **Share & backup actions** (below a hairline separator):
    - **Copy live link** (primary row with `⌘⇧C` / `Ctrl+Shift+C` hint, copies `/n/<id>`, flips
      to `✓ Link copied`, subtext `"Anyone with the link can edit · kept 90 days"`).
    - **Copy snapshot link** (reuses D46's `/s#...` generator, subtext `"Permanent, read-only
link"`, falls back cleanly to downloading a `.jot` file when over 16 KB or when
      `CompressionStream` is unavailable).
    - **Export `.jot`** (reuses D46's `JOT1` download, subtext `"Download portable backup"`).
  - **Quiet footer:** real Yjs note size against the 2 MB cap (e.g. `1.4 KB of 2 MB`, formatted
    with `formatBytes` and `NOTE_MAX_BYTES`, tinted `--warn` / `--bad` near or at cap).
  - Existing `⋯` menu entries (`Copy link`, `Copy snapshot link`, `Export .jot`, `Import .jot`,
    `Note info`) stay in place for muscle memory.

## Why

- Removing the bordered `Share` box leaves the note canvas with zero chrome boxes in the top
  bar at rest, honouring direction A ("Pure page", D07) while keeping presence visible at every
  width.
- Putting "Here now" and all three sharing/backup formats in one calm popover turns the
  facepile into a genuinely useful hub: jump to a collaborator's caret in one click, copy a live
  link or permanent snapshot link, or download a `.jot` backup without hunting through `⋯`.
- Keeping `⌘⇧C` paired with a transient `"Link copied"` chip preserves instant keyboard
  copying without cluttering the resting top bar.

## Consequences

- Landing page JS delta stays +0.00 kB; `Facepile.tsx` lives inside the lazy `NotePage` chunk.
- `ShareButton.tsx` is replaced by `Facepile.tsx`. Note-page visual baselines reflect the bare
  facepile at rest, the transient `"Link copied"` chip, and the new open People & Share popover
  in light and dark at 1440px and 390px; landing, docs, 404, and invalid-link baselines stay
  untouched.
