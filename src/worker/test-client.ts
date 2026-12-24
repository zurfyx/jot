import * as syncProtocol from '@y/protocols/sync';
import * as Y from '@y/y';
import { exports } from 'cloudflare:workers';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';

import { createYServerLayoutUpgrade } from '@lexical/y';

import {
  type DecidedAnswer,
  DECISIONS_PARAM,
  DECISIONS_VERSION,
  encodeDecide,
  readDecided,
  type Verdict,
} from '../shared/decisions';
import { type Handshake, handshakeParams } from '../shared/fence';
import { noteSocketPath } from '../shared/ids';
import {
  DECIDED_COMMIT,
  MESSAGE_AWARENESS,
  MESSAGE_DECIDED,
  MESSAGE_NOTE_FENCE,
  MESSAGE_NOTE_STATUS,
  MESSAGE_SYNC,
  NOTE_STATUS_REJECTED,
} from '../shared/protocol';

/** This release's handshake for a fresh replica (no generation, no material). */
export function freshHandshake(overrides: Partial<Handshake> = {}): Handshake {
  return {
    ...createYServerLayoutUpgrade().handshake({ generation: null, material: false }),
    ...overrides,
  };
}

export interface ConnectOptions {
  /** The handshake to present; null for a client from before the fence. Default: fresh. */
  handshake?: Handshake | null;
  /** Wait for the server's sync step 2 (default true). */
  waitSync?: boolean;
  /** Content to hold before connecting (an offline replica's own edits). */
  prepare?: (doc: Y.Doc) => void;
  /** Speak the decision messages (the `jd` parameter, D39). Default true; false is an older tab. */
  decisions?: boolean;
}

/**
 * A minimal y-websocket client for Durable Object tests: a Yjs 14 document
 * synced over a WebSocket to the Worker, speaking the same protocol as
 * `@y/websocket`.
 */
export class TestClient {
  readonly doc = TestClient.createDoc();
  readonly socket: WebSocket;
  synced = false;
  lastStatus: { bytes: number; rejected: boolean } | null = null;
  rejections = 0;
  closed: CloseEvent | null = null;
  readonly awarenessMessages: Uint8Array[] = [];
  /** The note's fence verdicts, in order (MESSAGE_NOTE_FENCE). */
  readonly fences: { verdict: number; generation: string; initialize: boolean }[] = [];
  /** Every sync payload the server sent (step 2s and updates), for "nothing of the room" checks. */
  readonly received: Uint8Array[] = [];
  /** The room's answers to this client's decide requests (MESSAGE_DECIDED). */
  readonly decided: DecidedAnswer[] = [];
  private nextRequest = 1;
  private listeners = new Set<() => void>();

