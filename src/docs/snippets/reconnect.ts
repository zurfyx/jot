import type { WebsocketProvider } from '@y/websocket';

/**
 * Believe the browser's network events, unless the person chose to work
 * offline. Offline: close the socket now, rather than when the provider's
 * timeout notices the silence (about 45 s); the provider then retries with
 * backoff. Online: skip the wait and reconnect at once; sync step 1 and 2 then
 * exchange whatever either side wrote while apart.
 */
export function followTheNetwork(provider: WebsocketProvider, workOffline: () => boolean) {
  const onOffline = () => {
    if (provider.wsconnected || provider.wsconnecting) {
      provider.disconnect(); // the close schedules the provider's retry
      provider.shouldConnect = !workOffline(); // and this lets it run
    }
  };
  const onOnline = () => {
    if (!provider.wsconnected && !workOffline()) {
      provider.disconnect();
      provider.connect();
    }
  };
  window.addEventListener('offline', onOffline);
  window.addEventListener('online', onOnline);
  return () => {
    window.removeEventListener('offline', onOffline);
    window.removeEventListener('online', onOnline);
  };
}
