/**
 * The shapes every docs diagram is drawn with, placed by hand (D47): a group, a box, a store (a
 * cylinder), a pill, an arrow and a line. The kit is Twinstate's (`scripts/diagrams/draw.js` in
 * zurfyx/twinstate): the same shapes, the same three layers and the same check that text fits,
 * drawn here as data that `Diagram.tsx` renders with the docs' tokens, so a diagram follows light
 * and dark like the rest of the page.
 *
 * Each diagram (`<name>.ts` beside this file) places its shapes once per layout: `wide`, for the
 * docs' 720px column, and `narrow`, for a phone's, so its text is never scaled down to fit.
 */

import type { DocsTint } from '../pages';

export type Point = readonly [number, number];

export interface EdgeLabel {
  text: string;
  /** Where the label starts, or ends with `end`. */
  at: Point;
  end?: boolean;
  /** On a halo of the group it sits in, rather than of the page. */
  inside?: boolean;
}

export interface Canvas {
  /** A labelled area holding other shapes; `dashed` for one inside another. */
  group(
    x: number,
    y: number,
    w: number,
    h: number,
    title: string,
    options?: { dashed?: boolean },
  ): void;
  /**
   * A box with a title and lines of text. `accent` marks the one the diagram is about; `tint`
   * marks a person's (you, Ana, jot AI), with their colour, as the docs' nav does.
   */
  box(
    x: number,
    y: number,
    w: number,
    h: number,
    title: string,
    lines?: readonly string[],
    options?: { accent?: boolean; tint?: DocsTint },
  ): void;
  /** Storage, as a cylinder. */
  store(x: number, y: number, w: number, h: number, title: string, lines?: readonly string[]): void;
  /** A channel, its text centred. */
  pill(x: number, y: number, w: number, h: number, title: string, line: string): void;
  /** Straight segments through `points`, with a head at the last, and an optional label. */
  arrow(points: readonly Point[], label?: EdgeLabel): void;
  /** A connection with no direction. */
  line(points: readonly Point[]): void;
}

export interface Layout {
  width: number;
  height: number;
  place(canvas: Canvas): void;
}

export interface Diagram {
  /** Lowercase words joined by hyphens; the ids of its drawings start with it. */
  name: string;
  /** What it shows, in a few words: the drawing's accessible name. */
  title: string;
  /**
   * Everything it shows, in sentences: the drawing's `<desc>`, and the text the page's Markdown
   * copy has in its place (D32). A reader who can't see it loses nothing.
   */
  description: string;
  /** For the docs' column, at most `WIDE_MAX` wide. */
  wide: Layout;
  /**
   * For a phone's column, at most `NARROW_MAX` wide. Left out only when `wide` fits a phone
   * already.
   */
  narrow?: Layout;
}

/** The docs' column: 720px wide on a desktop. */
export const WIDE_MAX = 720;
/** A 390px phone's column, inside the article's 20px padding. */
export const NARROW_MAX = 350;

export type TextRole =
  'group-title' | 'title' | 'title-accent' | 'line' | 'edge-label' | 'edge-label-inside';

export type Shape =
  | {
      kind: 'rect';
      role: 'group' | 'inner' | 'box' | 'accent' | 'pill';
      tint?: DocsTint;
      x: number;
      y: number;
      w: number;
      h: number;
      rx: number;
    }
  | { kind: 'path'; role: 'store' | 'rim'; d: string }
  | { kind: 'dot'; tint: DocsTint; x: number; y: number }
  | {
      kind: 'text';
      role: TextRole;
      x: number;
      y: number;
      anchor: 'start' | 'middle' | 'end';
      value: string;
    }
  | { kind: 'edge'; d: string; head: boolean };

export interface Drawing {
  width: number;
  height: number;
  /** In drawing order: areas and boxes, then edges, then group titles and edge labels. */
  shapes: Shape[];
  /** Text that may be wider than the room its shape gives it. */
  overflows: string[];
  /** Shapes that reach past the drawing's edges. */
  outside: string[];
}

const LINE_HEIGHT = 17;

/** Font sizes, in px, by text role (Diagram.tsx sets the same). */
export const TEXT_SIZE: Record<TextRole, number> = {
  'group-title': 12.5,
  title: 13,
  'title-accent': 13,
  line: 12,
  'edge-label': 11.5,
  'edge-label-inside': 11.5,
};

/**
 * Whether a line of text fits a width. Twinstate's measure: under 0.56em a glyph, the widest
 * fallback sans-serif's average (DejaVu Sans, as wide as Verdana). The docs always load Geist,
 * which is narrower, so text that passes fits with room to spare if the font fails to load.
 */
export function fits(text: string, size: number, width: number): boolean {
  return textWidth(text, size) <= width;
}

export function textWidth(text: string, size: number): number {
  return [...text].length * size * 0.56;
}

const path = (points: readonly Point[]) => `M${points.map(([x, y]) => `${x} ${y}`).join(' L')}`;

