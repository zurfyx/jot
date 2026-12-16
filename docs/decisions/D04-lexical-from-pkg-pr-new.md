# D04: Lexical from one pinned build; single-copy rule; bump script

Status: `DECIDED`

## Context

Lexical must be a single copy per app: two copies of `lexical` break node identity and
editor state. meta/lexical publishes every commit on `main` and every PR commit to
pkg.pr.new, and a nightly of `main` to npm. `@lexical/y`'s first npm release (`0.54.0`)
and the `0.54.1-nightly.20261203.0` nightly were cut before `meta/lexical#10038` and
`meta/lexical#10039` landed, so jot pins `main` on pkg.pr.new until a release or nightly
includes them.

## Decision

- Every `lexical` and `@lexical/*` dependency comes from **one build**: an exact npm
  version (a release, or a nightly such as `0.54.1-nightly.20261203.0`), or one commit's
  pkg.pr.new build by its full-sha URL (`https://pkg.pr.new/meta/lexical/<package>@<sha>`),
  for a `main` commit (`<version>-main.g<sha>`) or a pull request. Use the long form
  (`pkg.pr.new/meta/lexical/<package>@<sha>`): the short form (`pkg.pr.new/<package>@<sha>`)
  does not resolve every package, and the packages name each other by the long form.
  Currently `main` at `31d0214` (`0.54.1-main.g31d0214`), which stores root NodeState as
  `s:<key>` attributes on the root type (meta/lexical#10087; jot sets no root NodeState, so
  it stores nothing new for jot) and carries the experimental Suggesting mode in
  `@lexical/mark` (D39, meta/lexical#10080): the whole `@lexical/y` stack
  at layout 4 (NodeState on text as paired runs, with the frozen `3to4` step; D36) with its
  load-repair and composition-hold fixes; the required choices of meta/lexical#9925 (a
  binding reports every status with its cause, a headless reader takes `onWarn`, a migration
  says what becomes of material it splits out); `@lexical/y/offline` with replay and
  leftovers (#9899, #9924); the concurrent-tab capture deduplication fix (meta/lexical#10038,
  J-008); the IME composition preservation fix across remote deletion and re-tokenization
  (meta/lexical#10039, J-010); and the markdown shortcut fixes (meta/lexical#9868; the quote
  shortcut's bare `>` from #9913).
- `@lexical/eslint-plugin` comes from the same build, for its `@lexical/y-collab-status`
  rule only: a `YCollabExtension` configured without `onYStatus` compiles (an extension's
  config is partial) and throws when the editor is built.
- `overrides` in `pnpm-workspace.yaml` rewrite every `@lexical/*` package (direct or
  transitive) to the same full-sha build: pkg.pr.new packages name their own Lexical
  dependencies by 7-character URL, so the overrides are what collapse every transitive entry
  into one resolution per package. pnpm 11+ reads settings there, not from `package.json`;
  the file has no `packages:` list, so this is still a single package.
  `blockExoticSubdeps: false` lets pkg.pr.new packages depend on each other by URL.
- `scripts/bump-lexical.mjs <pr-or-sha>` (or `<version> <sha>`) resolves a PR to its head commit and checks
  pkg.pr.new serves it, or checks npm has the version, and rewrites every Lexical entry in
  both files. A version names the commit it was built from (`<version> <sha>`), kept as
  `lexicalCommit` in `package.json`, so the docs link `@lexical/y`'s source at that commit.
  Then `pnpm install` and `pnpm why lexical` (one version).

## Consequences

- A nightly is a moving name only by date: the exact version never changes, so a build is
  reproducible from the lockfile.
- A pkg.pr.new pin depends on pkg.pr.new staying up and keeping old commits.
