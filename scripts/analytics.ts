/**
 * Cloudflare Web Analytics on jot.rovira.sh (D48): page views and Core Web
 * Vitals, no cookies. Every page the build writes carries one small loader
 * that adds Cloudflare's beacon, as the page is read, only when it is served
 * from the site's own host, so a Preview, `wrangler dev` and the tests count
 * nothing and load nothing from outside. The token is the site's, from the
 * dashboard (Web Analytics, rovira.sh, JS Snippet installation); it is public
 * by design.
 */

export const ANALYTICS_TOKEN = '8ee2fd9162b6439782a76b452020c4c2';
export const BEACON_SRC = 'https://static.cloudflareinsights.com/beacon.min.js';

/** The loader's opening tag, which marks it: a page's text can't contain it unescaped. */
const LOADER_TAG = '<script data-jot-analytics>';

/** The inline script that adds the beacon when the page's host is `host`. */
export function beaconLoader(host: string): string {
  const config = JSON.stringify({ token: ANALYTICS_TOKEN });
  return [
    LOADER_TAG,
    `      // Cloudflare Web Analytics, on ${host} only (D48).`,
    `      if (location.hostname.replace(/\\.$/, '') === ${JSON.stringify(host)}) {`,
    "        var beacon = document.createElement('script');",
    `        beacon.src = ${JSON.stringify(BEACON_SRC)};`,
    `        beacon.setAttribute('data-cf-beacon', ${JSON.stringify(config)});`,
    '        document.body.appendChild(beacon);',
    '      }',
    '    </script>',
  ].join('\n');
}

/** How many analytics loaders `html` carries. */
export function beaconCount(html: string): number {
  return html.split(LOADER_TAG).length - 1;
}

/** `html` with the loader as the last thing in its body. */
export function withBeacon(html: string, host: string): string {
  if (html.split('</body>').length !== 2) {
    throw new Error('analytics: the page has no single </body> to add the beacon before.');
  }
  // A function, so a `$` in the loader is never read as a replacement pattern.
  return html.replace('</body>', () => `  ${beaconLoader(host)}\n  </body>`);
}
