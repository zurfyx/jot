import { describe, expect, it } from 'vitest';

import { CARD_WIDTH, placeCard } from './place';

/** A 616px text column at 1440 (its left at 412), and a line of it. */
const surface = { top: 80, bottom: 700, left: 412, right: 1028 };
const line = (top: number, left = 500) => ({ top, bottom: top + 30, left, right: left + 60 });

describe('placing the review card (D39)', () => {
  it('goes beside the text when the window has room on the right', () => {
    const place = placeCard({
      line: line(300),
      surface,
      textBottom: 600,
      viewportWidth: 1440,
      cardHeight: 110,
    });
    expect(place.mode).toBe('beside');
    expect(place.left).toBe(surface.right - surface.left + 24);
    expect(place.width).toBe(CARD_WIDTH);
    // Level with the line, never over the text column.
    expect(place.top).toBe(300 - 6 - surface.top);
  });

  it('narrows beside a narrower margin, and leaves it below its minimum', () => {
    const narrow = { ...surface, left: 332, right: 948 }; // 1280 wide
    const at1280 = placeCard({
      line: line(300),
      surface: narrow,
      textBottom: 600,
      viewportWidth: 1280,
      cardHeight: 110,
    });
    expect(at1280.mode).toBe('beside');
    expect(at1280.width).toBe(1280 - 948 - 24 - 8);
    const phone = { top: 68, bottom: 700, left: 20, right: 370 };
    expect(
      placeCard({
        line: line(300, 40),
        surface: phone,
        textBottom: 600,
        viewportWidth: 390,
        cardHeight: 110,
      }).mode,
    ).not.toBe('beside');
  });

  it('on a phone: under the last line, above a line that text follows, on screen', () => {
    const phone = { top: 68, bottom: 700, left: 20, right: 370 };
    const last = placeCard({
      line: line(300, 300),
      surface: phone,
      textBottom: 330,
      viewportWidth: 390,
      cardHeight: 110,
    });
    expect(last.mode).toBe('below');
    expect(last.top).toBe(330 + 8 - phone.top);
    // Inside the window: 390 - 8 - 320 = 62 at most.
    expect(last.left + phone.left).toBe(62);
    expect(last.width).toBe(CARD_WIDTH);

    const followed = placeCard({
      line: line(300, 30),
      surface: phone,
      textBottom: 600,
      viewportWidth: 390,
      cardHeight: 110,
    });
    expect(followed.mode).toBe('above');
    // Its bottom stays clear of the line.
    expect(followed.top + phone.top + 110).toBeLessThanOrEqual(300 - 8);
    expect(followed.left + phone.left).toBe(30);
  });

  it('lets presses through when a line at the top has text after it', () => {
    const phone = { top: 68, bottom: 700, left: 20, right: 370 };
    const place = placeCard({
      line: line(100, 30),
      surface: phone,
      textBottom: 600,
      viewportWidth: 390,
      cardHeight: 110,
      topLimit: 60,
    });
    expect(place.mode).toBe('over');
  });

  it('fits a window narrower than the card', () => {
    const tiny = { top: 68, bottom: 700, left: 10, right: 290 };
    const place = placeCard({
      line: line(300, 20),
      surface: tiny,
      textBottom: 330,
      viewportWidth: 300,
      cardHeight: 110,
    });
    expect(place.width).toBe(284);
    expect(place.left + tiny.left).toBe(8);
  });

  it('keeps clear of the dock: a last line near the bottom gets the card above, and beside stays in the band', () => {
    const phone = { top: 68, bottom: 900, left: 20, right: 370 };
    const nearDock = placeCard({
      line: line(700, 30),
      surface: phone,
      textBottom: 730,
      viewportWidth: 390,
      cardHeight: 110,
      topLimit: 60,
      bottomLimit: 770,
    });
    expect(nearDock.mode).toBe('above');
    const wide = placeCard({
      line: line(20),
      surface,
      textBottom: 600,
      viewportWidth: 1440,
      cardHeight: 110,
      topLimit: 60,
      bottomLimit: 820,
    });
    expect(wide.mode).toBe('beside');
    expect(wide.top + surface.top).toBe(60);
    const squeezed = placeCard({
      line: line(100, 30),
      surface: phone,
      textBottom: 800,
      viewportWidth: 390,
      cardHeight: 110,
      topLimit: 60,
      bottomLimit: 200,
    });
    expect(squeezed.mode).toBe('over');
    expect(squeezed.top + phone.top + 110).toBeLessThanOrEqual(200);
  });
});
