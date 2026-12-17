# Design

The editor follows Gerard's product UI rules: a white canvas, theme tokens only, one accent,
few boxes, motion only when state changes, and text lines near 70 characters. It is
direction A ("Pure page") of the design mocks. The landing page is a public playground page,
so it is allowed more colour and motion: "the fan" hero, Clean in light and Night in dark,
and card-free sections below it (D07).

## Tokens

Every colour is a StyleX variable in `src/client/theme/tokens.stylex.ts` (`defineVars`,
light values), with its dark value in `globals.css` under `:root[data-theme='dark']`. The
variables keep their literal names (`--bg`), so plain CSS reads them too. `<html data-theme>`
picks the set: an inline script in `index.html` sets it before the first paint from the
stored choice or `prefers-color-scheme`, so dark mode never flashes white, prerendered pages
included; with no script at all, the prerendered pages follow `prefers-color-scheme` (D31).
⋯ → Dark theme and ⌘K → Toggle theme flip and remember it.

| Token                                                     | Use                                                       |
| --------------------------------------------------------- | --------------------------------------------------------- |
| `--bg`                                                    | the page, edge to edge                                    |
| `--ink`, `--body`, `--muted`                              | text; muted stays above 5:1 on the page                   |
| `--rule`, `--rule-strong`                                 | hairlines, borders, checkbox outlines                     |
| `--hover`, `--select`                                     | hover and selected rows, inline code, text selection      |
| `--accent`                                                | the one accent: links, focus, checked boxes, the caret    |
| `--btn`, `--btn-ink`                                      | the primary button, Reconnect                             |
| `--ok`, `--warn`, `--bad`                                 | status only, always beside a word                         |
| `--peer-0` … `--peer-7`                                   | collaborators' identity colours, with `--peer-ink` labels |
| `--shadow`, `--shadow-soft`                               | popovers and menus; the dock's lighter lift               |
| `--scrim`                                                 | the veil behind the ⌘K menu                               |
| `--blame-faded`, `--blame-faded-opacity`                  | how much of their colour people out of blame's focus keep |
| `--ai`, `--ai-tint`                                       | jot AI's violet (`--peer-2`); the tint on Ask AI's target |
| `--scrollbar`                                             | the scrollbar thumb, on a transparent track               |
| `--syntax-*`                                              | a code block's keywords, strings, numbers, names and tags |
| `--suggest-ins`, `--suggest-del` (+`-bg`)                 | suggested text: inserted (green), deleted (red), on tints |
| `--comment-bg` (+`-overlap`, `-active`), `--comment-rule` | open comment anchors: warm amber tint + subtle rule       |
| `--landing-bg`                                            | the landing page and the body behind it                   |

The landing page scopes the base tokens on its root (`landingLight`, a `createTheme` in
`themes.ts`, with their light values; their dark values in `globals.css` on
`data-scope="landing"`, so they apply before the first paint of the prerendered page, D31).
In dark it re-points them to the Night treatment (a deep navy `--bg` and `--landing-bg`), so
its styles read the same names. Its own set, `landing` in `tokens.stylex.ts`, keeps its
light values there and its dark ones (a brighter glow among them) in `globals.css`.

| Token                                 | Use                                                  |
| ------------------------------------- | ---------------------------------------------------- |
| `--you`, `--ana`, `--ai`              | the example people: green, orange and violet (peers) |
| `--card`, `--card-rule`               | the fan's notes and the mini windows                 |
| `--card-highlight`, `--card-shadow-*` | their top highlight and layered shadows              |
| `--button-shadow`                     | the primary button's drop shadow                     |
| `--glow-opacity`                      | the glow behind the fan (0.5 Clean, 0.75 Night)      |
| `--code-bg`, `--code-ink`, `--code-*` | the dark code block, its keywords, strings and thumb |

