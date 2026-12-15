import * as stylex from '@stylexjs/stylex';

import { colors, docs } from '../../theme/tokens.stylex';
import { Code } from '../Code';
import { DOCS_PAGES, docsPath } from '../pages';
import { LEXICAL_Y_README, LEXICAL_Y_SOURCE, REPO_URL, SNIPPETS } from '../sources';
import { TINT } from '../tint';
import {
  C,
  Callout,
  DocLink,
  followLink,
  H1,
  H2,
  Li,
  P,
  PageHeader,
  prose,
  Source,
  SourceLink,
  Ul,
} from '../ui';

const TOPICS = ['quick-start', 'content-in-yjs', 'blame', 'offline', 'relay', 'ai'];
const GLYPHS: Record<string, string> = {
  'quick-start': '1',
  'content-in-yjs': 'Y',
  blame: 'B',
  offline: '⇄',
  relay: '☁',
  ai: '✦',
};

export function Welcome() {
  return (
    <>
      <header {...stylex.props(styles.hero)}>
        <P>jot docs</P>
        <H1>Learn collaborative Lexical</H1>
        <P xstyle={styles.heroLast}>
          jot is a small, real app on <C>@lexical/y</C>, Lexical's collaboration binding for Yjs 14.
          These pages show the few pieces of code that matter, with links to{' '}
          <a href={REPO_URL}>the source on GitHub</a> and to{' '}
          <a href={LEXICAL_Y_README}>
            <C>@lexical/y</C>'s README
          </a>{' '}
          for the full API.
        </P>
      </header>
      <ul {...stylex.props(prose.list, styles.topics)}>
        {TOPICS.map((slug) => {
          const page = DOCS_PAGES.find((candidate) => candidate.slug === slug);
          if (page === undefined) {
            return null;
          }
          const path = docsPath(slug);
          return (
            <li key={slug} {...stylex.props(prose.text, styles.topic)}>
              <a
                href={path}
                onClick={(event) => followLink(event, path)}
                {...stylex.props(styles.topicLink)}
              >
                <span aria-hidden="true" {...stylex.props(styles.glyph, TINT[page.tint])}>
                  {GLYPHS[slug]}
                </span>
                <span>
                  <b {...stylex.props(prose.b, styles.topicTitle)}>{page.title}</b>{' '}
                  {/* The space keeps title and blurb apart in text and in /docs.md (D32). */}
                  <span {...stylex.props(styles.topicBlurb)}>{page.blurb}</span>
                </span>
              </a>
            </li>
          );
        })}
      </ul>
      <H2>What jot is</H2>
      <P>
        A full-page note anyone with the link can edit at the same time. One Cloudflare Worker
        serves the app, and one Durable Object per note relays Yjs updates and stores the note. jot
        is a playground for the engine, so every feature is there to make it visible.
      </P>
      <P>
        Every snippet in these pages is a TypeScript file in the repo, type-checked with the app,
        and the excerpts of jot's own code are cut from the files themselves. When the code changes,
        the docs change with it.
      </P>
    </>
  );
}

