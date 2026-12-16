import { getExtensionDependencyFromEditor } from '@lexical/extension';
import {
  $addMarkID,
  $getNodeMarkIDs,
  MarkStateExtension,
  SuggestedDeletionExtension,
  SuggestedInsertionExtension,
  SuggestionExtension,
} from '@lexical/mark';
import { createYDoc } from '@lexical/y';
import type { WebsocketProvider } from '@y/websocket';
import * as Y from '@y/y';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  $createParagraphNode,
  $createRangeSelection,
  $createTextNode,
  $getRoot,
  $setSelection,
  type TextNode,
} from 'lexical';

import { buildContentMap } from '../../client/editor/blame/attribution';
import { createPeer } from './ai-peer';
import { createCommentEditor, type ThreadSummary } from './comments';
import { editApartThenMerge } from './merge';
import { followTheNetwork } from './reconnect';
import { clientsToPeople, register } from './registry';
import { appendLine, seedNote, toMarkdown } from './server-edit';
import { createSuggestingEditor } from './suggestions';
import { workOffline } from './work-offline';

// The docs show these files as they are; these tests keep what they claim true.

describe('the merge snippet', () => {
  it('ends with the same text on both sides, both edits kept', () => {
    const [you, ana] = editApartThenMerge();
    expect(you).toBe(ana);
    expect(you).toBe('Friday: Bring snacks. And plates.');
  });
});

describe('the server-side editing snippet', () => {
  it('seeds identically twice, appends a line and reads Markdown', () => {
    const seed = seedNote('Offsite');
    expect(seedNote('Offsite')).toEqual(seed);
    const { update, state, clientID } = appendLine(seed, 'Bring snacks.');
    expect(update).not.toBeNull();
    expect(toMarkdown(state)).toBe('# Offsite\n\nBring snacks.');
    // The writer continues its client id on the note: a second edit adds no other.
    const second = appendLine(state, 'And plates.');
    expect(second.clientID).toBe(clientID);
    expect(toMarkdown(second.state)).toBe('# Offsite\n\nBring snacks.\n\nAnd plates.');

    // The update is what a relay would apply and broadcast.
    const live = new Y.Doc();
    Y.applyUpdate(live, seed);
    Y.applyUpdate(live, update!);
    expect(toMarkdown(Y.encodeStateAsUpdate(live))).toBe('# Offsite\n\nBring snacks.');
  });
});

describe('the registry snippet', () => {
  it("maps each client to its person, and jot's content map attributes their runs", () => {
    const you = new Y.Doc();
    const ana = new Y.Doc();
    register(you, { id: 'you', name: 'You', color: 0 });
    you.get('lexical-y').insert(0, 'Hello ');
    Y.applyUpdate(ana, Y.encodeStateAsUpdate(you));
    register(ana, { id: 'ana', name: 'Ana', color: 1 });
    ana.get('lexical-y').insert(6, 'world');
    Y.applyUpdate(you, Y.encodeStateAsUpdate(ana));

    const clients = clientsToPeople(you);
    expect(clients).toEqual(
      new Map([
        [you.clientID, 'you'],
        [ana.clientID, 'ana'],
      ]),
    );
    const renderer = Y.createAttributionsRenderer(buildContentMap(you, clients));
    const delta = you.get('lexical-y').toDelta({ renderer });
    const runs = (JSON.parse(JSON.stringify(delta)) as { children: unknown[] }).children;
    expect(runs).toEqual([
      expect.objectContaining({ insert: 'Hello ', attribution: { insert: ['you'] } }),
      expect.objectContaining({ insert: 'world', attribution: { insert: ['ana'] } }),
    ]);
  });
});

describe('the in-tab peer snippet', () => {
  it("writes into the note as its own client, and follows the note's changes", () => {
    const note = new Y.Doc();
    const seed = seedNote('Plan');
    Y.applyUpdate(note, seed);
    const peer = createPeer(note);
    expect(peer.doc.clientID).not.toBe(note.clientID);

    peer.edit(() => {
      $getRoot().append($createParagraphNode().append($createTextNode('From the peer')));
    });
    const inserted = Y.createInsertSetFromStructStore(note.store, true);
    expect(inserted.clients.has(peer.doc.clientID)).toBe(true);
    expect(toMarkdown(Y.encodeStateAsUpdate(note))).toBe('# Plan\n\nFrom the peer');

    // Someone else's edit reaches the peer, and nothing echoes back.
    const { update } = appendLine(Y.encodeStateAsUpdate(note), 'From the relay');
    Y.applyUpdate(note, update!);
    expect(toMarkdown(Y.encodeStateAsUpdate(peer.doc))).toBe(
      '# Plan\n\nFrom the peer\n\nFrom the relay',
    );
    peer.dispose();
  });
});

/** A whole text node as a selection. */
function $all(node: TextNode) {
  const selection = $createRangeSelection();
  selection.anchor.set(node.getKey(), 0, 'text');
  selection.focus.set(node.getKey(), node.getTextContentSize(), 'text');
  return selection;
}

