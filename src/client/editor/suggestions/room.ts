/**
 * The page's side of the room's decision protocol (D39): sends MESSAGE_DECIDE
 * on the note's socket and resolves each request with the room's
 * MESSAGE_DECIDED answer, and keeps the number of the last decision the room
 * has announced on this page's socket. A committed decision arrives as one
 * message, its update with its number: the page applies the update and clears
 * its undo history in that one callback. On connect the number comes before
 * the sync step 2, so the history is cleared before the state that holds the
 * decisions arrives; the page takes the number as its base only once synced.
 */
import type { WebsocketProvider } from '@y/websocket';

import {
  type DecidedAnswer,
  type DecideRequest,
  encodeDecide,
  type HeldVerdict,
  readDecided,
} from '../../../shared/decisions';
import { DECIDED_COMMIT, DECIDED_SEQ, MESSAGE_DECIDED } from '../../../shared/protocol';

/** Why a decision got no answer: no open socket, or none in time. */
export class DecisionUnavailable extends Error {
  constructor(readonly reason: 'offline' | 'timeout') {
    super(reason);
  }
}

export interface DecisionChannel {
  /** The number of the last decision this page's copy holds; null before the room said. */
  seq(): number | null;
  /** Resolves once the page holds decision `seq` (or false after `timeoutMs`). */
  reach(seq: number, timeoutMs: number): Promise<boolean>;
  decide(request: Omit<DecideRequest, 'request'>, timeoutMs: number): Promise<DecidedAnswer>;
  /** Records a decision this page committed (its answer's number). */
  committed(seq: number): void;
  dispose(): void;
}

interface Waiting {
  resolve: (answer: DecidedAnswer) => void;
  reject: (error: DecisionUnavailable) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface DecisionHandlers {
  /**
   * Applies a committed decision's update to the page's document, with its
   * room number and the ids + verdict committed by the room.
   */
  apply: (update: Uint8Array, seq: number, held: readonly HeldVerdict[]) => void;
  /** A decision this page didn't know of landed (or one was committed): clear the history. */
  landed: () => void;
}

export function createDecisionChannel(
  provider: WebsocketProvider,
  handlers: DecisionHandlers = { apply: () => {}, landed: () => {} },
): DecisionChannel {
  let nextRequest = 1;
  let known: number | null = null;
  const waiting = new Map<number, Waiting>();
  const reachers = new Set<() => void>();

  const wakeAll = () => {
    for (const wake of [...reachers]) {
      wake();
    }
  };
  const learn = (seq: number) => {
    const previous = known;
    if (previous !== null && seq <= previous) {
      return;
    }
    known = seq;
    if (previous !== null) {
      handlers.landed();
    }
    wakeAll();
  };

  provider.messageHandlers[MESSAGE_DECIDED] = (_encoder, decoder) => {
    const answer = readDecided(decoder);
    if (answer.request === 0) {
      if (answer.status === DECIDED_COMMIT && answer.update !== undefined) {
        // One callback: the decision's effect and the end of the history before it.
        handlers.apply(answer.update, answer.seq, answer.held);
        handlers.landed();
        learn(answer.seq);
      } else if (answer.status === DECIDED_SEQ) {
        learn(answer.seq);
      }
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
    // A wait for a number ends too: the caller checks the connection.
    closed = true;
    wakeAll();
    closed = false;
  };
  let closed = false;
  const onStatus = ({ status }: { status: string }) => {
    if (status !== 'connected') {
      failAll();
    }
  };
  provider.on('status', onStatus);

  return {
    seq: () => known,
    reach(seq, timeoutMs) {
      if (known !== null && known >= seq) {
        return Promise.resolve(true);
      }
      return new Promise((resolve) => {
        const done = (ok: boolean) => {
          clearTimeout(timer);
          reachers.delete(wake);
          resolve(ok);
        };
        const wake = () => {
          if (closed) {
            done(false);
          } else if (known !== null && known >= seq) {
            done(true);
          }
        };
        const timer = setTimeout(() => done(false), timeoutMs);
        reachers.add(wake);
      });
    },
    decide(body, timeoutMs) {
      const ws = provider.ws;
      if (!provider.wsconnected || !provider.synced || ws === null || ws.readyState !== 1) {
        return Promise.reject(new DecisionUnavailable('offline'));
      }
      const request = nextRequest++;
      const frame = encodeDecide({ ...body, request });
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
    committed(seq) {
      // This page's own decision: known, and not a landing of someone else's.
      if (known === null || seq > known) {
        known = seq;
        wakeAll();
      }
    },
    dispose() {
      provider.off('status', onStatus);
      failAll();
      closed = true;
      wakeAll();
      reachers.clear();
    },
  };
}