Scrollbars follow Notion everywhere (the page, menus, the docs nav, code blocks): no track,
and a thin, translucent thumb in the theme's ink, from `scrollbar-color: var(--scrollbar)
transparent` and `scrollbar-width: thin`. There are no `::-webkit-scrollbar` rules: in a
Safari without `scrollbar-color` they would turn macOS overlay scrollbars into permanent
classic ones that take width from the column, so such a Safari keeps its native scrollbars.
The landing page's code block is dark in both themes, so it points `--scrollbar` at the
light `--code-scrollbar`.

## Styling

Styles are StyleX (D28): `stylex.create` beside each component, compiled at build time
(`scripts/vite-stylex.ts`) into atomic classes. Each module's rules travel with its chunk,
so the landing page loads only its own styles and the note page's and the docs' arrive with
their lazy chunks; every StyleX priority is a cascade layer declared up front, so the order
stylesheets load in doesn't change the result. Motion is `stylex.keyframes` and, for opening
a note, `stylex.viewTransitionClass`; hover, focus and sibling rules use `stylex.when.*`
with markers; Lexical's theme (`editor/extensions.ts`) maps node types to StyleX classes.
`src/client/globals.css` holds only what StyleX can't write, each rule with a one-line
reason: `color-scheme` and the dark token values (the app's, the landing page's and the
docs'), the recent notes' slot hidden until `<html>` has `data-recent`, the start shortcut's
label by `data-platform`, the element defaults (in the `reset` layer, under every StyleX
class: box sizing, scrollbars, the selection, the focus ring, links, headings, code, the
illustrations' moving and still frames, and suggestions' `<del>` and `<ins>` with their
screen-reader cues), `<body>`, the reduced-motion switch, `::highlight()` for Ask AI and a
table selection's `::selection`; the inspector keeps one rule in `docs/docs.css`.

## Type

Geist (`@fontsource-variable/geist`) for everything; Geist Mono only for codes and ids
(inline code, the note code in "Opens note k3Jd9x…"). Sentence case, short labels.

## Editor page

The editor follows direction A ("Pure page", D07), with the chrome cut to what the
playground needs: no toolbar is always there.

- **The page.** The window is the document: a centred 680px column, 18px text, so lines
  stay near 70 characters. The note's first line is its title (styled large, and shown in
  `document.title`). There is no title field. The page is one window tall (`100svh`) until
  the note outgrows it, so an empty note never scrolls. Below the last line the column
  keeps 45% of the window (`45svh`), so a long note's last line can scroll up clear of the
  dock, and while typing the caret line stays above the dock: the root's
  `scroll-padding-bottom` covers the dock, and Lexical's scroll-into-view respects it.
- **The whole page writes,** as in Notion: a click or tap anywhere on the blank page puts
  the caret in the note. Below the text it goes to the end, on a new empty line when the
  note ends in an image, a code block, a table or a quote; beside a line, in the margins,
  to the nearest point of that line; above the title, into the first line. Controls,
  links, images, menus and banners keep their clicks, a press outside an open menu only
  closes it, a selection drag keeps its selection, and nothing scrolls.
- **Code blocks** (D35) sit on `--hover` in Geist Mono, highlighted in five syntax colours
  (`--syntax-keyword` violet, `--syntax-string` green, `--syntax-number` teal,
  `--syntax-function` amber, `--syntax-tag` pink, brighter in dark) and the text's own
  ink; comments are muted italic and punctuation muted. The block holding the caret shows
  its language in its top right corner, a quiet native picker in `--muted` with a
  chevron ("TypeScript ⌄"), on the block's own background; it is gone while the note is
  read only or the page suggests.
- **Top right,** floating on the page colour (D44, D47): the concise status pill, then only the
  bare facepile button (no bordered Share box or Copy link button at rest). Suggesting mode
  never appears in the top bar.
- **The status pill** is a dot whose colour repeats the word, then the concise state alone
  (the note's Yjs size lives in the pill's tooltip, the People & Share popover footer, and Note
  info, D44, D47):
  - "Synced" before this page edits (amber near the cap; tooltip "Synced · 238 KB");
  - "Saving…" with a grey dot the moment an edit is unacknowledged, then "Saved" with the
    green dot once the server has acknowledged every edit this page made and 600 ms have
    passed, so typing doesn't flicker it (D37; tooltip "Saved · 238 KB");
  - "Note full" in red when the note hits its 2 MB cap (tooltip "Note full · 2 MB");
  - "Connecting…", "Offline" when disconnected with no edits waiting or edits safely kept on
    this device (D38; tooltip "Offline · saved on this device · 238 KB" or "Offline · no edits
    waiting · 238 KB"), "Saving 3 edits…" (reconnected, and the server hasn't confirmed the
    offline spell's edits yet), and "Back online · merged" for four seconds once they are
    confirmed;
  - where this browser can't keep edits (D38), "Offline · 3 waiting" (tooltip "Offline · 3
    edits waiting · 238 KB"), and a muted line above the note that says why in its own words
    ("This browser isn't keeping edits on this device (a private window, or site storage
    turned off), so edits waiting to sync are only in this tab. Keep it open until they
    sync.");
  - "Read only" whenever the note is read only, whatever the cause (the banner says which);
  - while the note moves on under offline edits (D34): "Saving offline edits…", then
    "Offline edits not saved" in red if they couldn't be kept, or "Reload to edit" in amber
    when this release can't open the note.

  The pill is a button: a click toggles Work offline (not while the note is read only), and
  a dark Reconnect button sits beside it while that is on.

- **The facepile and People & Share popover** (D47): a borderless, quiet button carrying
  overlapping 20px circles in each connected person's `--peer-*` colour, up to three then "+N"
  on desktop and up to two then "+N" under 640px, visible at every width (with subtle `--hover`
  fill on hover/open, crisp `:focus-visible` ring, `aria-haspopup="dialog"`, `aria-expanded`,
  and accessible name `"People and sharing, N online"`). Pressing ⌘⇧C (Ctrl+Shift+C off Mac)
  while the popover is closed shows a brief quiet `"Link copied"` chip beside the facepile.
  Clicking or activating the facepile opens the **People & Share popover** anchored cleanly
  below it (clamped inside 390px viewports and clear of the 360px right side panel on desktop;
  Escape and click-outside dismiss and restore focus to the facepile):
  - **Here now:** real connected collaborators from awareness (coloured avatar, name, `"You"`
    badge on your own row, live `editing` / `idle` status, plus `"jot AI · writing"` in violet
    while Ask AI runs). When solo, quiet copy reads `"Just you. Share the link to edit
