import type { ReadonlySignal } from '@lexical/extension';

/** The parts of the provider the page's network listeners drive. */
export interface NetworkProvider {
  ws: unknown;
  wsconnected: boolean;
  wsconnecting: boolean;
  wsUnsuccessfulReconnects: number;
  shouldConnect: boolean;
  connect(): void;
  disconnect(): void;
}

type Target = Pick<Window, 'addEventListener' | 'removeEventListener'>;

/**
 * The browser's network events, on `target` (the window). `mayConnect` is
 * false while the page keeps the provider off on purpose: Work offline, or the
 * generation fence (D34).
 *
 * - `online`: reconnect at once, with the backoff reset: a socket now if none
 *   is open (should it fail at once, its retry can briefly overlap the
 *   provider's pending one, until either connects), else the attempt in flight
 *   is closed and its retry comes in 200 ms.
 * - `offline`: believe the browser and close the socket now. A dead socket is
 *   otherwise noticed only by the provider's message timeout, about 45 s
 *   later, while the pill says all is well and closing the tab loses what was
 *   typed (J-001). The close schedules the provider's retry with backoff, and
 *   that one loop keeps trying; edits wait as for any lost connection. A
 *   wrong `offline` costs one reconnect.
 *
 * Returns a function that removes them.
 */
export function listenToNetwork(
  target: Target,
  provider: NetworkProvider,
  mayConnect: () => boolean,
): () => void {
  const onOnline = () => {
    if (provider.wsconnected || !mayConnect()) {
      return;
    }
    provider.wsUnsuccessfulReconnects = 0;
    if (provider.ws === null) {
      provider.connect();
    } else {
      provider.disconnect();
      provider.shouldConnect = true;
    }
  };
  const onOffline = () => {
    if (provider.wsconnected || provider.wsconnecting) {
      provider.disconnect();
      // Not connect(): it would open a socket now, beside the retry the close
      // already scheduled, and the two would keep retrying side by side.
      provider.shouldConnect = mayConnect();
    }
  };
  target.addEventListener('online', onOnline);
  target.addEventListener('offline', onOffline);
  return () => {
    target.removeEventListener('online', onOnline);
    target.removeEventListener('offline', onOffline);
  };
}

/**
 * Asks before the page goes away while `unsaved` (an edit the server has not
 * acknowledged, lost with the page: D13). The `beforeunload` listener is there
 * only while it is true, so the page stays eligible for the back/forward cache
 * otherwise. Browsers decide whether to ask: not before the person has
 * interacted with the page, and never in iOS Safari.
 *
 * Returns a function that removes it.
 */
export function guardLeave(target: Target, unsaved: ReadonlySignal<boolean>): () => void {
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    if (unsaved.peek()) {
      event.preventDefault();
      // Older Safari and Firefox ask only when returnValue is set.
      event.returnValue = true;
    }
  };
  let listening = false;
  const stop = unsaved.subscribe((now) => {
    if (now && !listening) {
      target.addEventListener('beforeunload', onBeforeUnload);
    } else if (!now && listening) {
      target.removeEventListener('beforeunload', onBeforeUnload);
    }
    listening = now;
  });
  return () => {
    stop();
    target.removeEventListener('beforeunload', onBeforeUnload);
  };
}
