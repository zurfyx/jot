# D44: Calmer dock, top bar with faces inside Share, inline morph Ask AI, and real side panel

Status: `DECIDED` (2026-12-15)

## Context

As jot gained Suggesting mode (D39), Ask AI (D21, D26), and richer status reporting (D37,
D38), both the top bar and the bottom dock grew wide and busy. On desktop, the top bar mixed a
detached avatar pile with a multi-part status pill ("Synced · 238 KB") and Share; on phones,
the avatars disappeared completely and long offline pills crowded Reconnect and Share. At the
bottom, the dock carried a wide "Suggesting" label, a "3 suggestions" chip, and a 190px
"Ask AI…" field-button beside Aa and ⋯, leaving little calm space around the note and no
persistent place to review suggestions or inspect Ask AI's model and progress.

## Decision

- **Top bar (`c + a`).**
  - Collaborator faces move inside the bordered Share button, visible at both desktop and
    phone widths: up to three overlapping 20px faces plus `+N` on desktop, and two plus `+N`
    under 640px. Clicking still copies the note link and confirms with "Link copied"; the
    accessible name stays clear ("Share", with the collaborator count when multiple people are
    here, flipping to "Link copied" on copy).
  - The status pill shows the concise state alone ("Synced", "Saved", "Saving…", "Connecting…",
    "Offline", "Offline · N waiting" where this device keeps nothing, "Note full", "Read
    only", "Back online · merged"), without appending the note's Yjs size. The formatted size
    and fuller detail live in the pill's tooltip and in Note info. Near-cap amber, full red,
    and screen-reader announcements stay unchanged.
  - Suggesting mode never puts a label or chip in the top bar; it stays in the dock and on the
    inline marks.
- **Calmer bottom dock.**
  - One compact floating row: `Aa`, an icon-only Suggesting pen toggle (tinted with a plus when
    active, compact numeric badge for pending suggestions, tooltip naming Suggesting and its
    shortcut `⌘⌥S` / `Ctrl+Alt+S`), a speech-bubble side panel toggle right beside it
    (`aria-label="Comments, Suggestions, and AI"`, tooltip `"Comments, Suggestions, and AI"` or
    `"Hide panel"` while open, `aria-expanded`, compact numeric badge counting open comments
    plus pending suggestions, or a violet indicator dot when Ask AI runs with zero open items),
    an icon-only sparkle (`✦`,
    neutral ink at rest matching the other dock icons and no "AI" text label, turning `--ai` on
    `--ai-tint` while running), transient Blame chip when blame shows, and `⋯`.
  - Clicking `✦` (or pressing `⌘J` / `Ctrl+J`, ignoring AltGr) morphs the dock inline into a
    single-line Ask AI prompt input by animating the pill's background width while controls
    remain stationary (instant under `prefers-reduced-motion`). Escape or clicking outside
    collapses back.
  - Every D21/D26 Ask AI safeguard stays intact: explicit Ask, target tinting, lossless
    snapshot check, word-splice writes, model selection, per-model download consent, progress,
    Stop without resubmission, Esc cancel, and disabling while Suggesting.
  - A card rises above the morphed dock only when Ask AI needs download consent, shows
    progress, reports an error or target refusal, or is unavailable on this device (never when
    idle). Closing the morphed dock while a request runs leaves a slim live progress card with
    Stop above the collapsed dock.
- **Real right side panel (bottom sheet on phones).**
  - On desktop (`>= 960px`), a 360px right side panel
    (`aria-label="Comments, Suggestions, and AI"`) docks beside the note, shifting the page
    column, top bar, dock, notices, and review-card placement so nothing overlaps blame's
    margin or the text and the editor stays usable. Under 960px (phones included), it opens as
    a modal bottom sheet over a scrim with the same accessible name, a close button
    (`"Close panel"`), Escape dismissal, and focus return.
  - Three tabs (`Comments · Suggestions · AI`, with Comments added in D45):
    - **Suggestions:** real pending suggestions sorted in document order (author colour and
      name preserving the unforgeable "You" rule, relative time, diff summary, click to focus
      and scroll to the suggestion, per-item Accept/Reject through the D39 room-ordered
      controller, confirmed Accept all / Reject all when multiple exist), a clean empty state
      with a button to switch to Suggesting, and a strictly real **Decided** list showing
      decisions committed by the room during this session with their exact verdict and real
      `decision_seq` number (`#N`). `NoteRoom.broadcastCommit` populates `DECIDED_COMMIT`'s
      existing `held` list with the committed ids and their verdict (wire-compatible with
      every existing `readDecided` decoder, which already parses `held` before `update`), so
      remote peers show exact room verdicts without guessing from text diffs.
    - **AI:** active model summary with an inline `Change` picker reusing the live model list
      and cache/delete controls, real download consent / live progress + Stop / error /
      unavailable states, and a quick `Ask AI` trigger (`⌘J` / `Ctrl+J`). No fake collaborator
      jobs and no fake sync footer.

## Why

- Folding faces into Share keeps presence visible on phones too and turns the top bar into two
  quiet controls instead of three competing clusters.
- Keeping the note's size in the status pill's tooltip and Note info removes constant visual
  churn while keeping the byte count one hover or click away.
- Morphing the dock inline gives Ask AI room to write an instruction without adding a wide
  permanent search-bar-like button to the calm note canvas, and animating only the pill
  background avoids shifting buttons under a fast pointer.
- A real 3-tab side panel (`Comments · Suggestions · AI`) replaces the cramped dock chip
  menu and brings threaded comments, document-ordered suggestions, session-committed room
  decisions, and on-device AI controls into one calm surface.

## Consequences

- The landing page and 404 chunks stay unchanged (0.00 kB landing JS delta); all new note UI
  stays inside the lazy note chunk, and the lazy docs chunk reflects updated public docs copy
  plus the raw `controller.ts` excerpt imported by `src/client/docs/sources.ts`.
- Decisions shown under **Decided** reflect real commits observed during the open session
  (both local commits and remote room commits carrying exact ids and verdicts in
  `DECIDED_COMMIT`'s `held` field), with no fabricated history and no extra storage.
- Existing inline review cards beside selected suggestions continue to work alongside the side
  panel, recalculating their available viewport width so they never collide with the docked
  panel.
