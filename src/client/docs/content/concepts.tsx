import * as stylex from '@stylexjs/stylex';
import { lazy, Suspense, useSyncExternalStore } from 'react';

import { Code } from '../Code';
import { frame } from '../inspectorFrame';
import { LEXICAL_Y_WIRE_FORMAT, SNIPPETS } from '../sources';
import { B, C, DocLink, H2, Li, Ol, P, PageHeader, Source, Ul } from '../ui';

// Lexical and Yjs load only when this page is opened, and only in the
// browser: the prerender's bundle never holds them (D31).
const Inspector = lazy(
  import.meta.env.SSR ? () => new Promise<never>(() => {}) : () => import('../Inspector'),
);

const subscribeNever = () => () => {};

/**
 * The live inspector, in the browser only. The prerendered page, and its
 * hydration, show the loading frame; a page reached in the app starts
 * loading the inspector at once.
 */
function LiveInspector() {
  const inBrowser = useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false,
  );
  const loading = <div aria-hidden="true" {...stylex.props(frame.box, frame.loading)} />;
  return inBrowser ? (
    <Suspense fallback={loading}>
      <Inspector />
    </Suspense>
  ) : (
    loading
  );
}

export function ContentInYjs() {
  return (
    <>
      <PageHeader crumb="Concepts / How content lives in Yjs" title="How content lives in Yjs" />
      <P>
        The whole note is one Yjs node, <C>lexical-y</C>. Text stays text. Each line ends in a{' '}
        <B>¶ marker</B> that carries the line's type and fields, and blocks that aren't lines, like
        tables, become nested nodes. Type in the editor and watch the root change; hover a line or a
        row to pair them.
      </P>
      <LiveInspector />
      <H2>Reading the tree</H2>
      <Ul>
        <Li>
          <B>The root's attributes:</B> <C>lexical-y:&lt;n&gt;</C> = <C>true</C> records each layout
          the note has been stored in (a new note records only <C>lexical-y:4</C>; a migrated one
          keeps its older records and an epoch, <C>lexical-y-epoch</C>),{' '}
          <C>lexical-y-schema:&lt;n&gt;</C> each app schema version that wrote to it (jot's is 2),
          and <C>k:&lt;type&gt;</C> how each element type is stored, on its first write. NodeState
          set on the root node, a document's own metadata, sits beside them as <C>s:&lt;key&gt;</C>,
          one attribute per key; jot sets none.
        </Li>
        <Li>
          <B>Text</B> carries its formats: <C>f:bold</C>, <C>f:italic</C>. A link is a format
          wrapper, <C>w:link</C>, whose value holds the link's fields, and NodeState is{' '}
          <C>s:&lt;key&gt;</C> (a set, like the ids of a text's{' '}
          <DocLink slug="suggestions">suggestions</DocLink>, takes one key per member). Each is a
          paired run: it ends at a closing marker, the same key with a value that names the run's
          opener: <C>[n]</C> when the same writer opened it <C>n</C> Yjs clocks earlier, or{' '}
          <C>[client, clock]</C> for another writer's. The tree shows the marker on the text that
          follows it, and that text is not formatted. Two people's runs over the same text nest, and
          neither loses theirs.
        </Li>
        <Li>
          <B>A ¶ marker</B> ends a line: <C>t</C> is its type (left out for a paragraph) and{' '}
          <C>p:&lt;field&gt;</C> its schema fields, like a heading's <C>p:tag</C>.
        </Li>
        <Li>
          <B>List items</B> are lines in a group: <C>g</C> names the group's type, <C>g:listType</C>{' '}
          its identity, and <C>l</C> the item's level.
        </Li>
        <Li>
          <B>
            <C>b:&lt;type&gt;</C> nodes
          </B>{' '}
          hold blocks that aren't lines, such as a table, its rows and its cells, each with lines of
          its own. Try typing <C>- </C> or <C>## </C> at the start of a line.
        </Li>
      </Ul>
      <H2>Why lines, not nodes</H2>
      <P>
        Typing, splitting and joining lines are text edits: Enter inserts a marker, and Backspace at
        the start of a line deletes one. Yjs merges them the way it merges any text, so two people
        splitting the same paragraph at once both keep their text. Indenting a list item changes its
        marker's level, not its place in a tree.
      </P>
      <H2>Storage kinds</H2>
      <P>
        <C>@lexical/y</C> derives how each element type is stored from the node structure its class
        declares in <C>$config()</C>, first match wins: a block with inline children is a{' '}
        <B>line</B>; an inline element with <C>mergeAdjacent</C> is a <B>format</B>; a block whose
        children are only lines, with <C>mergeAdjacent</C>, is a <B>group</B>; anything else is{' '}
        <B>nested</B>. The first three also need everything the class stores to be in its schema and
        NodeState, since a marker or a format can only carry those, and no named slots. A class that
        doesn't qualify falls back to nested, which stores the node as its own Yjs node and is
        always safe. <C>describeStorage()</C> returns the result for your editor.
      </P>
      <Code source={SNIPPETS.inspect} />
      <P>
        These names are the binding's private encoding: read them, never write them under the root
        yourself. Each layout is frozen once released, and changing a name makes a new layout, which
        older clients open read only. The pinned binding reads and writes layout 4 only, and layout
        4 is jot's floor: a note stored in an older one is migrated by its server before anyone
        edits it (<DocLink slug="relay">the relay</DocLink> does it on a note's first open), and one
        from before the layouts froze, which no step can migrate, doesn't open. The full wire format
        is in the{' '}
        <a href={LEXICAL_Y_WIRE_FORMAT}>
          <C>@lexical/y</C> README
        </a>
        .
      </P>
    </>
  );
}

export function Presence() {
  return (
    <>
      <PageHeader crumb="Concepts / Presence and cursors" title="Presence and cursors" />
      <P>
        Who's here and where their caret is aren't part of the note. They travel in Yjs{' '}
        <B>awareness</B>: a small, short-lived state per client that the provider relays, and that
        disappears when the client leaves.
      </P>
      <Code source={SNIPPETS.presence} />
      <H2>Cursors that survive edits</H2>
      <P>
        <C>binding.getCursor()</C> turns the Lexical selection into Yjs relative positions, anchored
        to characters rather than offsets: a caret to the character on its left, a range to its
        first and last characters. A peer resolves them against its own copy with{' '}
        <C>binding.$resolveCursor()</C>, inside a read, so a caret stays put while others type
        before it. It returns <C>null</C> when the position can't be resolved.
      </P>
      <H2>In jot</H2>
      <Ul>
        <Li>
          Each browser keeps a name, like "Calm Otter", and a colour: an index into eight peer
          colour tokens, so colours follow light and dark (
          <Source path="src/client/editor/presence.ts">presence.ts</Source>).
        </Li>
        <Li>
          <Source path="src/client/editor/RemoteCarets.tsx">RemoteCarets.tsx</Source> draws each
          peer's caret and selection over the page from <C>createDOMRange</C>. The name shows while
          the caret moves, and shrinks to the bar after three seconds.
        </Li>
        <Li>
          The same states give the avatars at the top right and Note info's "Here now", where
          someone whose caret moved in the last minute is editing, and anyone else is idle (
          <Source path="src/client/editor/people.tsx">people.tsx</Source>).
        </Li>
        <Li>
          Awareness comes from strangers, so names and colours are checked before they're drawn: a
          name is cut to 40 characters, and a colour is wrapped into the palette.
        </Li>
      </Ul>
      <H2>Collaborators inside the tab</H2>
      <P>
        A peer doesn't need another browser. The example note's demo collaborators, "Ana (demo)" and
        "jot AI (demo)", and <DocLink slug="ai">jot AI</DocLink> are in-tab peers: each has its own{' '}
        <C>Y.Doc</C> and client id, a headless editor, and an <C>Awareness</C> of its own. Their
        awareness changes are applied to the note's, which the provider sends like any other, so
        their carets show in every window. The example runs its demo only in the tab that created
        it; other windows see it through the relay (
        <Source path="src/client/editor/peers/peer.ts">peers/peer.ts</Source>).
      </P>
      <H2>On the relay</H2>
      <P>
        The Durable Object relays awareness without y-protocols' <C>Awareness</C> class, whose timer
        would keep the object from hibernating. It keeps each client's last state, forwards changes,
        and announces a client's removal when its socket closes (
        <Source path="src/worker/awareness.ts">awareness.ts</Source>). Clients time out stale states
        on their own.
      </P>
    </>
  );
}

export function Offline() {
  return (
    <>
      <PageHeader crumb="Concepts / Offline and merging" title="Offline and merging" />
      <P>
        Two copies of a Yjs document merge whatever each did while apart: each sends what the other
        is missing, and both end up with the same content, in any order. That's all reconnecting is.
      </P>
      <Code source={SNIPPETS.merge} />
      <H2>Work offline</H2>
      <P>
        jot makes this something you can try: ⋯ → Work offline, or a click on the status pill,
        closes the note's socket and keeps it editable. The pill says "Offline" (with "saved on this
        device" in its tooltip) until you press Reconnect; once the server has confirmed every edit,
        it says "Back online · merged" for a few seconds. Open the note in two windows, take one
        offline, type in both, and reconnect.
      </P>
      <Code source={SNIPPETS.workOffline} />
      <H2>What happens on reconnect</H2>
      <Ol>
        <Li>
          The socket reopens, with the handshake in its URL: the generation the page's copy belongs
          to, and whether it holds edits of its own. On a lost network the provider retries with
          backoff.
        </Li>
        <Li>
          The server answers with its verdict first: admitted, if the note is still the generation
          those edits were made against (below for when it isn't).
        </Li>
        <Li>
          The server sends <B>sync step 1</B>: its state vector, a compact summary of what it has.
        </Li>
        <Li>
          The client answers with <B>sync step 2</B>: every update past that vector, its offline
          edits included. It sends its own step 1, and the server answers the same way.
        </Li>
        <Li>
          The server applies the client's updates and sends them to every admitted socket, the
          sender's included: <C>@y/websocket</C> takes its own updates coming back as confirmation,
          and only then does the pill say Saved.
        </Li>
      </Ol>
      <P>
        jot believes the browser's network events, unless you chose to work offline. When the
        network goes, it closes the socket at once, so the pill says Offline at once rather than
        when the provider's timeout notices, about 45 seconds later; when it comes back, jot
        reconnects without waiting for the next retry:
      </P>
      <Code source={SNIPPETS.reconnect} />
      <H2>Where offline edits live</H2>
      <P>
        On this device, until the server has them. Every note runs <C>@lexical/y/offline</C>
        &rsquo;s offline session with <C>persist: &apos;unsynced&apos;</C>: each edit goes to
        IndexedDB as it is made, under the note&rsquo;s id and the generation its document belongs
        to, and goes once the server has held it for a few seconds. A page reloaded, a tab closed,
        or a note left for another in the app, with edits waiting, starts from them next time and
        syncs them, so nothing asks before you leave. It reads only rows no open tab holds:
      </P>
      <Code source={SNIPPETS.prepareNote} />
      <P>
        The note&rsquo;s generation is the session&rsquo;s epoch: the server names it before any
        sync message, on every connection (<C>session.serverEpoch</C>). When the note moved on
        meanwhile (it was migrated to a newer layout, or created again after it expired), the edits
        never sync: the session freezes the editor and keeps them as a capture, and the page opens
        the note afresh. Then <C>recoverYOfflineEdits</C> writes them in, in one undo step: jot
        stores no block ids, so every block you added or changed goes in at the top, under
        &ldquo;Offline edits that didn&rsquo;t merge &middot; &lt;time&gt;&rdquo;, for you to merge,
        and nothing goes over anyone&rsquo;s text.
      </P>
      <P>
        A browser that keeps nothing (a private window, storage off or full) keeps the edits in the
        page, says why, and asks before the tab closes. Copies expire after 90 days, and ⋯ → Local
        copies clears them all. An edit that would pass <DocLink slug="size">2 MB</DocLink> is
        refused when it arrives; it stays on this device, and the page says so.
      </P>
    </>
  );
}
