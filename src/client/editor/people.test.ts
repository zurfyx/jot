import { describe, expect, it } from 'vitest';

import { facepileLabel, initial, visibleFaces } from './people';
import { isCursor } from './RemoteCarets';

describe('people helpers', () => {
  it('slices visible faces to 3 on desktop and 2 on phone with +N overflow', () => {
    const one = ['Gerard'];
    const three = ['Gerard', 'Ana', 'Sam'];
    const six = ['Gerard', 'Ana', 'Sam', 'Lee', 'Kai', 'Mo'];

    expect(visibleFaces(one, false)).toEqual({ shown: ['Gerard'], more: 0 });
    expect(visibleFaces(one, true)).toEqual({ shown: ['Gerard'], more: 0 });

    expect(visibleFaces(three, false)).toEqual({ shown: ['Gerard', 'Ana', 'Sam'], more: 0 });
    expect(visibleFaces(three, true)).toEqual({ shown: ['Gerard', 'Ana'], more: 1 });

    expect(visibleFaces(six, false)).toEqual({ shown: ['Gerard', 'Ana', 'Sam'], more: 3 });
    expect(visibleFaces(six, true)).toEqual({ shown: ['Gerard', 'Ana'], more: 4 });
  });

  it('builds the facepile accessible label', () => {
    expect(facepileLabel(0)).toBe('People and sharing');
    expect(facepileLabel(1)).toBe('People and sharing, 1 online');
    expect(facepileLabel(3)).toBe('People and sharing, 3 online');
  });

  it('extracts Unicode-safe uppercase initials', () => {
    expect(initial('Gerard')).toBe('G');
    expect(initial('  ana')).toBe('A');
    expect(initial('🦊 Fox')).toBe('🦊');
    expect(initial('   ')).toBe('?');
  });

  it('validates awareness cursor payloads defensively', () => {
    expect(isCursor(null)).toBe(false);
    expect(isCursor(undefined)).toBe(false);
    expect(isCursor('cursor')).toBe(false);
    expect(isCursor({ anchor: null, focus: {} })).toBe(false);
    expect(isCursor({ anchor: {}, focus: null })).toBe(false);
    expect(isCursor({ anchor: { type: null }, focus: { type: null } })).toBe(true);
  });
});
