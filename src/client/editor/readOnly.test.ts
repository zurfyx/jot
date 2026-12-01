import { describe, expect, it } from 'vitest';

import { readOnlyMessage } from './readOnly';

describe('the read-only banner', () => {
  it('names a newer jot for a newer schema, layout, feature or node set, the common case', () => {
    for (const cause of [
      { code: 'schema-newer', schemaVersion: 2 } as const,
      { code: 'layout-newer', layout: 5 } as const,
      null,
    ]) {
      expect(readOnlyMessage(cause)).toMatch(/newer version of jot; reload to edit/);
    }
  });

  it('asks to copy first, then reload, when the editor holds a change the note can’t keep', () => {
    expect(readOnlyMessage({ code: 'unstorable-change', type: 'paragraph' })).toMatch(
      /can’t be saved by this version of jot\. Copy what you need, then reload/,
    );
  });

  it('promises no reload for content or records this release can’t read', () => {
    for (const code of ['unreadable-content', 'malformed-record', 'unsupported-doc'] as const) {
      const text = readOnlyMessage({ code } as Parameters<typeof readOnlyMessage>[0]);
      expect(text).toMatch(/can’t read part of this note\. Copy what you need\.$/);
      expect(text).not.toMatch(/reload/);
    }
  });

  it('says an older layout is being upgraded', () => {
    expect(readOnlyMessage({ code: 'layout-older', layout: 3 } as never)).toMatch(
      /being upgraded; reload to edit/,
    );
  });
});
