# D48: Cloudflare Web Analytics, loaded by the build on jot.rovira.sh only

Status: `DECIDED` (2026-12-18)

## Context

jot.rovira.sh counts its visits with Cloudflare Web Analytics: page views and Core Web
Vitals, without cookies or personal data. The rovira.sh zone can add the beacon to every
HTML answer by itself, but that reaches every site in the zone, and a site that must not
have it can only opt out by marking its HTML `no-transform`, which also turns off
Cloudflare's compression. The other sites in the zone carry their own beacon, so the zone
adds none, and jot carries its own too.

## Decision

- **The build adds the beacon.** `scripts/prerender.ts` puts one small inline script last in
  the body of the template every page is made from: the landing page, the docs, the 404
  page and the note's shell. As the page is read, it adds Cloudflare's beacon
  (`static.cloudflareinsights.com/beacon.min.js`) when the page's host is the site's own
  (`siteUrl`'s), and nothing anywhere else.
- **One token, in one file.** `scripts/analytics.ts` holds the site's token (the rovira.sh
  site in Web Analytics, set to JS Snippet installation, so its history stays) and the
  loader. The build fails unless every HTML file it writes carries exactly one loader.
- **The same numbers as before.** The beacon counts every page, notes included, and follows
  the app's own navigation, as the zone's automatic setup did.

## Why

- A Preview, `wrangler dev` and the tests load nothing from outside and count nothing: the
  production tests stay offline, and the numbers are the site's visitors only.
- In the template, the beacon cannot be left off a page or added twice, and the zone needs
  no setting that changes other sites' HTML.
- What the beacon sends was measured, not assumed: each report carries the page's address
  without its fragment, so a snapshot's note (`/s#…`, D46) never leaves the browser. A
  note's path (`/n/<id>`) is reported, as it was, to Cloudflare, which already holds the
  note, and is seen in the dashboard by the site's owner only.

## Consequences

- The beacon loads where the automatic setup put it, at the end of the page, so D33's
  account of what shares the bandwidth on the first paint is unchanged, and the Core Web
  Vitals it measures are the same.
- Visitors from the EU are counted, as on the owner's other sites: the snippet cannot leave
  them out as the zone's automatic setup could. It sets no cookie and collects nothing that
  identifies a person.
- A new page made outside the template has to call `withBeacon`, or the build fails.
