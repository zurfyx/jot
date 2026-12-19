import { runInNewContext } from 'node:vm';

import { describe, expect, it } from 'vitest';

import { SITE_URL } from '../src/client/site';
import { ANALYTICS_TOKEN, beaconCount, beaconLoader, BEACON_SRC, withBeacon } from './analytics';

/** The host the build gates on: the site's own. */
const HOST = new URL(SITE_URL).hostname;

/** Runs the loader as a page on `hostname` would, and returns the scripts it added. */
function run(hostname: string): Record<string, unknown>[] {
  const added: Record<string, unknown>[] = [];
  const script = beaconLoader(HOST)
    .replace(/^<script[^>]*>/, '')
    .replace(/<\/script>$/, '');
  runInNewContext(script, {
    location: { hostname },
    document: {
      createElement: () => {
        const element: Record<string, unknown> = {};
        element.setAttribute = (name: string, value: string) => {
          element[name] = value;
        };
        return element;
      },
      body: { appendChild: (element: Record<string, unknown>) => added.push(element) },
    },
  });
  return added;
}

describe('analytics (D48)', () => {
  it("adds the beacon, with the site's token, on the site's host", () => {
    for (const host of [HOST, `${HOST}.`]) {
      const [beacon, ...rest] = run(host);
      expect(rest, host).toEqual([]);
      expect(beacon, host).toMatchObject({ src: BEACON_SRC });
      expect(JSON.parse(String(beacon!['data-cf-beacon']))).toEqual({ token: ANALYTICS_TOKEN });
    }
  });

  it('adds nothing on a Preview, wrangler dev or the tests', () => {
    for (const host of ['main-jot.rovira.workers.dev', '127.0.0.1', 'localhost', 'rovira.sh']) {
      expect(run(host), host).toEqual([]);
    }
  });

  it('puts the loader once, last in the body, keeping a $ in the page as it is', () => {
    const html = withBeacon("<html><body><p>$' and $&</p></body></html>", HOST);
    expect(beaconCount(html)).toBe(1);
    expect(html.startsWith("<html><body><p>$' and $&</p>")).toBe(true);
    expect(() => withBeacon('<html><body></body><body></body></html>', HOST)).toThrow(
      /single <\/body>/,
    );
  });

  it("doesn't count a page that only names the beacon in its text", () => {
    expect(beaconCount(`<p>${BEACON_SRC}</p><code>&lt;script data-jot-analytics&gt;</code>`)).toBe(
      0,
    );
  });
});
