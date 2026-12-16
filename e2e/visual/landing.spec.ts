import type { Locator, Page } from '@playwright/test';

import { expect, rest, shoot, shootElement, test } from './setup';

/**
 * The landing page, under reduced motion: its loops (the fan's sway, the
 * example card's typing, the two windows' story) rest on their final states,
 * the same in every run. motion.spec.ts covers the motion itself.
 */
async function openLanding(page: Page) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await rest(page);
}

function hero(page: Page) {
  return page.getByRole('region', { name: 'Just start typing.' });
}

test('the hero at rest', async ({ page }) => {
  await openLanding(page);
  await shoot(page, 'landing-hero');
});

/** Which card control the pointer is over, if any, and whether it is over the fan. */
function hovered(page: Page) {
  return page.evaluate(() => {
    const element = [...document.querySelectorAll(':hover')].at(-1);
    const card = element?.closest(
      '[data-testid="import-card"], [data-testid="new-note-card"], [data-testid="example-card"]',
    );
    return {
      card: card?.getAttribute('data-testid') ?? null,
      inFan: card ? 'card' : element?.closest('[data-fan-cards]') ? 'fan' : 'outside',
    };
  });
}

/**
 * The fan's cards overlap and lean, and hovering changes where they sit:
 * hovers the first point of a grid over `area` that lands on `card` (a card
 * test id, or null for the fan alone) once the fan has moved.
 */
async function hoverFan(page: Page, card: string | null, area: Locator) {
  const box = (await area.boundingBox())!;
  const points: [number, number][] = [];
  if (card === null) {
    // Probe the outer rim of the fan first so spreading cards never slide under the pointer.
    for (const y of [4, box.height - 4, 10, box.height - 10]) {
      for (const frac of [0.05, 0.95, 0.5, 0.2, 0.8]) {
        points.push([box.x + box.width * frac, box.y + y]);
      }
    }
  }
  for (let row = 1; row < 12; row++) {
    for (let column = 1; column < 12; column++) {
      points.push([box.x + (box.width * column) / 12, box.y + (box.height * row) / 12]);
    }
  }
  for (const [x, y] of points) {
    // From the fan at rest, not from a card another hover moved.
    await rest(page);
    await page.mouse.move(x, y);
    // Hover follows the pointer after the next frame: check once it settles.
    await page.waitForTimeout(80);
    const now = await hovered(page);
    if (now.inFan !== 'outside' && now.card === card) {
      return;
    }
  }
  throw new Error(`No point hovers ${card ?? 'the fan alone'}.`);
}

test('the hero fan, hovered and lifted', async ({ page }) => {
  await openLanding(page);
  // Keep hero's scroll position fixed before hovering so shootElement never
  // scrolls cards underneath the stationary pointer on narrow 390px viewports.
  await hero(page).scrollIntoViewIfNeeded();
  const shots: Buffer[] = [];
  const state = async (name: string) => {
    await shootElement(hero(page), name);
    shots.push(await hero(page).screenshot({ animations: 'disabled', caret: 'hide' }));
  };
  // Hovering the fan spreads it without lifting a card.
  await hoverFan(page, null, page.locator('[data-fan-cards]'));
  await state('landing-fan-hovered');
  // Hovering each card lifts it and shows Open (flanking cards tilt New note aside).
  await hoverFan(page, 'import-card', page.getByTestId('import-card'));
  await state('landing-fan-import-lifted');
  await hoverFan(page, 'new-note-card', page.getByTestId('new-note-card'));
  await state('landing-fan-new-lifted');
  await hoverFan(page, 'example-card', page.getByTestId('example-card'));
  await state('landing-fan-example-lifted');
  // Four different states, never duplicates.
  for (let i = 0; i < shots.length; i++) {
    for (let j = i + 1; j < shots.length; j++) {
      expect(shots[i]!.equals(shots[j]!)).toBe(false);
    }
  }
});

test('the two windows, at the end of the story', async ({ page }) => {
  await openLanding(page);
  const section = page.getByRole('region', { name: 'Start a note. Share it. Type together.' });
  await section.scrollIntoViewIfNeeded();
  await expect(page.getByTestId('how-steps').getByRole('listitem').nth(2)).toHaveClass(/is-on/);
  await shootElement(section, 'landing-two-windows');
});

for (const [index, title] of [
  'Live cursors',
  'Blame',
  'Offline, then merge',
  'AI as a collaborator',
].entries()) {
  test(`the feature tab ${title}`, async ({ page }) => {
    await openLanding(page);
    const section = page.getByRole('region', { name: 'Lexical with Yjs 14, up close.' });
    const tab = section.getByRole('tab', { name: new RegExp(`^${title}`) });
    await tab.click();
    await rest(page);
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await shootElement(section, `landing-feature-${index + 1}`);
  });
}