/** Places a layout's shapes and checks them. */
export function drawLayout(layout: Layout): Drawing {
  const parts: Shape[] = [];
  const edges: Shape[] = [];
  const labels: Shape[] = [];
  const overflows: string[] = [];
  const outside: string[] = [];
  const { width, height } = layout;

  const room = (values: readonly string[], size: number, available: number) => {
    for (const value of values) {
      if (!fits(value, size, available)) overflows.push(value);
    }
  };
  const within = (what: string, x0: number, y0: number, x1: number, y1: number) => {
    if (x0 < 0 || y0 < 0 || x1 > width || y1 > height) outside.push(what);
  };
  const text = (
    x: number,
    y: number,
    role: TextRole,
    value: string,
    anchor: 'start' | 'middle' | 'end' = 'start',
    layer: Shape[] = parts,
  ) => {
    const w = textWidth(value, TEXT_SIZE[role]);
    const x0 = anchor === 'start' ? x : anchor === 'middle' ? x - w / 2 : x - w;
    within(`text "${value}"`, x0, y - TEXT_SIZE[role], x0 + w, y + 4);
    layer.push({ kind: 'text', role, x, y, anchor, value });
  };
  const lines = (
    x: number,
    y: number,
    values: readonly string[],
    anchor: 'start' | 'middle' = 'start',
  ) => values.forEach((value, i) => text(x, y + i * LINE_HEIGHT, 'line', value, anchor));
  const rect = (what: string, x: number, y: number, w: number, h: number) =>
    within(`"${what}"`, x, y, x + w, y + h);
  const points = (what: string, list: readonly Point[]) => {
    for (const [x, y] of list) within(what, x, y, x, y);
  };

  const canvas: Canvas = {
    group(x, y, w, h, title, { dashed = false } = {}) {
      room([title], TEXT_SIZE['group-title'], w - 28);
      rect(title, x, y, w, h);
      parts.push({ kind: 'rect', role: dashed ? 'inner' : 'group', x, y, w, h, rx: 12 });
      text(x + 14, y + 22, 'group-title', title, 'start', labels);
    },
    box(x, y, w, h, title, body = [], { accent = false, tint } = {}) {
      // A person's box starts its title with their colour's dot.
      const indent = tint === undefined ? 0 : 13;
      room([title], TEXT_SIZE.title, w - 24 - indent);
      room(body, TEXT_SIZE.line, w - 24);
      rect(title, x, y, w, h);
      parts.push({ kind: 'rect', role: accent ? 'accent' : 'box', tint, x, y, w, h, rx: 8 });
      if (tint !== undefined) parts.push({ kind: 'dot', tint, x: x + 12, y: y + 14 });
      text(x + 12 + indent, y + 22, accent ? 'title-accent' : 'title', title);
      lines(x + 12, y + 40, body);
    },
    store(x, y, w, h, title, body = []) {
      room([title], TEXT_SIZE.title, w - 24);
      room(body, TEXT_SIZE.line, w - 24);
      rect(title, x, y, w, h);
      const ry = 7;
      parts.push({
        kind: 'path',
        role: 'store',
        d: `M${x} ${y + ry} a${w / 2} ${ry} 0 0 1 ${w} 0 v${h - 2 * ry} a${w / 2} ${ry} 0 0 1 ${-w} 0 z`,
      });
      parts.push({ kind: 'path', role: 'rim', d: `M${x} ${y + ry} a${w / 2} ${ry} 0 0 0 ${w} 0` });
      text(x + 12, y + 32, 'title', title);
      lines(x + 12, y + 50, body);
    },
    pill(x, y, w, h, title, line) {
      room([title], TEXT_SIZE.title, w - h);
      room([line], TEXT_SIZE.line, w - h);
      rect(title, x, y, w, h);
      parts.push({ kind: 'rect', role: 'pill', x, y, w, h, rx: h / 2 });
      text(x + w / 2, y + h / 2 - 3, 'title', title, 'middle');
      text(x + w / 2, y + h / 2 + 14, 'line', line, 'middle');
    },
    arrow(list, label) {
      points('an arrow', list);
      edges.push({ kind: 'edge', d: path(list), head: true });
      if (label !== undefined) {
        text(
          label.at[0],
          label.at[1],
          label.inside === true ? 'edge-label-inside' : 'edge-label',
          label.text,
          label.end === true ? 'end' : 'start',
          labels,
        );
      }
    },
    line(list) {
      points('a line', list);
      edges.push({ kind: 'edge', d: path(list), head: false });
    },
  };
  layout.place(canvas);
  return { width, height, shapes: [...parts, ...edges, ...labels], overflows, outside };
}

/** The problems with a diagram: what the docs' tests refuse. */
export function diagramProblems(diagram: Diagram): string[] {
  const problems: string[] = [];
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(diagram.name)) {
    problems.push(`name "${diagram.name}": lowercase words joined by hyphens`);
  }
  if (diagram.title.trim() === '') problems.push('no title');
  if (!/[.!?]$/.test(diagram.description.trim())) {
    problems.push('description: sentences, ending with a full stop');
  }
  const check = (which: string, layout: Layout, max: number) => {
    if (layout.width > max) problems.push(`${which}: ${layout.width}px wide, past ${max}px`);
    const drawing = drawLayout(layout);
    for (const value of drawing.overflows) problems.push(`${which}: "${value}" may not fit`);
    for (const value of drawing.outside) problems.push(`${which}: ${value} reaches past the edge`);
  };
  check('wide', diagram.wide, WIDE_MAX);
  if (diagram.narrow !== undefined) {
    check('narrow', diagram.narrow, NARROW_MAX);
  } else if (diagram.wide.width > NARROW_MAX) {
    problems.push(`no narrow layout, and wide (${diagram.wide.width}px) is wider than a phone's`);
  }
  return problems;
}
