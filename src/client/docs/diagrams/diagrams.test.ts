/// <reference types="node" />
import { readFileSync } from 'node:fs';

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { DocsDiagram } from './Diagram';
import { diagramProblems, drawLayout, fits, NARROW_MAX, TEXT_SIZE, WIDE_MAX } from './draw';
import { DIAGRAMS } from './index';

describe('the docs diagrams (D47)', () => {
  it('have unique names', () => {
    expect(new Set(DIAGRAMS.map((diagram) => diagram.name)).size).toBe(DIAGRAMS.length);
  });

  for (const diagram of DIAGRAMS) {
    describe(diagram.name, () => {
      it('fit their column, keep their text in its shapes and inside the drawing', () => {
        expect(diagramProblems(diagram)).toEqual([]);
        expect(diagram.wide.width).toBeLessThanOrEqual(WIDE_MAX);
        expect((diagram.narrow ?? diagram.wide).width).toBeLessThanOrEqual(NARROW_MAX);
      });

      it('render each layout as an image named by its title and described by its description', () => {
        const html = renderToStaticMarkup(createElement(DocsDiagram, { diagram }));
        const svgs = [...html.matchAll(/<svg\b[^>]*>/g)].map(([tag]) => tag);
        expect(svgs).toHaveLength(diagram.narrow === undefined ? 1 : 2);
        for (const svg of svgs) {
          expect(svg).toContain('role="img"');
          expect(svg).toContain(`aria-label="${escape(diagram.title)}"`);
          const describedBy = /aria-describedby="([^"]+)"/.exec(svg)?.[1];
          expect(html).toContain(`<desc id="${describedBy}">${escape(diagram.description)}</desc>`);
        }
        // Every arrow points at its own drawing's head, whose id no other drawing uses.
        const heads = [...html.matchAll(/<marker id="([^"]+)"/g)].map(([, id]) => id);
        expect(new Set(heads).size).toBe(heads.length);
        for (const [, id] of html.matchAll(/marker-end="url\(#([^)]+)\)"/g)) {
          expect(heads).toContain(id);
        }
      });
    });
  }
});

describe('the drawing kit', () => {
  it('finds text too wide for its shape, and shapes past the edge', () => {
    const drawing = drawLayout({
      width: 100,
      height: 60,
      place(d) {
        d.box(0, 0, 100, 60, 'Fits', ['a line much too long for a box this narrow']);
        d.arrow([
          [50, 30],
          [130, 30],
        ]);
      },
    });
    expect(drawing.overflows).toEqual(['a line much too long for a box this narrow']);
    expect(drawing.outside).toEqual([
      'text "a line much too long for a box this narrow"',
      'an arrow',
    ]);
  });

  it('measures as wide as the widest fallback font, 0.56em a glyph', () => {
    expect(fits('x'.repeat(10), 10, 57)).toBe(true);
    expect(fits('x'.repeat(10), 10, 55)).toBe(false);
  });

  it('draws areas and boxes first, then edges, then the labels over them', () => {
    const { shapes } = drawLayout({
      width: 300,
      height: 200,
      place(d) {
        d.group(0, 0, 300, 200, 'Group');
        d.arrow(
          [
            [10, 100],
            [290, 100],
          ],
          { text: 'label', at: [20, 92], inside: true },
        );
        d.box(100, 80, 100, 60, 'Box');
      },
    });
    const order = shapes.map((shape) =>
      shape.kind === 'text' ? `${shape.kind}:${shape.role}` : shape.kind,
    );
    expect(order).toEqual([
      'rect',
      'rect',
      'text:title',
      'edge',
      'text:group-title',
      'text:edge-label-inside',
    ]);
  });

  it('styles text at the sizes the fit check measures', () => {
    // Diagram.tsx writes the sizes as literals, which StyleX needs; they must be these.
    const source = readFileSync(new URL('./Diagram.tsx', import.meta.url), 'utf8');
    const sizes = Object.fromEntries(
      [...source.matchAll(/'?([\w-]+)'?: \{\s*fontSize: ([\d.]+)/g)].map(([, role, size]) => [
        role,
        Number(size),
      ]),
    );
    expect(sizes).toEqual(TEXT_SIZE);
  });
});

function escape(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
}