test('the sections below: developers, questions, the ending and the footer', async ({ page }) => {
  await openLanding(page);
  await shootElement(
    page.getByRole('region', { name: 'Read the code that matters.' }),
    'landing-developers',
  );
  await shootElement(page.getByRole('region', { name: 'Questions' }), 'landing-questions');
  await shootElement(
    page.getByRole('region', { name: 'Try it, then see how it works.' }),
    'landing-ending',
  );
  await shootElement(page.getByRole('contentinfo'), 'landing-footer');
});

test('the whole page', async ({ page }) => {
  await openLanding(page);
  await expect(page.getByTestId('example-card')).toContainText('Send the agenda');
  await shoot(page, 'landing-whole', { fullPage: true });
});

/**
 * Your recent notes (D30), as a returning visitor sees them: eight notes,
 * the example among them, all opened within the week so their times read the
 * same in every run.
 */
const MINUTE = 60_000;
const RECENT = [
  [
    'k3Jd9xQm2pLwTr5vB8nYcA',
    'Q4 planning notes',
    'Ship recent notes, then the docs inspector. Ana owns the relay alarms.',
    12 * MINUTE,
  ],
  [
    'Vt7bN2cRf8ZaHe3kP0sWqQ',
    'Team offsite, May 14',
    'Plan for the day. Everyone can edit; share the link to invite.',
    3 * 60 * MINUTE,
    true,
  ],
  [
    'Hq4sW9eLm1TyUo6jD2xFrg',
    'Lisbon trip',
    'Flights on the 14th. Book the tram tour and the fado dinner.',
    26 * 60 * MINUTE,
  ],
  [
    'Rp6mA3kDx5GuLi9cN7zVhw',
    'Yjs 14 migration checklist',
    'Attributions in blame, layout 1 moves, drop the old provider.',
    2 * 1440 * MINUTE,
  ],
  [
    'Zc8nE1jYw4ObMa2tR5uKeA',
    'Standup, Tuesday',
    'Gerard: sync diff landed. Ana: Durable Object eviction tests.',
    4 * 1440 * MINUTE,
  ],
  ['Mb2xT7qWe9RsYu4iO1pLkg', 'Untitled note', '', 5 * 1440 * MINUTE],
  [
    'Pf5gH8jKl3ZxCv6bN9mQwA',
    'Pancake recipe',
    '2 cups flour, 1 tbsp sugar, a pinch of salt.',
    6 * 1440 * MINUTE,
  ],
  [
    'Wd1sA4fGh7JkL0zXc3vBnQ',
    'Reading list',
    'Local-first software, the Yjs 14 notes, CRDTs for text.',
    6 * 1440 * MINUTE + 60 * MINUTE,
  ],
] as const;

async function openLandingWithRecent(page: Page) {
  await page.addInitScript(
    (list) => {
      const now = Date.now();
      localStorage.setItem(
        'jot:recent',
        JSON.stringify({
          entries: list.map(([id, title, excerpt, ago, example]) => ({
            id,
            title,
            excerpt,
            openedAt: now - ago,
            ...(example ? { example: true } : {}),
          })),
          removed: {},
          clearedAt: 0,
        }),
      );
    },
    RECENT as unknown as [string, string, string, number, boolean?][],
  );
  await openLanding(page);
}

function recent(page: Page) {
  return page.getByTestId('recent-notes');
}

/** The section with a margin, so the times and buttons at its right edge show whole. */
async function shootRecent(page: Page, name: string) {
  const section = recent(page);
  await section.scrollIntoViewIfNeeded();
  const box = (await section.boundingBox())!;
  const margin = 12;
  await shoot(page, name, {
    clip: {
      x: box.x - margin,
      y: box.y - margin,
      width: box.width + 2 * margin,
      height: box.height + 2 * margin,
    },
  });
}

test('your recent notes', async ({ page }) => {
  await openLandingWithRecent(page);
  await shoot(page, 'landing-recent-first-screen');
  await shootRecent(page, 'landing-recent');
});

test('your recent notes: hovered, all of them, and clearing', async ({ page }) => {
  await openLandingWithRecent(page);
  const section = recent(page);
  await section.scrollIntoViewIfNeeded();
  await section.getByTestId('recent-note').nth(2).hover();
  await shootRecent(page, 'landing-recent-hovered');
  await rest(page);
  await section.getByRole('button', { name: 'Show all 8' }).click();
  await shootRecent(page, 'landing-recent-all');
  await section.getByRole('button', { name: 'Clear all' }).click();
  await rest(page);
  await shootRecent(page, 'landing-recent-clear');
});
