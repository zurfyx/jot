import type { Diagram } from './draw';

/** The relay page's picture (/docs/relay): browsers, the Worker, one Durable Object, SQLite. */
export const relay: Diagram = {
  name: 'relay',
  title: "jot's relay: browsers, the Worker, a Durable Object per note, and its SQLite",
  description:
    "Two browsers, yours and Ana's, each run Lexical with @lexical/y and @y/websocket, and open a WebSocket (wss) to jot's Worker on Cloudflare. The Worker routes /api/n/:id and serves the pages, and hands each socket to its note's Durable Object, found with idFromName. The NoteRoom is one Durable Object per note, with the note's Y.Doc in memory. It stores the note in its own SQLite: the note's row, its records and a 90-day alarm.",
  wide: {
    width: 720,
    height: 232,
    place(d) {
      d.group(0, 0, 170, 232, 'Browsers');
      d.box(14, 36, 142, 88, 'You', ['Lexical with', '@lexical/y and', '@y/websocket'], {
        tint: 'you',
      });
      d.box(14, 132, 142, 88, 'Ana', ['Lexical with', '@lexical/y and', '@y/websocket'], {
        tint: 'ana',
      });

      d.group(214, 0, 506, 232, 'Cloudflare');
      d.box(228, 36, 140, 70, 'Worker', ['routes /api/n/:id', 'serves the pages']);
      d.box(452, 36, 254, 70, 'NoteRoom', ['one Durable Object per note,', 'the Y.Doc in memory'], {
        accent: true,
      });
      d.store(452, 136, 254, 84, 'SQLite', ["the note's row, its records,", 'a 90-day alarm']);

      d.arrow(
        [
          [156, 71],
          [226, 71],
        ],
        { text: 'wss', at: [178, 63] },
      );
      d.arrow([
        [156, 176],
        [190, 176],
        [190, 92],
        [226, 92],
      ]);
      d.arrow(
        [
          [368, 71],
          [450, 71],
        ],
        { text: 'idFromName', at: [377, 63], inside: true },
      );
      d.arrow(
        [
          [579, 106],
          [579, 134],
        ],
        { text: 'SQL', at: [587, 124], inside: true },
      );
    },
  },
  narrow: {
    width: 350,
    height: 470,
    place(d) {
      d.box(0, 0, 168, 88, 'You', ['Lexical with', '@lexical/y and', '@y/websocket'], {
        tint: 'you',
      });
      d.box(182, 0, 168, 88, 'Ana', ['Lexical with', '@lexical/y and', '@y/websocket'], {
        tint: 'ana',
      });

      d.group(0, 128, 350, 342, 'Cloudflare');
      d.box(14, 166, 322, 54, 'Worker', ['routes /api/n/:id, serves the pages']);
      d.box(14, 262, 322, 70, 'NoteRoom', ['one Durable Object per note,', 'the Y.Doc in memory'], {
        accent: true,
      });
      d.store(14, 372, 322, 84, 'SQLite', ["the note's row, its records,", 'a 90-day alarm']);

      d.arrow(
        [
          [84, 88],
          [84, 164],
        ],
        { text: 'wss', at: [92, 112] },
      );
      d.arrow([
        [266, 88],
        [266, 164],
      ]);
      d.arrow(
        [
          [175, 220],
          [175, 260],
        ],
        { text: 'idFromName', at: [183, 244], inside: true },
      );
      d.arrow(
        [
          [175, 332],
          [175, 370],
        ],
        { text: 'SQL', at: [183, 356], inside: true },
      );
    },
  },
};
