import * as stylex from '@stylexjs/stylex';

import { colors, docs, fonts } from '../../theme/tokens.stylex';
import type { DocsTint } from '../pages';
import { drawLayout, type Diagram, type Layout, type Shape, type TextRole } from './draw';

/**
 * A diagram in a docs page (D47): its wide drawing, and where the column is narrower its narrow
 * one (a phone's, or a small window's beside the nav), each an SVG
 * the prerender writes into the page (D31). Both carry the diagram's title as their accessible
 * name and its description as their `<desc>`; the one a screen doesn't show is `display: none`,
 * so assistive technology meets one. Every colour is a token, so dark mode needs nothing here.
 */
export function DocsDiagram({ diagram }: { diagram: Diagram }) {
  const { name, narrow, wide } = diagram;
  return (
    <figure data-diagram={name} {...stylex.props(styles.figure)}>
      <Drawing diagram={diagram} id={`diagram-${name}-wide`} layout={wide} show={styles.wideOnly} />
      <Drawing
        diagram={diagram}
        id={`diagram-${name}-narrow`}
        layout={narrow}
        show={styles.narrowOnly}
      />
    </figure>
  );
}

function Drawing({
  diagram,
  id,
  layout,
  show,
}: {
  diagram: Diagram;
  id: string;
  layout: Layout;
  show: stylex.StyleXStyles;
}) {
  const { width, height, shapes } = drawLayout(layout);
  const head = `${id}-head`;
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      role="img"
      aria-label={diagram.title}
      aria-describedby={`${id}-desc`}
      data-layout={id.endsWith('-narrow') ? 'narrow' : 'wide'}
      {...stylex.props(styles.svg, show)}
    >
      <desc id={`${id}-desc`}>{diagram.description}</desc>
      <defs>
        <marker
          id={head}
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="7"
          markerHeight="7"
          orient="auto-start-reverse"
        >
          <path d="M0 0 L10 5 L0 10 z" {...stylex.props(styles.head)} />
        </marker>
      </defs>
      {shapes.map((shape, i) => (
        <ShapeOf key={i} shape={shape} head={head} />
      ))}
    </svg>
  );
}

function ShapeOf({ shape, head }: { shape: Shape; head: string }) {
  switch (shape.kind) {
    case 'rect':
      return (
        <rect
          x={shape.x}
          y={shape.y}
          width={shape.w}
          height={shape.h}
          rx={shape.rx}
          {...stylex.props(
            RECT[shape.role],
            shape.tint !== undefined && shape.role === 'box' && TINT_FILL[shape.tint],
          )}
        />
      );
    case 'path':
      return <path d={shape.d} {...stylex.props(shape.role === 'store' ? RECT.box : styles.rim)} />;
    case 'dot':
      return (
        <rect
          x={shape.x}
          y={shape.y}
          width={7}
          height={7}
          rx={2}
          {...stylex.props(DOT[shape.tint])}
        />
      );
    case 'text':
      return (
        <text
          x={shape.x}
          y={shape.y}
          textAnchor={shape.anchor === 'start' ? undefined : shape.anchor}
          {...stylex.props(styles.text, TEXT[shape.role])}
        >
          {shape.value}
        </text>
      );
    case 'edge':
      return (
        <path
          d={shape.d}
          markerEnd={shape.head ? `url(#${head})` : undefined}
          {...stylex.props(styles.edge)}
        />
      );
  }
}

// The layout follows the docs' column, not the window: beside the nav, the
// column is narrower than a wide drawing (WIDE, 720px) in a window under about
// 1100px, and a phone's under 860px.
const NARROW = '@container (max-width: 719.98px)';

const styles = stylex.create({
  figure: {
    containerType: 'inline-size',
    marginTop: 22,
    marginInline: 0,
    marginBottom: 26,
  },
  // Never wider than drawn, so its text keeps its size.
  svg: {
    display: 'block',
    maxWidth: '100%',
    height: 'auto',
    overflow: 'visible',
  },
  wideOnly: { display: { default: 'block', [NARROW]: 'none' } },
  narrowOnly: { display: { default: 'none', [NARROW]: 'block' } },
  text: {
    fontFamily: fonts['--sans'],
  },
  rim: {
    fill: 'none',
    stroke: colors['--rule-strong'],
  },
  edge: {
    fill: 'none',
    stroke: docs['--docs-diagram-edge'],
    strokeWidth: 1.4,
  },
  head: {
    fill: docs['--docs-diagram-edge'],
  },
});

const RECT = stylex.create({
  group: { fill: docs['--docs-diagram-group'], stroke: colors['--rule-strong'] },
  inner: { fill: 'none', stroke: colors['--rule-strong'], strokeDasharray: '4 4' },
  box: { fill: colors['--bg'], stroke: colors['--rule-strong'] },
  accent: { fill: docs['--docs-callout-bg'], stroke: colors['--accent'] },
  pill: { fill: docs['--docs-callout-bg'], stroke: colors['--accent'] },
});

const TINT_FILL: Record<DocsTint, stylex.StyleXStyles> = stylex.create({
  you: { fill: docs['--docs-tint-you'] },
  ana: { fill: docs['--docs-tint-ana'] },
  ai: { fill: docs['--docs-tint-ai'] },
});

const DOT: Record<DocsTint, stylex.StyleXStyles> = stylex.create({
  you: { fill: colors['--peer-0'] },
  ana: { fill: colors['--peer-1'] },
  ai: { fill: colors['--ai'] },
});

// The sizes are draw.ts's TEXT_SIZE, which its fit check measures with.
// Labels sit on a halo of what is behind them (the page, or a group), so a line passing behind
// one breaks cleanly.
const TEXT: Record<TextRole, stylex.StyleXStyles> = stylex.create({
  'group-title': {
    fontSize: 12.5,
    fontWeight: 600,
    fill: colors['--muted'],
    paintOrder: 'stroke',
    stroke: docs['--docs-diagram-group'],
    strokeWidth: 6,
    strokeLinejoin: 'round',
  },
  title: { fontSize: 13, fontWeight: 600, fill: colors['--ink'] },
  'title-accent': { fontSize: 13, fontWeight: 600, fill: colors['--accent'] },
  line: { fontSize: 12, fill: colors['--muted'] },
  'edge-label': {
    fontSize: 11.5,
    fontWeight: 500,
    fill: colors['--accent'],
    paintOrder: 'stroke',
    stroke: colors['--bg'],
    strokeWidth: 5,
    strokeLinejoin: 'round',
  },
  'edge-label-inside': {
    fontSize: 11.5,
    fontWeight: 500,
    fill: colors['--accent'],
    paintOrder: 'stroke',
    stroke: docs['--docs-diagram-group'],
    strokeWidth: 5,
    strokeLinejoin: 'round',
  },
});
