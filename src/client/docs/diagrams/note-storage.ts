import type { Diagram } from './draw';

/** The relay page's "How a note is stored" (/docs/relay): memory, SQLite, generations. */
export const noteStorage: Diagram = {
  name: 'note-storage',
  title: 'How a note is stored: its Y.Doc in memory, and the SQLite of its Durable Object',
  description:
    "The NoteRoom, one Durable Object per note, holds the note's Y.Doc in memory, made with createYDoc from the stored state: garbage collected, with Yjs's format cleanup off. It saves the Yjs state to its own SQLite as one row, two seconds after the first unsaved change and when the last socket leaves, and every save is also a compaction. When the object wakes after an eviction, it loads that row again. Beside the note, the SQLite holds the room's incarnation and generation, the last state of each earlier generation, and the offline-edit records of stale pages, for up to 90 days. A migration, or a fresh copy over the size cap, starts a new generation and keeps the old one's last state; an expired note is deleted whole, and a visit creates it again under a new incarnation.",
  wide: {
    width: 720,
    height: 332,
    place(d) {
      d.group(0, 0, 720, 332, 'NoteRoom: one Durable Object per note');
      d.box(
        14,
        36,
        340,
        70,
        'In memory',
        ["the note's Y.Doc, from createYDoc(stored):", 'garbage collected, format cleanup off'],
        { accent: true },
      );
      d.box(366, 36, 340, 70, 'A new generation', [
        'a migration, or a fresh copy over the cap',
        '(an expired note is deleted whole)',
      ]);

      d.group(14, 166, 692, 152, 'SQLite', { dashed: true });
      d.store(28, 200, 156, 104, 'note', ['the Yjs state as', 'one row; a save', 'compacts it']);
      d.store(198, 200, 156, 104, 'room', ['the incarnation,', 'generation and', 'seed contract']);
      d.store(368, 200, 156, 104, 'bases', ['each earlier', "generation's", 'last state']);
      d.store(538, 200, 154, 104, 'records', [
        'offline edits of',
        'stale pages, for',
        'up to 90 days',
      ]);

      d.arrow(
        [
          [96, 106],
          [96, 198],
        ],
        { text: 'save', at: [104, 142], inside: true },
      );
      d.arrow(
        [
          [160, 198],
          [160, 108],
        ],
        { text: 'load on wake', at: [168, 142], inside: true },
      );
      d.arrow(
        [
          [446, 106],
          [446, 198],
        ],
        { text: 'keeps the last state', at: [454, 142], inside: true },
      );
      d.arrow([
        [400, 106],
        [400, 130],
        [276, 130],
        [276, 198],
      ]);
    },
  },
  narrow: {
    width: 350,
    height: 548,
    place(d) {
      d.group(0, 0, 350, 548, 'NoteRoom: one per note');
      d.box(
        14,
        36,
        322,
        70,
        'In memory',
        ["the note's Y.Doc, createYDoc(stored):", 'garbage collected, cleanup off'],
        { accent: true },
      );

      d.group(14, 160, 322, 282, 'SQLite', { dashed: true });
      d.store(28, 194, 140, 104, 'note', ['the Yjs state as', 'one row; a save', 'compacts it']);
      d.store(182, 194, 140, 104, 'room', ['the incarnation,', 'generation and', 'seed contract']);
      d.store(28, 318, 140, 104, 'bases', ['each earlier', "generation's", 'last state']);
      d.store(182, 318, 140, 104, 'records', [
        'offline edits of',
        'stale pages, for',
        'up to 90 days',
      ]);

      d.arrow(
        [
          [84, 106],
          [84, 192],
        ],
        { text: 'save', at: [92, 140], inside: true },
      );
      d.arrow(
        [
          [150, 192],
          [150, 108],
        ],
        { text: 'load on wake', at: [158, 140], inside: true },
      );

      d.box(14, 462, 322, 72, 'A new generation', [
        'a migration, or a fresh copy over the',
        'cap (an expired note is deleted whole)',
      ]);
      d.arrow(
        [
          [98, 462],
          [98, 424],
        ],
        { text: 'keeps the last state', at: [106, 446], inside: true },
      );
      d.arrow([
        [300, 462],
        [300, 448],
        [329, 448],
        [329, 246],
        [324, 246],
      ]);
    },
  },
};