  private constructor(socket: WebSocket, prepare?: (doc: Y.Doc) => void) {
    this.socket = socket;
    prepare?.(this.doc);
    socket.addEventListener('message', (event) => {
      this.onMessage(new Uint8Array(event.data as ArrayBuffer));
      this.notify();
    });
    socket.addEventListener('close', (event) => {
      this.closed = event;
      this.notify();
    });
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== this) {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MESSAGE_SYNC);
        syncProtocol.writeUpdate(encoder, update);
        this.send(encoding.toUint8Array(encoder));
      }
    });
  }

  /** Format cleanup off, as @lexical/y keeps it in its containers on clients. */
  private static createDoc(): Y.Doc {
    const doc = new Y.Doc();
    doc.cleanupFormatting = false;
    return doc;
  }

  static async connect(noteId: string, options: ConnectOptions = {}): Promise<TestClient> {
    const handshake = options.handshake === undefined ? freshHandshake() : options.handshake;
    const params: Record<string, string> = handshake === null ? {} : handshakeParams(handshake);
    if (options.decisions !== false) {
      params[DECISIONS_PARAM] = DECISIONS_VERSION;
    }
    const search = new URLSearchParams(params).toString();
    const query = search === '' ? '' : `?${search}`;
    const response = await exports.default.fetch(
      `http://jot.test${noteSocketPath(noteId)}${query}`,
      { headers: { Upgrade: 'websocket' } },
    );
    const socket = response.webSocket;
    if (socket === null || socket === undefined) {
      throw new Error(`expected a WebSocket, got ${response.status}`);
    }
    socket.binaryType = 'arraybuffer';
    socket.accept();
    const client = new TestClient(socket, options.prepare);
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeSyncStep1(encoder, client.doc);
    client.send(encoding.toUint8Array(encoder));
    if (options.waitSync !== false) {
      await client.until(() => client.synced);
    }
    return client;
  }

  get text(): string {
    return this.doc.get('text').toString();
  }

  type(index: number, content: string): void {
    this.doc.get('text').insert(index, content);
  }

  send(message: Uint8Array): void {
    this.socket.send(message);
  }

  /** Asks the room to decide suggestions (D39); resolves with its answer. */
  /** The last decision number the room announced to this socket (0 before any). */
  get seq(): number {
    let seq = 0;
    for (const answer of this.decided) {
      if (answer.request === 0) {
        seq = answer.seq;
      }
    }
    return seq;
  }

  /**
   * An update a decision could carry: `text` inserted at the start of the
   * `text` type of a copy of this client's document, as a page computes a
   * decision against its copy (not applied here).
   */
  updateFor(text = 'x'): Uint8Array {
    const copy = TestClient.createDoc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(this.doc));
    copy.get('text').insert(0, text);
    const update = Y.encodeStateAsUpdate(copy, Y.encodeStateVector(this.doc));
    copy.destroy();
    return update;
  }

  /** Asks the room to commit a decision (D39); resolves with its answer. */
  async decide(
    verdict: Verdict,
    ids: readonly string[],
    { base = this.seq, update = this.updateFor() }: { base?: number; update?: Uint8Array } = {},
  ): Promise<DecidedAnswer> {
    const request = this.nextRequest++;
    this.send(encodeDecide({ request, verdict, base, ids, update }));
    await this.until(() => this.decided.some((a) => a.request === request));
    return this.decided.find((a) => a.request === request)!;
  }

  close(): void {
    this.socket.close(1000, 'done');
  }

  /** Resolves when `predicate` holds, checking after every message. */
  until(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
    if (predicate()) {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.listeners.delete(check);
        reject(new Error('timed out waiting for the test client'));
      }, timeoutMs);
      const check = () => {
        if (predicate()) {
          clearTimeout(timer);
          this.listeners.delete(check);
          resolve();
        }
      };
      this.listeners.add(check);
    });
  }

  private notify(): void {
    for (const listener of [...this.listeners]) {
      listener();
    }
  }

  private onMessage(data: Uint8Array): void {
    const decoder = decoding.createDecoder(data);
    while (decoding.hasContent(decoder)) {
      const type = decoding.readVarUint(decoder);
      if (type === MESSAGE_SYNC) {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MESSAGE_SYNC);
        const peek = decoding.createDecoder(decoder.arr);
        peek.pos = decoder.pos;
        if (decoding.readVarUint(peek) !== syncProtocol.messageYjsSyncStep1) {
          this.received.push(decoding.readVarUint8Array(peek));
        }
        const subtype = syncProtocol.readSyncMessage(decoder, encoder, this.doc, this);
        if (subtype === syncProtocol.messageYjsSyncStep2) {
          this.synced = true;
        }
        if (encoding.length(encoder) > 1) {
          this.send(encoding.toUint8Array(encoder));
        }
      } else if (type === MESSAGE_NOTE_FENCE) {
        const verdict = decoding.readVarUint(decoder);
        const generation = decoding.readVarString(decoder);
        const initialize = decoding.readVarUint(decoder) === 1;
        this.fences.push({ verdict, generation, initialize });
      } else if (type === MESSAGE_DECIDED) {
        const answer = readDecided(decoder);
        if (answer.status === DECIDED_COMMIT && answer.update !== undefined) {
          this.received.push(answer.update);
          Y.applyUpdate(this.doc, answer.update, this);
        }
        this.decided.push(answer);
      } else if (type === MESSAGE_AWARENESS) {
        this.awarenessMessages.push(decoding.readVarUint8Array(decoder));
      } else if (type === MESSAGE_NOTE_STATUS) {
        const bytes = decoding.readVarUint(decoder);
        const flags = decoding.readVarUint(decoder);
        const rejected = (flags & NOTE_STATUS_REJECTED) !== 0;
        this.lastStatus = { bytes, rejected };
        if (rejected) {
          this.rejections++;
        }
      } else {
        throw new Error(`unexpected message type ${type}`);
      }
    }
  }
}
