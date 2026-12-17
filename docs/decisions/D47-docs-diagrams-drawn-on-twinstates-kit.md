# D47: Docs diagrams are drawn by hand on Twinstate's kit, from the docs' tokens, with a phone layout

Status: `DECIDED` (2026-12-16)

## Context

The docs had one diagram, the relay's, written as HTML boxes and `→` glyphs in its page's
JSX. That shape can't nest areas, bend an arrow, label an edge so a screen reader hears it, or
draw a store, and every new diagram would be another one-off in a page file. Its edge labels
were `aria-hidden`, so they were missing from the page's Markdown copy (D32) too.

Twinstate (zurfyx/twinstate) draws its docs diagrams with a small kit,
`scripts/diagrams/draw.js`: one module per diagram, placed by hand in pixels with six shapes
(group, box, store, pill, arrow, line), drawn in three layers (areas and boxes, then edges,
then group titles and edge labels on a halo), with a check that throws when text may not fit
its shape, and a title and description that become the drawing's accessible name and its
`<desc>`.

Twinstate's docs build around the kit is Astro over Markdown, with the drawings committed as
light and dark SVG files for GitHub. D22 (pages are TSX in the app, with snippets that
compile) and D31 (the public pages are prerendered by jot's own router, no framework) rule
that part out, and the prerender and its hydration and no-jump tests are what keep the docs'
first paint right. Jot's docs are read on jot.rovira.sh, not on GitHub.

## Decision

- **The kit is Twinstate's, ported** to `src/client/docs/diagrams/draw.ts`: the same six
  shapes and options, the same three layers, the same halo under labels, the same fit check
  (0.56em a glyph, the widest fallback sans-serif's average). It returns the drawing as data,
  and `Diagram.tsx` renders it as React SVG, prerendered with the page (D31).
- **One module per diagram**, `src/client/docs/diagrams/<name>.ts`: a name, a title, a
  description in sentences, and its layouts. `index.ts` lists them for the tests.
- **Two layouts.** `wide`, exactly 720px, for the docs' column, and `narrow`, at most 350px,
  for a 390px phone's and any column narrower than 720px (a window under about 1100px, beside
  the nav). Both are in the page, and a container query on the figure shows one, so the first
  paint is right without a script. Twinstate scales its 700px drawings into a phone's column, which puts
  12px text near 6px; jot keeps text at its size (docs/design.md).
- **Tokens, not palettes.** Fills and strokes are the docs' tokens (`--bg`, `--rule-strong`,
  `--accent`, `--docs-callout-bg`, the people's `--docs-tint-*`, and two new ones,
  `--docs-diagram-group` and `--docs-diagram-edge`), so dark mode is the token set's dark
  values and the kit has no colours of its own (D28). A box can carry a person's tint and
  dot (you, Ana, jot AI), as the nav does.
- **Accessibility as Twinstate's inline drawings:** `role="img"`, the title as
  `aria-label`, `aria-describedby` naming the `<desc>`, no `<title>` (a tooltip over the whole
  drawing). The hidden layout is `display: none`, so assistive technology meets one.
- **The Markdown copy** writes a diagram as its title and description, once for both layouts
  (`scripts/markdown.ts`).
- **Checked in Vitest** (`diagrams.test.ts`): unique names; every layout within its width,
  with no text past its shape and no shape past the drawing's edge; both layouts render as
  images named and described as declared, each arrow on its own drawing's head; the
  renderer's text sizes are the ones the fit check measures. The visual baselines (D27)
  already shoot every docs page in light and dark at 1440 and 390px.
- **Not taken from Twinstate:** the Astro and Markdown pipeline (D22, D31), the committed
  light and dark files and their drift check (nothing of jot's reads them), and the hex
  palettes (D28).

## Why

- A diagram becomes data a test can check, as a snippet became code a compiler checks
  (D22): text that won't fit, or a box past the edge, fails CI instead of shipping.
- One kit and one look with Twinstate's docs, from the same shapes and rules.
- Tokens keep a diagram in step with the theme, and a phone layout keeps it readable.

## Consequences

- A diagram's coordinates are placed by hand, twice. A narrow layout is extra work, but it is
  the only way to keep the text at its size on a phone.
- Changing the kit's look re-takes the baselines of every page with a diagram.