export function QuickStart() {
  return (
    <>
      <PageHeader crumb="Start / Quick start" title="Quick start" />
      <P>
        Give the editor a Yjs document through <C>YCollabExtension</C>, connect the document to a
        provider, and initialize the binding after the provider's first sync. A server that fences
        its sessions, as jot's relay does, also wants a handshake before any sync message. This
        function opens a jot note in an editor of your own:
      </P>
      <Code source={SNIPPETS.quickStart} />
      <P>
        Its last five imports are small modules from jot's{' '}
        <SourceLink href={`${REPO_URL}/tree/main/src/shared`}>src/shared/</SourceLink>, the ones
        jot's own pages and relay share: the note id check, jot's node set, the message types, the
        schema version, and <C>handshakeParams</C>, which writes the handshake as the socket URL's
        query (below). Copy them, or write your own.
      </P>
      <P>
        Any Yjs 14 provider works with the binding. This one talks to jot's relay, which speaks the
        y-websocket protocol plus messages of its own (<DocLink slug="relay">the relay</DocLink>{' '}
        lists them). Every page gets the verdict on its session (type 65), first, and the note's
        stored size with whether an update was refused (type 64); jot's own pages also ask for the
        decisions' numbers and updates (type 67), which this one doesn't. A stock{' '}
        <C>@y/websocket</C> provider doesn't know those types: it misreads the rest of the frame and
        throws, so the snippet reads both. The room must be a jot note id, 22 base64url characters:
        the relay answers anything else with a 400, and the provider would retry forever.
      </P>
      <H2>The choices the binding asks for</H2>
      <P>
        The document comes from <C>createYDoc()</C>, which the binding requires, and{' '}
        <C>createYCollabConfig</C> requires every other choice an app must make:
      </P>
      <Ul>
        <Li>
          <C>schemaVersion</C>: your app's version of what it stores. Each client records it with
          its first write, and a client with a lower one opens the note read only instead of editing
          over content it can't keep. Raise it in the release that starts writing something older
          releases can't keep. jot records 2 (since suggestions), so an editor on its notes binds
          with jot's <C>SCHEMA_VERSION</C> and registers jot's node set.
        </Li>
        <Li>
          <C>layoutUpgrade</C>: what happens to a note stored in a layout older than the binding
          reads. <C>createYServerLayoutUpgrade()</C> when the server migrates it before serving it,
          as jot's relay does; <C>null</C> to leave such a note read only.
        </Li>
        <Li>
          <C>synced</C>: <C>false</C> while the provider has yet to sync, then{' '}
          <C>binding.initialize()</C>; <C>true</C> for a document that is already loaded.
        </Li>
        <Li>
          <C>onYStatus</C>: a handler for the binding's status, below.
        </Li>
      </Ul>
      <P>
        The handshake rides in the socket's URL, built by <C>collab.handshake(generation)</C>:{' '}
        <C>f</C>, its version (1); <C>g</C>, the generation the copy belongs to (empty until a sync
        with the note completes); <C>m</C>, 1 when the copy holds anything of its own; <C>lo</C> and{' '}
        <C>hi</C>, the layouts this release of the binding reads (4 and 4); <C>seed</C>, the layout
        its seed records (4); and <C>ft</C>, its features, when it has any. The binding counts only
        what it loaded or wrote as its own, so once the copy has synced the snippet marks it too, as
        jot's pages do: it holds the note as it was then. The relay admits the session; or says it
        is stale (the copy was made against a note that has moved on since: migrated, or created
        again after it expired), or that this release can't read the note. Without that mark, a copy
        that only read a note that then expired would be let in as a newcomer, and would write the
        old text into the new note. On either refusal the snippet freezes its editor; jot keeps such
        edits on the device and writes them back into the note (
        <DocLink slug="offline">Offline and merging</DocLink>).
      </P>
      <Callout title="Why wait for the first sync?">
        Initializing earlier would write an empty note on top of content you haven't received yet.
        After the sync, <C>initialize()</C> reads the note, or seeds an empty one. The seed's client
        id is derived from its content, so two people opening a new note at once write the same
        items, and the note gets one copy.
      </Callout>
      <P>
        <C>@lexical/y</C>'s README starts from a shorter setup, <C>yCollab</C>, which takes a
        migrating server for granted and calls the same step <C>collab.markSynced()</C>. jot uses{' '}
        <C>createYCollabConfig</C> and <C>binding.initialize()</C>, which keep working beside it.
      </P>
      <H2>In jot</H2>
      <P>
        <Source path="src/client/editor/session.ts" /> does the same with jot's full set of
        extensions (lists, checklists, links, code blocks, tables, markdown shortcuts, suggestions)
        from <Source path="src/client/editor/extensions.ts">extensions.ts</Source>. The provider
        runs without a BroadcastChannel, so tabs sync through the server, which enforces the size
        cap, and it adopts an <C>Awareness</C> the session owns. An offline session keeps every edit
        the server hasn't taken on this device. A new note is shared from the start: it opens at its
        own <C>/n/&lt;id&gt;</C>, connects, and initializes after that first sync like any other.
      </P>
      <P>
        The binding reports every status with its cause through <C>onYStatus</C>: a handler, or{' '}
        <C>null</C> to read the extension's <C>yStatus</C> signal instead. It is <C>'pending'</C>{' '}
        until the first sync, then <C>'active'</C>, or <C>'readonly'</C> when the binding can't
        write the note safely: a newer schema version, layout or feature, a layout older than it
        reads that waits for its server's migration, a missing or malformed record, node types the
        editor doesn't register, a type stored in another way than its class declares, a document
        not made by <C>createYDoc</C>, content a class throws on, a change the editor made that the
        layout can't store, or <C>collab.freeze()</C>. jot's handler keeps the cause, and its banner
        says what helps: a reload for a newer jot or an upgraded note, a copy first when the editor
        holds a change the note can't keep.
      </P>
      <H2>Install</H2>
      <Code source={SNIPPETS.install} />
      <P>
        jot installs every Lexical package from one build, currently the pkg.pr.new build of a{' '}
        <C>main</C> commit ahead of the latest <C>@lexical/y</C> npm release (a release, a nightly
        or a pull request's build works too); <C>pnpm bump-lexical</C> moves the pin. <C>@y/y</C> is
        a peer dependency pinned to the release candidate the binding supports. Its type
        declarations don't type-check on their own, so set <C>skipLibCheck: true</C>.
      </P>
      <P>
        Next, see <DocLink slug="content-in-yjs">how the note is stored</DocLink>, or read the{' '}
        <a href={LEXICAL_Y_SOURCE}>binding's source</a>.
      </P>
    </>
  );
}

const NARROW = '@media (max-width: 860px)';

const styles = stylex.create({
  hero: {
    marginBottom: 20,
    paddingTop: { default: 30, [NARROW]: 22 },
    paddingInline: { default: 30, [NARROW]: 20 },
    paddingBottom: { default: 24, [NARROW]: 18 },
    borderRadius: 18,
    backgroundImage: `linear-gradient(120deg, ${docs['--docs-tint-you']}, ${docs['--docs-tint-ai']} 60%, ${docs['--docs-tint-ana']})`,
  },
  heroLast: {
    marginBottom: 0,
  },
  topics: {
    display: 'grid',
    gridTemplateColumns: { default: 'repeat(2, minmax(0, 1fr))', [NARROW]: 'minmax(0, 1fr)' },
    gap: 12,
    maxWidth: 'none',
    paddingLeft: 0,
    listStyleType: 'none',
  },
  topic: {
    margin: 0,
  },
  topicLink: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: 12,
    height: '100%',
    paddingBlock: 14,
    paddingInline: 16,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: colors['--rule'],
    borderRadius: 14,
    backgroundColor: {
      default: null,
      ':hover': colors['--hover'],
    },
    color: colors['--ink'],
    textDecoration: 'none',
  },
  glyph: {
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    width: 34,
    height: 34,
    borderRadius: 10,
    color: colors['--peer-ink'],
    fontSize: 15,
    fontWeight: 700,
  },
  topicTitle: {
    display: 'block',
    marginBottom: 2,
    fontSize: 15,
  },
  topicBlurb: {
    display: 'block',
    color: colors['--muted'],
    fontSize: 13.5,
    lineHeight: 1.5,
  },
});
