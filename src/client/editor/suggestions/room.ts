/**
 * The page's side of the room's decision protocol (D39): sends MESSAGE_DECIDE
 * on the note's socket and resolves each request with the room's
 * MESSAGE_DECIDED answer; answers the room sends unasked (request 0, granted
 * decisions the note still misses) go to `onUnasked`. Nothing is applied
 * here; the controller applies what the room granted.
 */
import type { WebsocketProvider } from '@y/websocket';

import {
  type DecidedAnswer,
  encodeDecide,
  readDecided,
  type Verdict,
} from '../../../shared/decisions';
import { MESSAGE_DECIDED } from '../../../shared/protocol';

/** Why a decision got no answer: no open socket, or none in time. */
export class DecisionUnavailable extends Error {
  constructor(readonly reason: 'offline' | 'timeout') {
    super(reason);
  }
}

export interface DecisionChannel {
  decide(
    verdict: Verdict,
    ids: readonly string[],
    seen: number,
    timeoutMs: number,
  ): Promise<DecidedAnswer>;
  dispose(): void;
}

interface Waiting {
  resolve: (answer: DecidedAnswer) => void;
  reject: (error: DecisionUnavailable) => void;
  timer: ReturnType<typeof setTimeout>;
}

export function createDecisionChannel(
  provider: WebsocketProvider,
  onUnasked: (answer: DecidedAnswer) => void = () => {},
): DecisionChannel {
  let nextRequest = 1;
  const waiting = new Map<number, Waiting>();

  provider.messageHandlers[MESSAGE_DECIDED] = (_encoder, decoder) => {
    const answer = readDecided(decoder);
    if (answer.request === 0) {
      onUnasked(answer);
      return;
    }
    const entry = waiting.get(answer.request);
    if (entry !== undefined) {
      waiting.delete(answer.request);
      clearTimeout(entry.timer);
      entry.resolve(answer);
    }
  };

  // A request whose socket closes gets no answer on the next one: the room
  // answers only the socket that asked.
  const failAll = () => {
    for (const [request, entry] of waiting) {
      waiting.delete(request);
      clearTimeout(entry.timer);
      entry.reject(new DecisionUnavailable('offline'));
    }
  };
  const onStatus = ({ status }: { status: string }) => {
    if (status !== 'connected') {
      failAll();
    }
  };
  provider.on('status', onStatus);

  return {
    decide(verdict, ids, seen, timeoutMs) {
      const ws = provider.ws;
      if (!provider.wsconnected || !provider.synced || ws === null || ws.readyState !== 1) {
        return Promise.reject(new DecisionUnavailable('offline'));
      }
      const frame = encodeDecide({ request: nextRequest, verdict, seen, ids });
      const request = nextRequest++;
      return new Promise<DecidedAnswer>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(request);
          reject(new DecisionUnavailable('timeout'));
        }, timeoutMs);
        waiting.set(request, { resolve, reject, timer });
        try {
          ws.send(frame as Uint8Array<ArrayBuffer>);
        } catch {
          waiting.delete(request);
          clearTimeout(timer);
          reject(new DecisionUnavailable('offline'));
        }
      });
    },
    dispose() {
      provider.off('status', onStatus);
      failAll();
    },
  };
}
