import { signal } from '@lexical/extension';
import { describe, expect, it, vi } from 'vitest';

import { guardLeave, listenToNetwork } from './network';

interface SocketState {
  wsconnected?: boolean;
  wsconnecting?: boolean;
  /** A socket object exists (open, or an attempt in flight). */
  socket?: boolean;
}

/** The provider's socket flags, and what disconnect() and connect() do to them. */
function fakeProvider(state: SocketState = {}) {
  const wsconnected = state.wsconnected ?? true;
  const wsconnecting = state.wsconnecting ?? false;
  const provider = {
    ws: (state.socket ?? (wsconnected || wsconnecting)) ? ({} as unknown) : null,
    wsconnected,
    wsconnecting,
    wsUnsuccessfulReconnects: 4,
    shouldConnect: true,
    connect: vi.fn(() => {
      provider.shouldConnect = true;
      provider.wsconnecting = true;
      provider.ws = {};
    }),
    disconnect: vi.fn(() => {
      // The real one closes the socket, which schedules a retry that opens a
      // new socket only if shouldConnect is true by then.
      provider.shouldConnect = false;
      provider.wsconnected = false;
      provider.wsconnecting = false;
      provider.ws = null;
    }),
  };
  return provider;
}

function setup(state: SocketState = {}, mayConnect = true) {
  const target = new EventTarget();
  const provider = fakeProvider(state);
  const flags = { mayConnect };
  const stop = listenToNetwork(target as unknown as Window, provider, () => flags.mayConnect);
  return { target, provider, flags, stop };
}

/** A `beforeunload` event as the browser sends it; true if the page asked to stay. */
function leave(target: EventTarget): boolean {
  const event = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

describe('listenToNetwork', () => {
  it('closes a connected socket at once when the browser goes offline, and keeps one retry loop', () => {
    const { target, provider } = setup();
    target.dispatchEvent(new Event('offline'));
    expect(provider.disconnect).toHaveBeenCalledTimes(1);
    // The retry the close scheduled reconnects; no second socket opens now.
    expect(provider.shouldConnect).toBe(true);
    expect(provider.connect).not.toHaveBeenCalled();
  });

  it('closes a connecting socket too, and still retries', () => {
    const { target, provider } = setup({ wsconnected: false, wsconnecting: true });
    target.dispatchEvent(new Event('offline'));
    expect(provider.disconnect).toHaveBeenCalledTimes(1);
    expect(provider.shouldConnect).toBe(true);
  });

  it('closes the socket on offline but does not retry while the page keeps it off', () => {
    const { target, provider } = setup({}, false);
    target.dispatchEvent(new Event('offline'));
    expect(provider.disconnect).toHaveBeenCalledTimes(1);
    expect(provider.shouldConnect).toBe(false);
    expect(provider.connect).not.toHaveBeenCalled();
  });

  it('does nothing on offline without a socket', () => {
    const { target, provider } = setup({ wsconnected: false, socket: false });
    target.dispatchEvent(new Event('offline'));
    expect(provider.disconnect).not.toHaveBeenCalled();
  });

  it('connects at once when the browser is back online between retries', () => {
    const { target, provider } = setup({ wsconnected: false, socket: false });
    target.dispatchEvent(new Event('online'));
    expect(provider.connect).toHaveBeenCalledTimes(1);
    expect(provider.disconnect).not.toHaveBeenCalled();
    expect(provider.wsUnsuccessfulReconnects).toBe(0);
  });

  it('closes an attempt in flight when back online and lets its retry run, without a second socket', () => {
    const { target, provider } = setup({ wsconnected: false, wsconnecting: true });
    target.dispatchEvent(new Event('online'));
    expect(provider.disconnect).toHaveBeenCalledTimes(1);
    expect(provider.connect).not.toHaveBeenCalled();
    expect(provider.shouldConnect).toBe(true);
    expect(provider.wsUnsuccessfulReconnects).toBe(0);
  });

  it('does not reconnect on online while the page keeps the provider off', () => {
    const { target, provider } = setup({ wsconnected: false, socket: false }, false);
    target.dispatchEvent(new Event('online'));
    expect(provider.connect).not.toHaveBeenCalled();
    expect(provider.disconnect).not.toHaveBeenCalled();
  });

  it('leaves a connected socket alone when the browser comes online', () => {
    const { target, provider } = setup();
    target.dispatchEvent(new Event('online'));
    expect(provider.disconnect).not.toHaveBeenCalled();
    expect(provider.connect).not.toHaveBeenCalled();
  });

  it('removes both listeners when stopped', () => {
    const { target, provider, stop } = setup();
    stop();
    target.dispatchEvent(new Event('offline'));
    target.dispatchEvent(new Event('online'));
    expect(provider.disconnect).not.toHaveBeenCalled();
    expect(provider.connect).not.toHaveBeenCalled();
  });
});

describe('guardLeave', () => {
  function watch() {
    const target = new EventTarget();
    const add = vi.spyOn(target, 'addEventListener');
    const remove = vi.spyOn(target, 'removeEventListener');
    const unsaved = signal(false);
    const stop = guardLeave(target as unknown as Window, unsaved);
    return { target, add, remove, unsaved, stop };
  }

  it('asks before leaving only while an edit is unacknowledged', () => {
    const { target, unsaved } = watch();
    expect(leave(target)).toBe(false);
    unsaved.value = true;
    expect(leave(target)).toBe(true);
    unsaved.value = false;
    expect(leave(target)).toBe(false);
  });

  it('listens for beforeunload only while needed', () => {
    const { add, remove, unsaved } = watch();
    expect(add).not.toHaveBeenCalled();
    unsaved.value = true;
    unsaved.value = true;
    expect(add).toHaveBeenCalledTimes(1);
    unsaved.value = false;
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('stops asking when stopped', () => {
    const { target, unsaved, stop } = watch();
    unsaved.value = true;
    stop();
    expect(leave(target)).toBe(false);
    unsaved.value = false;
    unsaved.value = true;
    expect(leave(target)).toBe(false);
  });
});
