/**
 * Where the review card goes (D39), so it never covers the lines after the
 * suggestion: beside the text when the window has room on the right; under
 * the suggestion's line only when no text follows it; otherwise above the
 * line. Only when neither fits (the line sits at the very top of the window,
 * with text after it) does it go under the line, and then it lets presses
 * through to the text except on its buttons.
 */

export interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export type CardMode = 'beside' | 'below' | 'above' | 'over';

export interface CardPlace {
  mode: CardMode;
  /** In the surface's coordinates. */
  top: number;
  left: number;
  width: number;
}

export const CARD_WIDTH = 320;
const MIN_BESIDE_WIDTH = 240;
const GAP = 8;
const SIDE_GAP = 24;
const EDGE = 8;

/**
 * `line`: the suggestion's first line box; `surface`: the note's text surface;
 * `textBottom`: the bottom of the note's last line; all in window
 * coordinates. `cardHeight`: the card's height at `CARD_WIDTH` (or a guess).
 */
export function placeCard({
  line,
  surface,
  textBottom,
  viewportWidth,
  cardHeight,
  topLimit = EDGE,
  bottomLimit = Number.POSITIVE_INFINITY,
}: {
  line: Box;
  surface: Box;
  textBottom: number;
  viewportWidth: number;
  cardHeight: number;
  /** The highest a card may go in the window (below the top bar). */
  topLimit?: number;
  /** The lowest its bottom may go (above the dock). */
  bottomLimit?: number;
}): CardPlace {
  /** A top inside the window's free band, as far as the card's height allows. */
  const clampTop = (top: number) => Math.max(topLimit, Math.min(top, bottomLimit - cardHeight));
  const toSurface = (top: number, left: number, width: number, mode: CardMode): CardPlace => ({
    mode,
    top: top - surface.top,
    left: left - surface.left,
    width,
  });
  // Beside: the margin right of the text holds the card.
  const margin = viewportWidth - surface.right - SIDE_GAP - EDGE;
  if (margin >= MIN_BESIDE_WIDTH) {
    const width = Math.min(CARD_WIDTH, margin);
    return toSurface(clampTop(line.top - 6), surface.right + SIDE_GAP, width, 'beside');
  }
  const width = Math.min(CARD_WIDTH, viewportWidth - 2 * EDGE);
  // Inside the window horizontally, from the suggestion's start.
  const left = Math.max(EDGE, Math.min(line.left, viewportWidth - width - EDGE));
  // Under the line, where nothing follows it and the dock leaves room.
  if (line.bottom >= textBottom - 2 && line.bottom + GAP + cardHeight <= bottomLimit) {
    return toSurface(line.bottom + GAP, left, width, 'below');
  }
  // Above the line, when the window has room above it.
  const above = line.top - GAP - cardHeight;
  if (above >= topLimit) {
    return toSurface(above, left, width, 'above');
  }
  return toSurface(clampTop(line.bottom + GAP), left, width, 'over');
}
