import { describe, expect, it, vi } from 'vitest';

import { listenToNetwork } from './network';

type SocketState = { wsconnected?: boolean; wsconnecting?: boolean };

function fakeProvider(state: SocketState = {}) {
  const provider = {
    wsconnected: state.wsconnected ?? true,
    wsconnecting: state.wsconnecting ?? false,
    connect: vi.fn(() => {
      provider.wsconnecting = true;
    }),
    disconnect: vi.fn(() => {
      provider.wsconnected = false;
      provider.wsconnecting = false;
    }),
  };
  return provider;
}

function setup(state: SocketState = {}, workOffline = false, unsaved = false) {
  const target = new EventTarget();
  const provider = fakeProvider(state);
  const flags = { workOffline, unsaved };
  const stop = listenToNetwork(target as unknown as Window, {
    provider,
    workOffline: () => flags.workOffline,
    hasUnsaved: () => flags.unsaved,
  });
  return { target, provider, flags, stop };
}

/** A `beforeunload` event as the browser sends it; true if the page asked to stay. */
function leave(target: EventTarget): boolean {
  const event = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

describe('listenToNetwork', () => {
  it('closes a connected socket at once when the browser goes offline, and retries', () => {
    const { target, provider } = setup();
    target.dispatchEvent(new Event('offline'));
    expect(provider.disconnect).toHaveBeenCalledTimes(1);
    // The provider retries with backoff (the pill says Offline meanwhile).
    expect(provider.connect).toHaveBeenCalledTimes(1);
    expect(provider.disconnect.mock.invocationCallOrder[0]).toBeLessThan(
      provider.connect.mock.invocationCallOrder[0]!,
    );
  });

  it('closes a connecting socket too', () => {
    const { target, provider } = setup({ wsconnected: false, wsconnecting: true });
    target.dispatchEvent(new Event('offline'));
    expect(provider.disconnect).toHaveBeenCalledTimes(1);
  });

  it('does not reconnect on offline while Work offline is on', () => {
    const { target, provider } = setup({ wsconnected: false }, true);
    target.dispatchEvent(new Event('offline'));
    expect(provider.disconnect).not.toHaveBeenCalled();
    expect(provider.connect).not.toHaveBeenCalled();
  });

  it('reconnects when the browser is back online, unless Work offline is on', () => {
    const { target, provider, flags } = setup({ wsconnected: false });
    target.dispatchEvent(new Event('online'));
    expect(provider.connect).toHaveBeenCalledTimes(1);
    provider.wsconnected = false;
    flags.workOffline = true;
    target.dispatchEvent(new Event('online'));
    expect(provider.connect).toHaveBeenCalledTimes(1);
  });

  it('leaves a connected socket alone when the browser comes online', () => {
    const { target, provider } = setup();
    target.dispatchEvent(new Event('online'));
    expect(provider.disconnect).not.toHaveBeenCalled();
    expect(provider.connect).not.toHaveBeenCalled();
  });

  it('asks before leaving only while an edit is unacknowledged', () => {
    const { target, flags } = setup();
    expect(leave(target)).toBe(false);
    flags.unsaved = true;
    expect(leave(target)).toBe(true);
    flags.unsaved = false;
    expect(leave(target)).toBe(false);
  });

  it('removes every listener when stopped', () => {
    const { target, provider, flags, stop } = setup();
    flags.unsaved = true;
    stop();
    target.dispatchEvent(new Event('offline'));
    target.dispatchEvent(new Event('online'));
    expect(provider.disconnect).not.toHaveBeenCalled();
    expect(provider.connect).not.toHaveBeenCalled();
    expect(leave(target)).toBe(false);
  });
});
