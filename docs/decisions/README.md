# jot: Decision Register

The complete, ordered list of decisions that shape jot. If something isn't decided, it is
listed here with its status.

A `DECIDED` row is not re-litigated unless new evidence appears. A new consequential
decision gets a row here and its own file in the same commit.

## Status legend

| Status       | Meaning                                                                  |
| ------------ | ------------------------------------------------------------------------ |
| `DECIDED`    | Ratified. A decision file exists. Do not re-open without new evidence.   |
| `PROPOSED`   | Recommendation on the table, awaiting the owner's ratification.          |
| `OPEN`       | Genuinely undecided; needs research or the owner's call.                 |
| `DEFERRED`   | Deliberately not decided until something forces it.                      |
| `SUPERSEDED` | Replaced by a later decision, named in its file. Kept for its reasoning. |

## Blast radius

How expensive is this to get wrong?

| Radius   | Meaning                                                           |
| -------- | ----------------------------------------------------------------- |
| **HIGH** | Expensive to reverse: data migrations or a rewrite. Get it right. |
| **MED**  | Annoying to reverse: a refactor. Choose carefully, don't agonise. |
| **LOW**  | Cheap to reverse. Pick a sane default and move on.                |

---

## Tier 1: hard to reverse

| ID                                                   | Decision                                                          | Radius | Status     |
| ---------------------------------------------------- | ----------------------------------------------------------------- | ------ | ---------- |
| [D01](D01-workers-sqlite-durable-object-per-note.md) | Workers + one SQLite Durable Object per note, Hibernation API     | HIGH   | `DECIDED`  |
| [D02](D02-the-link-is-the-key.md)                    | The link is the key; 128-bit ids; no fixed ids                    | HIGH   | `DECIDED`  |
| [D03](D03-yjs-14-relay-in-y-y.md)                    | Yjs 14 relay in `@y/y`, not yrs                                   | HIGH   | `DECIDED`  |
| [D05](D05-two-megabyte-cap.md)                       | 2 MB cap (Cloudflare's row limit), warn at 1.6 MB, compaction     | HIGH   | `DECIDED`  |
| [D36](D36-layout-4-migrated-on-first-open.md)        | Notes move to `@lexical/y` layout 4, migrated on their first open | HIGH   | `PROPOSED` |

## Tier 2: moderate

| ID                                                      | Decision                                                                                | Radius | Status     |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------ | ---------- |
| [D04](D04-lexical-from-pkg-pr-new.md)                   | Lexical from one pinned build (npm version or pkg.pr.new); single copy; bump script     | MED    | `DECIDED`  |
| [D06](D06-ninety-day-expiry.md)                         | 90-day expiry without visits                                                            | MED    | `DECIDED`  |
| [D08](D08-pr-workflow.md)                               | PR workflow: protected main, required checks, squash merge                              | MED    | `DECIDED`  |
| [D10](D10-ci-gates-workers-builds-deploys.md)           | GitHub CI gates merges; Cloudflare Workers Builds deploys                               | MED    | `DECIDED`  |
| [D23](D23-new-notes-are-shared-at-once.md)              | A new note is shared from its first moment; `/new` opens a fresh link                   | MED    | `DECIDED`  |
| [D19](D19-blame-from-yjs-attributions.md)               | Blame from Yjs 14 attributions in the browser, with a people registry                   | MED    | `DECIDED`  |
| [D20](D20-example-note-with-in-tab-peers.md)            | The example is a real shared note, edited by in-tab Yjs peers                           | MED    | `DECIDED`  |
| [D21](D21-ask-ai-with-an-on-device-model.md)            | Ask AI runs an on-device model; jot AI writes as an in-tab peer                         | MED    | `DECIDED`  |
| [D26](D26-three-on-device-models.md)                    | Ask AI's models: Chrome's built-in, Small and Larger WebLLM; a setting                  | LOW    | `DECIDED`  |
| [D27](D27-visual-regression-in-the-playwright-image.md) | Screenshots of every screen and state, baselines from the Playwright image              | LOW    | `DECIDED`  |
| [D28](D28-styles-in-stylex.md)                          | Styles in StyleX, each page's CSS in its own chunk; a small global stylesheet           | LOW    | `DECIDED`  |
| [D12](D12-presence-through-awareness.md)                | Presence: names, colours and carets through awareness                                   | LOW    | `DECIDED`  |
| [D14](D14-lexical-without-lexical-react.md)             | The editor is built with the extension API, without `@lexical/react`                    | LOW    | `DECIDED`  |
| [D07](D07-design-direction.md)                          | Design: editor direction A, the fan landing page, Geist                                 | LOW    | `DECIDED`  |
| [D09](D09-docs-are-rewritten.md)                        | Docs are rewritten, never amended                                                       | LOW    | `DECIDED`  |
| [D11](D11-workers-tests-on-vitest-plugin.md)            | Durable Object tests on `@cloudflare/vitest-plugin`                                     | LOW    | `DECIDED`  |
| [D15](D15-no-public-note.md)                            | No public note: abuse on a personal domain, and anyone can fill it                      | LOW    | `DECIDED`  |
| [D17](D17-notes-out-of-search-engines.md)               | Notes, the API and new-note links are kept out of search engines                        | LOW    | `DECIDED`  |
| [D22](D22-docs-in-the-app.md)                           | Docs at `/docs` in the app; every snippet a compiling file, by `?raw`                   | LOW    | `DECIDED`  |
| [D24](D24-previews-on-workers-dev.md)                   | Branch Previews on rovira.workers.dev, noindex, own Durable Objects                     | LOW    | `DECIDED`  |
| [D29](D29-one-app-schema-version.md)                    | One app schema version for every note, raised when older jot can't keep it              | MED    | `DECIDED`  |
| [D30](D30-recent-notes-in-the-browser.md)               | Recently opened notes in localStorage, on the landing page; pruned at 90 days           | LOW    | `DECIDED`  |
| [D31](D31-prerender-the-public-pages.md)                | Prerender the public pages with jot's own router; real 404s; no framework               | MED    | `DECIDED`  |
| [D32](D32-sitemap-robots-and-llms-txt.md)               | A sitemap, robots.txt and llms.txt, built from the route data as static files           | LOW    | `DECIDED`  |
| [D33](D33-first-paint-priority-and-caching.md)          | The app's script at low priority; hashed assets cached for a year                       | LOW    | `DECIDED`  |
| [D34](D34-generation-fence-and-offline-edits.md)        | A generation fence per note; offline edits it cannot take wait under Offline edits      | MED    | `PROPOSED` |
| [D35](D35-code-highlighting-with-prism-on-demand.md)    | Code highlighting with Prism, in a chunk fetched with a note's first code block         | LOW    | `PROPOSED` |
| [D37](D37-saved-means-acknowledged.md)                  | "Saved" means the relay acknowledged it; leaving asks only where nothing is kept        | LOW    | `PROPOSED` |
| [D38](D38-local-edits-on-this-device.md)                | Local edits: every edit the server hasn't taken is kept on this device; 90 days         | MED    | `DECIDED`  |
| [D39](D39-suggestions-ordered-by-the-room.md)           | Suggestions on `@lexical/mark`; authors in the note; decisions in room order            | MED    | `PROPOSED` |
| [D40](D40-older-tabs-fenced-by-schema-2.md)             | Older tabs open notes with suggestions read only, through schema version 2              | MED    | `PROPOSED` |
| [D41](D41-readers-read-the-accepted-view.md)            | Readers outside the editor read the accepted view or the preview                        | LOW    | `PROPOSED` |
| [D42](D42-fresh-copy-rewrites-run-ends.md)              | The fresh copy rewrites paired-run ends to its own ids; refuses a missing opener        | LOW    | `PROPOSED` |
| [D43](D43-layout-4-is-the-floor.md)                     | Layout 4 is the floor, as in Artifacts; a note that can't be migrated to it is refused  | MED    | `DECIDED`  |
| [D44](D44-calmer-dock-and-side-panel.md)                | Calmer dock, top bar with faces inside Share, inline morph Ask AI, and real side panel  | LOW    | `DECIDED`  |
| [D45](D45-comments-in-a-yjs-root.md)                    | Comment anchors on `@lexical/mark`, threads in `jot-comments`, and storage boundary     | MED    | `DECIDED`  |
| [D46](D46-portable-jot-snapshots-and-import.md)         | Portable `JOT1` `.jot` export/import, `/s#...` read-only snapshots, landing import card | MED    | `DECIDED`  |
| [D47](D47-facepile-popover-top-bar.md)                  | Bare top-right facepile and People & Share popover with caret jump and backup actions   | LOW    | `DECIDED`  |
| [D48](D48-analytics-from-the-build.md)                  | Cloudflare Web Analytics, loaded by the build on jot.rovira.sh only                     | LOW    | `DECIDED`  |
| [D49](D49-blocks-in-list-items.md)                      | A list item can hold several blocks; only notes that use it close to older tabs         | MED    | `PROPOSED` |

## Superseded

| ID                                              | Decision                                                              | Superseded by |
| ----------------------------------------------- | --------------------------------------------------------------------- | ------------- |
| [D13](D13-offline-edits-in-memory.md)           | Offline edits stay in memory until a Yjs 14 IndexedDB provider exists | D38           |
| [D18](D18-local-drafts.md)                      | An unshared note lives only in this browser; Share gives it a link    | D23           |
| [D25](D25-older-layout-notes-stay-read-only.md) | Notes in an older `@lexical/y` layout stay read only; no conversion   | D43           |

## Tier 3: open, or deferred until something forces it

| ID                         | Decision                                      | Status     | Forced by        |
| -------------------------- | --------------------------------------------- | ---------- | ---------------- |
| [D16](D16-abuse-limits.md) | Abuse limits: rate limits and connection caps | `DEFERRED` | traffic or abuse |