together."` Clicking any remote collaborator row with an active live caret smoothly scrolls
    their caret into view (respecting reduced motion), reveals their caret label, and closes
    the popover; rows without an active caret stay non-interactive.
  - **Share & backup actions** (below a hairline): **Copy live link** (primary row with
    ⌘⇧C / Ctrl+Shift+C hint, flips to `✓ Link copied`, subtext `"Anyone with the link can edit
· kept 90 days"`), **Copy snapshot link** (`"Permanent, read-only link"`, falling back
    cleanly to downloading a `.jot` file when over 16 KB or compression is unavailable), and
    **Export `.jot`** (`"Download portable backup"`).
  - **Footer:** quiet real note size and cap room (e.g. `1.4 KB of 2 MB`, tinted `--warn` or
    `--bad` near or at cap).
- **The dock,** one calm floating row centred at the bottom (D44): **Aa**, the icon-only
  **Suggesting pen**, the **side panel** toggle (speech bubble), the icon-only **✦** (Ask AI),
  the transient **Blame** chip while blame shows, and **⋯**. Aa and Ask AI are disabled while the
  note is read only or the page suggests.
  - **The Suggesting pen** (D39, D44) is icon-only at every width: a pen when Editing, or
    pressed (`aria-pressed`) in `--accent` on `--select` with a plus on the pen while
    Suggesting, so the state never relies on colour alone. A compact accent numeric badge sits
    on its top right corner while pending suggestions exist, and hovering or keyboard focus
    shows a dark tooltip naming Suggesting and its shortcut (⌘⌥S / Ctrl+Alt+S).
  - **The side panel toggle** (D44, D45) sits right beside the Suggesting pen as a speech-bubble
    icon labelled `"Comments, Suggestions, and AI"` (tooltip `"Comments, Suggestions, and AI"`,
    or `"Hide panel"` while open) and opens and closes the right side panel (`aria-expanded`),
    showing a compact numeric badge counting open comments plus pending suggestions (`--accent`,
    turning `--ai` while Ask AI runs) or a small violet dot when Ask AI runs with zero open
    items.
  - **Ask AI (`✦`, D21, D26, D44)** is an icon-only sparkle button in the dock's neutral ink at
    rest (no "AI" text label; turning `--ai` on `--ai-tint` while running) with a tooltip naming
    Ask AI and its shortcut (⌘J / Ctrl+J). Clicking `✦` or pressing ⌘J
    morphs the dock inline into a single-line prompt input (the pill background animates its
    width while controls sit at their final coordinates; instant under reduced motion), hiding
    the other dock buttons; Escape or a press outside collapses back. Target blocks carry
    `--ai-tint` (`::highlight(jot-ai-target)`) while open or running. No card shows while
    idle: a card rises cleanly above the morphed dock only when Ask AI needs download consent
    ("Ask AI needs a 300 MB model on this device (Qwen2.5 0.5B). Download it?", with a muted
    mobile-data note on phones, dark Download button taking focus, quiet Not now and "Or pick
    another in ⋯ → AI model"), shows download or load progress with a violet meter or thinking
    status, reports an error or target refusal (a table or a block holding suggestions), or
    explains why no model can run on this device (without rendering an input). Closing the
    morphed dock while a request runs leaves a slim live progress card with Stop above the
    collapsed dock; while running inside the morphed dock, Ask turns into Stop in place. jot AI
    is "jot AI" in violet (`--peer-2`) on its caret, in blame and in Note info.
  - **Aa** opens block types (Text, Heading 1 to 3, Bulleted, Numbered and Todo lists,
    Quote, Code, each with its markdown shortcut as a hint) and a row of inline formats
    (bold, italic, underline, strikethrough, inline code, link). Pointer presses keep the
    editor's focus and selection.
  - **⋯** opens Show blame (a switch), Replay demo (only in an example's own tab), Note
    info (with the size), AI model (with the model Ask AI uses, "Small"), Offline edits
    (with a count, while there are any), Local copies (with "2 notes", or "None"), Work
    offline (a switch), then a separator and Copy link (⌘⇧C), Copy snapshot link, Export `.jot`
    and Import `.jot`, then a separator and New note and Dark theme (a switch). When a note is
    too large for a 16,000-character snapshot URL (or the browser lacks `CompressionStream`), a
    notice rises above the dock with a one-click **Download `.jot` file instead** button (D46).
  - **Local copies** (D38) opens in the menu's place like Note info: "Local copies", a line
    on what is kept and for how long (90 days), "2 notes have unsynced edits on this
    device.", while there are any a warning in `--bad` ("Clearing removes them from this
    device. Unsynced edits are lost, unless a tab still open sends them."), and one quiet
    destructive button, Clear local copies, on a `--bad` tint; then "Local copies cleared."
    It is absent where this browser keeps nothing.
  - **Copy your version** sits in a banner wherever it holds the only copy of words the
    note doesn't have: the full banner after an edit that didn't fit, and the banner of
    offline edits that couldn't be saved anywhere. It is set like the banner's links, and
    says "Copied" once the clipboard has them; those banners have no Dismiss.
  - **Note info:** the Yjs size as "238 KB of 2 MB" with a meter, "Here now" (colour, name,
    editing or idle), and "Kept until <date> · 90 days after the last visit".
  - **AI model** (D26) opens in the menu's place like Note info (and inline inside the side
    panel's AI tab): "AI model", a muted line ("Ask AI's model runs on this device, so your
    text never leaves it."), then a row per model: a violet radio, the name ("Small · default
    here") with its state on the right ("Ready" and "Downloaded" in `--ok`, "Needs download",
    "Partly downloaded", "Not supported on this device", or "Downloading 42%", announced
    politely), then two muted lines, the model and its download ("Qwen2.5 0.5B · 300 MB") and
    where it runs ("In the browser, best on phones"). A downloaded or partly downloaded WebLLM
    model has a quiet Delete, labelled with the model's name. Rows that can't run here are
    muted and disabled.
  - Menus open above the dock, move with the arrow keys and close on Escape or a press
    outside.
- **The right side panel** (D44): on desktop (`>= 960px`), a 360px rail
  (`aria-label="Comments, Suggestions, and AI"`) docked beside the note with a left hairline;
  the page column, top bar, dock, notices and review cards shift left so the editor stays usable
  and blame's margin is never overlapped (blame names hide cleanly if a narrow desktop window
  leaves too little left margin). Under 960px (phones included), it opens as a modal bottom
  sheet over a scrim with the same accessible name, a handle, close button (`"Close panel"`),
  Escape dismissal, focus trap, inert background, and focus restoration to the dock button.
  Three tabs (`Comments · Suggestions · AI`):
  - **Comments** (D45): `Open` / `Resolved` filter toggle with counts; a focused new-comment
    composer with the quoted snippet when triggered from a text selection (floating Comment
    button, `⌘⌥M` / `Ctrl+Alt+M`, or `⌘K` → Add comment); document-ordered thread cards showing
    the quoted snippet (clickable to scroll and highlight the anchor in the editor, or a quiet
    "Original text removed" label when orphaned), author avatars and names (unforgeable "You"),
    relative times, inline reply box, idempotent `+1` toggle pill with count, and `Resolve` /
    `Reopen`; and a clean empty state ("Select text to comment"). Open comment anchors in the
    editor carry `--comment-bg` (deeper `--comment-bg-overlap` when overlapping,
    `--comment-bg-active` when focused via `::highlight(jot-comment-active)`); resolved threads
    hide their highlight through `MarkStateExtension.isMarkIDShown` while keeping their anchor
    ids.
  - **Suggestions:** pending suggestions in document order (author colour dot and name
    preserving the unforgeable "You" rule, relative time, diff summary, click to scroll and
    focus the suggestion in the note, per-item Accept and Reject through the D39 room-ordered
    controller, confirmed Accept all and Reject all when multiple exist); an empty state with
    a button to switch into Suggesting mode when none wait; and a **Decided** section shown
    once real room-committed decisions arrive during this session, displaying the verdict,
    summary when known, relative time and real room `decision_seq` number (`#N`).
  - **AI:** active model summary with an inline Change toggle reusing the live model picker,
    download consent, live progress and Stop when running, error or unavailable explanation
    when relevant, and a quick Ask AI trigger (`⌘J` / `Ctrl+J`). No footer and no placeholder
    items.
