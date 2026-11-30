/** The parts of the provider the page's network listeners drive. */
export interface NetworkProvider {
  wsconnected: boolean;
  wsconnecting: boolean;
  connect(): void;
  disconnect(): void;
}

export interface NetworkOptions {
  provider: NetworkProvider;
  /** Work offline is on: the person disconnected on purpose. */
  workOffline: () => boolean;
  /** Some local edit has not been acknowledged by the server. */
  hasUnsaved: () => boolean;
}

/**
 * The page's network listeners, on `target` (the window):
 *
 * - `online`: reconnect at once, unless the person chose Work offline.
 * - `offline`: believe the browser and close the socket now. A dead socket is
 *   otherwise noticed only by the provider's message timeout, about 45 s
 *   later, while the pill says all is well and closing the tab loses what was
 *   typed (J-001). The provider then retries with backoff; edits wait as for
 *   any lost connection. A wrong `offline` costs one reconnect.
 * - `beforeunload`: edits the server has not acknowledged are lost with the
 *   page (D13), so ask before leaving while there are any.
 *
 * Returns a function that removes them.
 */
export function listenToNetwork(
  target: Pick<Window, 'addEventListener' | 'removeEventListener'>,
  { provider, workOffline, hasUnsaved }: NetworkOptions,
): () => void {
  const onOnline = () => {
    if (!provider.wsconnected && !workOffline()) {
      provider.disconnect();
      provider.connect();
    }
  };
  const onOffline = () => {
    if (provider.wsconnected || provider.wsconnecting) {
      provider.disconnect();
      if (!workOffline()) {
        provider.connect();
      }
    }
  };
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    if (hasUnsaved()) {
      event.preventDefault();
      // Older Safari and Firefox ask only when returnValue is set.
      event.returnValue = true;
    }
  };
  target.addEventListener('online', onOnline);
  target.addEventListener('offline', onOffline);
  target.addEventListener('beforeunload', onBeforeUnload);
  return () => {
    target.removeEventListener('online', onOnline);
    target.removeEventListener('offline', onOffline);
    target.removeEventListener('beforeunload', onBeforeUnload);
  };
}