describe('the suggestions snippet', () => {
  it('switches modes, reads the accepted view and decides a replacement', () => {
    const { editor, setSuggesting, decide, acceptedText } = createSuggestingEditor('ana');
    const mode = getExtensionDependencyFromEditor(editor, SuggestionExtension).output;
    expect(mode.suggesting.value).toBe(false);
    setSuggesting(true);
    expect(mode.suggesting.value).toBe(true);
    expect(mode.author.value).toBe('ana');

    // Replacing "Q3" with "Q4": both texts stay, under one id, until someone decides.
    const replace = () =>
      editor.update(
        () => {
          const q3 = $createTextNode('Q3');
          const q4 = $createTextNode('Q4');
          $getRoot()
            .clear()
            .append(
              $createParagraphNode().append(
                $createTextNode('Ship in '),
                q3,
                q4,
                $createTextNode(' 2027.'),
              ),
            );
          $addMarkID(SuggestedDeletionExtension, 's1', $all(q3));
          $addMarkID(SuggestedInsertionExtension, 's1', $all(q4));
        },
        { discrete: true },
      );
    replace();
    expect(editor.read(() => $getRoot().getTextContent())).toBe('Ship in Q3Q4 2027.');
    expect(acceptedText()).toBe('Ship in Q3 2027.');
    decide('accept', ['s1']);
    expect(editor.read(() => $getRoot().getTextContent())).toBe('Ship in Q4 2027.');

    replace();
    decide('reject', ['s1']);
    expect(editor.read(() => $getRoot().getTextContent())).toBe('Ship in Q3 2027.');
    editor.dispose();
  });
});

describe('the comments snippet', () => {
  it('attaches overlapping markIds without reparenting, hides resolved threads and flags orphans', () => {
    const doc = createYDoc();
    const threads = new Map<string, ThreadSummary>();
    const { editor, attachAnchor, setResolved, dispose } = createCommentEditor(doc, threads);
    const marks = getExtensionDependencyFromEditor(editor, MarkStateExtension).output;

    editor.update(
      () => {
        $getRoot()
          .clear()
          .append($createParagraphNode().append($createTextNode('Ship in Q3 2027')));
      },
      { discrete: true },
    );

    const select = (needle: string) =>
      editor.update(
        () => {
          const nodes = $getRoot().getAllTextNodes();
          const full = nodes.map((n) => n.getTextContent()).join('');
          const start = full.indexOf(needle);
          const end = start + needle.length;
          let pos = 0;
          let anchor: { key: string; offset: number } | null = null;
          let focus: { key: string; offset: number } | null = null;
          for (const node of nodes) {
            const len = node.getTextContentSize();
            if (anchor === null && start >= pos && start <= pos + len) {
              anchor = { key: node.getKey(), offset: start - pos };
            }
            if (focus === null && end >= pos && end <= pos + len) {
              focus = { key: node.getKey(), offset: end - pos };
            }
            pos += len;
          }
          const sel = $createRangeSelection();
          sel.anchor.set(anchor!.key, anchor!.offset, 'text');
          sel.focus.set(focus!.key, focus!.offset, 'text');
          $setSelection(sel);
        },
        { discrete: true },
      );

    select('Ship in Q3');
    expect(attachAnchor('c1')).toBe(true);
    select('Q3 2027');
    expect(attachAnchor('c2')).toBe(true);

    const overlap = editor.read(() => {
      const q3 = $getRoot()
        .getAllTextNodes()
        .find((n) => n.getTextContent() === 'Q3')!;
      return $getNodeMarkIDs(q3);
    });
    expect(overlap).toEqual(['c1', 'c2']);

    setResolved('c1', true);
    expect(marks.isMarkIDShown.peek()('c1')).toBe(false);
    expect(marks.isMarkIDShown.peek()('c2')).toBe(true);

    editor.update(
      () => {
        $getRoot()
          .clear()
          .append($createParagraphNode().append($createTextNode('Replaced')));
      },
      { discrete: true },
    );
    expect(threads.get('c1')?.orphaned).toBe(true);
    expect(threads.get('c2')?.orphaned).toBe(true);
    dispose();
  });
});

describe('the work offline snippet', () => {
  it('disconnects, counts local edits only, and reconnects', () => {
    const doc = new Y.Doc();
    const provider = { disconnect: vi.fn(), connect: vi.fn() };
    const offline = workOffline(provider as unknown as WebsocketProvider, doc);
    expect(provider.disconnect).toHaveBeenCalledOnce();
    doc.get('notes').insert(0, 'Offline');
    const server = new Y.Doc();
    server.get('notes').insert(0, 'Hi. ');
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(server), provider); // from the server
    expect(offline.edits()).toBe(1);
    offline.reconnect();
    expect(provider.connect).toHaveBeenCalledOnce();
    doc.get('notes').insert(0, 'Back. ');
    expect(offline.edits()).toBe(1);
  });
});

describe('the network snippet', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const fakeProvider = (connected: boolean) => ({
    wsconnected: connected,
    wsconnecting: false,
    shouldConnect: true,
    disconnect: vi.fn(function (this: { shouldConnect: boolean }) {
      this.shouldConnect = false;
    }),
    connect: vi.fn(),
  });

  it('closes the socket when the browser goes offline, and keeps retrying', () => {
    const target = new EventTarget();
    vi.stubGlobal('window', target);
    const provider = fakeProvider(true);
    const stop = followTheNetwork(provider as unknown as WebsocketProvider, () => false);
    target.dispatchEvent(new Event('offline'));
    expect(provider.disconnect).toHaveBeenCalledOnce();
    expect(provider.shouldConnect).toBe(true);
    stop();
    target.dispatchEvent(new Event('offline'));
    expect(provider.disconnect).toHaveBeenCalledOnce();
  });

  it('reconnects at once when the browser is back, unless working offline', () => {
    const target = new EventTarget();
    vi.stubGlobal('window', target);
    let manual = true;
    const provider = fakeProvider(false);
    followTheNetwork(provider as unknown as WebsocketProvider, () => manual);
    target.dispatchEvent(new Event('online'));
    expect(provider.connect).not.toHaveBeenCalled();
    manual = false;
    target.dispatchEvent(new Event('online'));
    expect(provider.disconnect).toHaveBeenCalledOnce();
    expect(provider.connect).toHaveBeenCalledOnce();
  });
});