- **Suggestions** (D39): inserted text in `--suggest-ins`, underlined, on its tint;
  deleted text in `--suggest-del`, struck through, on its tint; a replacement shows both,
  deletion first. Never colour alone: in forced colours the underline and line-through stay,
  and screen readers hear "suggested deletion by Ana" at the text and a start and end cue.
  - **The review card**, for the suggestion at the caret (or the pointer): a 320px card on
    `--bg` with the menus' border and soft shadow, rising in like the dock's popovers. A
    line per suggestion: the author's colour dot, "**Ana** suggested a replacement · 5 min
    ago" in `--muted`, the change ("~~Q3~~ → Q4", up to three lines), then the dark Accept
    (✓) and quiet Reject (✗) buttons, each named for its suggestion
    (`Accept Ana's suggested replacement: "Q4"`). Up to three suggestions at one place are
    stacked with hairlines. It never hides the lines after the suggestion: it sits beside
    the text in the right margin when there is room (narrower down to 240px), under the line
    only when nothing follows and the dock leaves room, otherwise above the line, between
    the top bar and the dock; at the very top of a phone's window, with text below, it goes
    over the text and lets presses through but for its buttons. It moves with the text as
    anyone edits.
  - **Notices** (a refused edit, a decision, one that lost to another person's): a dark pill
    above the dock in `--btn`, for four seconds, in one status region that stays mounted.
- **Blame** (D19), drawn over the page without changing it:
  - a 2px underline in each author's `--peer-*` colour (the CSS Custom Highlight API);
  - in the margin, a 3px bar per run of lines with the same main author, and their name
    at the top of the run, right aligned beside the bar. Under 900px the names go and the
    bars stay; under 640px the bars sit in the column's padding;
  - "Blame" and up to four colour dots on `--select`, in the dock; it opens the legend:
    a row per person (dot, name, share), "Click a name to focus" and "Hide blame". A
    focused person keeps full colour and everyone else fades;
  - hovering attributed text shows a small card: the name in bold, then "wrote this ·
    last active 5 min ago", and for AI "· asked by <name>";
  - the person in this browser is "You". Two people with one colour are kept apart: the
    smaller share takes the next free colour.
- **The example note** (D20) is the editor page with one addition: a slim banner above the
  title, "**Example note** · Ana and jot AI are demos in your browser", with two quiet
  buttons, Copy link and Start blank. It is a bordered, softly shadowed pill as wide as its
  content, wrapping on a phone. The demo collaborators are "Ana (demo)" in orange
  (`--peer-1`) and "jot AI (demo)" in violet (`--peer-2`): their carets, avatars, blame
  bars and underlines use those colours. Their edits are content, not motion: under
  reduced motion the whole demo lands at once.
- A new note shows the placeholder "Untitled" and "Start writing. Anyone with this link can
  edit." ⌘K opens a command menu that performs actions.
- Read only and "This note is full" are banners that stay in view; "This note is almost
  full" is a quiet line.
- Remote carets carry the collaborator's name, which fades to the bare caret after three
  seconds without movement.

## Landing page

`src/client/landing/`, styled with StyleX beside each component (tokens only; shared section
styles in `section.styles.ts`, relational markers in `markers.stylex.ts`). Content stops at
1040px with 40px gutters (20px under 760px); there are no boxed card grids.

- **Top bar:** the "jot" wordmark with a blinking violet caret, then Docs and GitHub.
- **Hero, left:** the chip "Live · Lexical + Yjs 14 playground" with a static green dot; the
  headline "Just start typing." with a hand-drawn violet underline under "typing."; the
  lede; "Start a new note" with its `⌘↵` (or `Ctrl ↵`) hint and "See the example" with a
  sparkle; under them, the paste field as one quiet line.
- **Read-only snapshot viewer (`/s#...`, D46):** the same centred 680px page and typography,
  with a quiet `Snapshot · read-only` pill (formatted size in its tooltip) and a primary dark
  **Edit a copy** button top right. The calm bottom dock carries the side panel toggle
  (labelled `"Comments and Suggestions"`, with `Comments` and `Suggestions` tabs only, read-only
  with writes disabled), the transient Blame
  chip when blame shows, and `⋯` (Show blame, Copy snapshot link, Export `.jot`, New note, Dark
  theme). Invalid, empty, corrupt, unsupported, or oversized fragments render a centred error
  state matching the 404 page with **Start a new note** and **Go to jot**.
- **Hero, right: the fan.** Three interactive notes of one size, back to front: the `.jot`
  import card (`Import · .jot`, "Open a .jot file", click to choose or drop a `.jot` backup
  with an accent drop highlight and inline `role="alert"` error on invalid files; D46), the
  example ("Example · live", which types on its own with avatars and named carets), and a new
  note ("its own link", "Untitled" with a caret, "Press any key to start"). A soft glow in the
  three author colours drifts behind them. The fan sways at rest, spreads on hover, and
  hovering or focusing any card lifts it and shows "Open ↗" (hovering either flanking card
  tilts the centre `New note` card away from it).
- **"Your recent notes"** (D30), only when this browser has opened notes: the violet
  eyebrow, then rows of 60px separated by hairlines, as the questions are, in two columns
  (one under 760px), filled down the first column first, marked up as a list. A row is the
  note's title in semibold, the start of its text in `--muted` under it (both cut with an
  ellipsis), and when it was last opened on the right ("12 min ago", "Yesterday", "Oct 2";
  "Example · 3 h ago" for the example), refreshed every minute while the page is visible.
  Hovering a row underlines its title and swaps the time for a round remove button; keyboard
  focus inside the row does the same, and on touch screens the button is always there beside
  the time, with 38px of taps around its 26px circle. Six rows show; a foot line says "Only
  in this browser", with Show all and the count ("Show all 8", when there are more) and
  Clear all, which turns the line into "Clear all 8 recent notes?" with Clear in `--bad` and
  Cancel. The focus follows each step: Clear when asked, Clear all again on Cancel or
  Escape, the hero's "Start a new note" after Clear or when the last note is removed, the
  first new row after Show all, and the next row (or the previous one) after a removal. The
  section's height is fixed by the rows it shows: `index.html` puts `data-recent` and the
  row counts on `<html>` before the first paint, and one global rule hides the slot without
  them, so a prerendered page and the first client paint lay out the same and an empty list
  leaves the page as it was.
- **"Try it in two windows":** two mini browser windows play the flow (a note starts, its
  link pill slides across, the second window opens it, both type with each other's carets)
  over a three-step line that fills as it plays.
- **"The engine, made visible":** four tabs (Live cursors, Blame, Offline, then merge, AI as
  a collaborator) beside one big illustrative note on a grey band that bleeds to the
  window's edge, with a state pill. The tabs advance every 3 s with a progress line;
  choosing one stops them.
- **"For Lexical developers":** links to four docs pages, "Read the docs →", and the dark
  quick-start code block.
- **"Questions":** four, separated by hairlines.
- **The ending:** "Try it, then see how it works." with "Start a new note" and "Read the
  docs →", no box; then the footer (jot and the licence, Product, Learn, Built on).

The copy is a playground's, never a hosted service's: no sign-up or retention reassurance.

## Docs

`src/client/docs/`, styled with StyleX in each component's file (tokens only). The prose
elements are small components in `ui.tsx` (`P`, `H2`, `Ul`, `Li`, `B`, `C` for inline code),
so a page's JSX carries its look. The base tokens, light and dark, plus the `docs` set,
whose dark values sit in `globals.css` on the docs root (`data-scope="docs"`), so they apply
before the first paint of a prerendered page (D31): the people's tints for the home's hero
and the diagram (`--docs-tint-*`), the inspector's highlight (`--docs-hl`), callouts
(`--docs-callout-*`, `--docs-warn-*`) and light code blocks (`--docs-code-*`). The pages and
the diagram are marked with the peer colours of you, Ana and jot AI (`tint.ts`). One plain
rule is left in `docs.css`: the classless `<code>` Lexical wraps inline code in, inside the
inspector.

- **Header:** "jot docs", then Guides, API (`@lexical/y`'s README at the pinned Lexical
  commit) and GitHub. Under 860px the nav folds behind a Pages button.
- **Nav:** a left column grouped Start, Concepts, Features and Server, each page marked
  with a person's colour; the current page has the hover fill.
- **Pages:** a 720px column (prose capped near 68 characters), a breadcrumb, the title,
  then short sections around one snippet each. Previous and Next close every page.
- **Code blocks:** the file name (linked to the source on GitHub) and a Copy button over
  the code, keywords and strings tinted.
- **The inspector:** the editor on the left, the `lexical-y` rows on the right in mono
  (stacked under 1080px). The active line and its row share a violet tint; the pointer or
  the caret, whichever moved last, picks it.
- **The relay diagram** is boxes and arrows in HTML, a row on desktop and a column on a
  phone, so its text never shrinks.
- No motion: hover fills change at once.

## Motion

Animations use transform and opacity only, and `prefers-reduced-motion` turns every one of
them off and shows the final state.

- **The editor** moves only on state change: the pill label, the avatars and the transient
  `"Link copied"` chip fade in; the People & Share popover drops in cleanly while the dock's
  popovers and the ⌘K menu rise in over 180 to 220ms with `cubic-bezier(0.2, 0, 0, 1)`; switches
  slide; the size meter scales; carets glide between positions; blame's margin and chip fade in,
  and focus fades the others. Nothing loops.
- **The landing page** has slow, continuous motion on the hero: the fan's sway (7 s), the
  drifting glow (20 s), the blinking carets and the example typing. The underline wipes in
  once. Below the hero, the two windows loop every 7.6 s and the tabs advance every 3 s.
  The hero's loops and the two windows hold still while off screen or in a hidden tab.
  Under reduced motion the example shows its finished text, the windows their last step,
  and the tabs stay put.
- **Opening a note** from the landing page loads the editor chunk first, then runs a view
  transition: the clicked card (the New note card for "Start a new note" and the keys, the
  example card for the example, a recent note's row) grows from where it sits into the note
  page in 450ms with `cubic-bezier(0.2, 0, 0, 1)`, straightening and losing its rounded
  corners on the way. Both pictures fill the growing sheet, on the page colour (cover,
  anchored top centre), and cross-fade in its first 20%, while it is still near card size,
  so the scaled-up card never shows through the page; the rest of the landing page fades out
  in 300ms. Under reduced motion it is a 150ms cross-fade.
- Hover and focus states (links, the paste line, the tabs) change at once, without a
  colour transition.
