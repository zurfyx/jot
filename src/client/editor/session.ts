import {
  buildEditorFromExtensions,
  computed,
  getExtensionDependencyFromEditor,
  type ReadonlySignal,
  signal,
} from '@lexical/extension';
import {
  createYCollabConfig,
  createYDoc,
  createYServerLayoutUpgrade,
  type YBinding,
  type YBindingStatus,
  YCollabExtension,
  type YReadOnlyCause,
  type YStatus,
} from '@lexical/y';
import {
  attachYOfflineSession,
  type YOfflineRecovered,
  type YOfflineSession,
  type YOfflineStage,
  type YOfflineVerdict,
} from '@lexical/y/offline';
import { Awareness } from '@y/protocols/awareness';
import { WebsocketProvider } from '@y/websocket';
import * as Y from '@y/y';
import { defineExtension, type LexicalEditorWithDispose } from 'lexical';
import * as decoding from 'lib0/decoding';

import { DECISIONS_PARAM, DECISIONS_VERSION } from '../../shared/decisions';
import { type Handshake, handshakeParams } from '../../shared/fence';
import { NOTE_SOCKET_BASE, notePath } from '../../shared/ids';
import { type CapState, capState } from '../../shared/limits';
import { SCHEMA_VERSION } from '../../shared/schema';
import {
  FENCE_REFUSE_LAYOUT,
  FENCE_STALE,
  MESSAGE_NOTE_FENCE,
  MESSAGE_NOTE_STATUS,
  MESSAGE_SYNC,
  NOTE_STATUS_REJECTED,
  SYNC_STEP_1,
} from '../../shared/protocol';
import { excludeServerState, type Unconfirmed, unconfirmedSince } from './confirm';
import { REGISTRY_ORIGIN } from './blame/registry';
import { jotEditorExtension } from './extensions';
import { localUser } from './presence';
import { handOff, handOffCapture, type HandoffResult } from './handoff';
import { guardLeave, listenToNetwork } from './network';
import {
  OFFLINE_STAGE,
  OFFLINE_WRITE_DELAY_MS,
  type LocalProblem,
  noteReleasing,
  onLocalCopiesCleared,
  type PreparedNote,
  purgeExpired,
  rawUnwrittenCaptures,
  recoverIntoNote,
} from './offline';
import { createSaveIndicator } from './saveState';
import { compactedSize } from './size';
import { createComments, type Comments } from './comments/controller';
import { createSuggestions, type Suggestions } from './suggestions/controller';
import { SUGGESTIONS_ORIGIN } from './suggestions/records';

/** The note's socket. */
export type Connection = 'connecting' | 'connected' | 'offline';

/** How long the pill says "Back online · merged" after an offline spell. */
export const MERGED_FLASH_MS = 4000;

/**
 * The generation fence (D34), as the page sees it: `ok`; `handing-off` (the
 * note moved on while this page held edits made against an earlier one: they
 * are being saved, on this device (D38) or, without a store here, to the
 * note's offline edits); `saved` (they are; the page opens the note afresh);
 * `reload` (this release cannot open the note); `failed` (the edits could not
 * be saved: the page keeps them read only).
 */
export type Fence = 'ok' | 'handing-off' | 'saved' | 'reload' | 'failed';

/** Local edits (D38): the note's offline session and what it captured. */
export interface NoteOffline {
  /** `off` when this browser has no store (edits then live in the page, as before). */
  stage: YOfflineStage;
  /**
   * Why edits are not being kept on this device: no store here, or a write
   * that keeps failing. Null while every edit the server lacks is on the device.
   */
  problem: ReadonlySignal<LocalProblem | null>;
  /**
   * Why this device's copy of the note couldn't be opened from, when it
   * couldn't (`corrupt`: what read was kept as a capture; `threw`, `failed`: it
   * stays for the next open). Not a reason edits aren't kept.
   */
  loadProblem: ReadonlySignal<LocalProblem | null>;
  /** Every edit the server lacks is kept on this device (a store, and no problem). */
  onDevice: ReadonlySignal<boolean>;
  /**
   * The server lacks an edit and this device isn't keeping it: leaving loses
   * it, so the page asks first (the only leave prompt, D38).
   */
  atRisk: ReadonlySignal<boolean>;
  /** This device's captures of the note, with their reports; null until the first sync. */
  captures: ReadonlySignal<YOfflineRecovered[] | null>;
  /** Gathers the captures again (after one is removed, or another tab's arrives). */
  refresh(): Promise<void>;
  /** Removes a capture from this device. */
  remove(captureId: string): Promise<void>;
  /**
   * Clear local copies removed this note's slot too: the session starts
   * over, and keeps what is typed next (with the document it builds on) until
   * it syncs.
   */
  cleared(): void;
}

export interface ReconnectEvent {
  /** The person had chosen Work offline (rather than losing the network). */
  afterWorkOffline: boolean;
}

/** Origin of an imported `.jot` or forked snapshot applied onto a fresh note (D46). */
export const IMPORT_ORIGIN = 'jot-import';

/** One open note: the shared document, its editor and its provider. Every note is shared (D23). */
export interface NoteSession {
  noteId: string;
  /** True on a read-only `/s#...` snapshot viewer (D46): zero WebSocket, zero Durable Object. */
  snapshot?: boolean;
  doc: Y.Doc;
  /** Presence. It exists before the provider does, and the provider adopts it. */
  awareness: Awareness;
  provider: WebsocketProvider | null;
  editor: LexicalEditorWithDispose;
  binding: YBinding;
  /** The binding: pending until the first sync, then active or readonly. */
  status: ReadonlySignal<YBindingStatus>;
  /** Why the note is read only, while it is (the binding's own cause). */
  readOnlyCause: ReadonlySignal<YReadOnlyCause | null>;
  connection: ReadonlySignal<Connection>;
  /** True once the first sync finished; stays true across reconnects. */
  everSynced: ReadonlySignal<boolean>;
  /** The server's sync step 2 arrived on the current connection. */
  synced: ReadonlySignal<boolean>;
  /**
   * Synced, and the server has confirmed every local update that was
   * waiting when it synced: only then is an offline spell over.
   */
  confirmed: ReadonlySignal<boolean>;
  cap: ReadonlySignal<CapState>;
  /** The relay refused an update of this page's (the 2 MB cap): it is only here and on this device. */
  refused: ReadonlySignal<boolean>;
  /** The note's Yjs size: the larger of the server's figure and the local estimate. */
  bytes: ReadonlySignal<number>;
  /** Work offline is on: the provider is disconnected on purpose. */
  workOffline: ReadonlySignal<boolean>;
  setWorkOffline(on: boolean): void;
  /** Local transactions the server has not confirmed since the connection was lost. */
  pendingEdits: ReadonlySignal<number>;
  /**
   * The server has not acknowledged every local update: the provider's
   * `unconfirmedUpdates`, cleared by the relay's echo and its sync step 1.
   */
  unsaved: ReadonlySignal<boolean>;
  /** `unsaved`, held on for a moment so the pill's "Saving…" doesn't flicker. */
  saving: ReadonlySignal<boolean>;
  /** This page has made an edit since it opened ("Saved" rather than "Synced"). */
  edited: ReadonlySignal<boolean>;
  /** True for a few seconds after an offline spell has synced and been confirmed. */
  merged: ReadonlySignal<boolean>;
  /** Called when an offline spell is over (PR "blame" flashes blame here). */
  onReconnect(listener: (event: ReconnectEvent) => void): () => void;
  /** The generation fence's state for this page (D34). */
  fence: ReadonlySignal<Fence>;
  /** The note's generation this page's document belongs to, once synced. */
  generation(): string | null;
  /** Called before a handoff stops this page's writers: in-tab peers stop here. */
  onBeforeHandoff(listener: () => void): () => void;
  /** Called once a handoff is acknowledged: the page replaces this session with a fresh one. */
  onReplace(listener: () => void): () => void;
  /** Local edits (D38). */
  offline: NoteOffline;
  /** Suggesting mode, the suggestions' authors and decisions (D39). */
  suggestions: Suggestions;
  /** Comment threads on `@lexical/mark` anchors in `jot-comments` (D45). */
  comments: Comments;
  /** Pending `.jot` import / snapshot fork state: `'durable'` (IDB), `'memory'` (tab-only), or `'none'` (D46). */
  importPending: ReadonlySignal<'none' | 'durable' | 'memory'>;
  /** The note's link. */
  link(): string;
  dispose(): void;
}

/** Builds this release's session handshake (`@lexical/y`'s layout upgrade handle). */
const LAYOUT_HANDLE = createYServerLayoutUpgrade();

function socketBase(): string {
  const { protocol, host } = window.location;
  return `${protocol === 'https:' ? 'wss:' : 'ws:'}//${host}`;
}

const NOTHING_PREPARED: PreparedNote = { store: null, problem: null, loaded: null };

/**
 * How long every local update must have been acknowledged before this
 * device's copy is marked synced and dropped (D38): the relay echoes an update
 * once it holds it in memory and writes the note to storage within about two
 * seconds (D37), so the copy outlives that write.
 */
export const SYNCED_QUIET_MS = 3000;

/**
 * Opens note `id`: its document, editor and provider. `prepared` is what this
 * device holds for it (offline.ts's `prepareNote`): a document with edits the
 * server had not taken starts from them, at the generation they were made
 * against, and the note's verdict decides whether they sync (D38).
 */
export interface PendingImport {
  state: Uint8Array;
  durable: boolean;
  onSettled: () => void;
}

export function createNoteSession(
  id: string,
  prepared: PreparedNote = NOTHING_PREPARED,
  imported: PendingImport | null = null,
): NoteSession {
  const stored =
    prepared.loaded !== null && prepared.loaded.state !== null ? prepared.loaded : null;
  let pendingImport: Uint8Array | null =
    stored === null && imported !== null ? imported.state : null;
  let onImportSettled: (() => void) | null = imported !== null ? imported.onSettled : null;
  let importApplied = false;
  const importPending = signal<'none' | 'durable' | 'memory'>(
    pendingImport === null ? 'none' : imported!.durable ? 'durable' : 'memory',
  );
  const settleImport = () => {
    if (onImportSettled === null) {
      return;
    }
    const done = onImportSettled;
    onImportSettled = null;
    importPending.value = 'none';
    done();
  };
  const doc = createYDoc(stored?.state ?? null);
  const readOnlyCause = signal<YReadOnlyCause | null>(null);

  const editor = buildEditorFromExtensions(
    defineExtension({
      dependencies: [
        jotEditorExtension,
        createYCollabConfig({
          doc,
          schemaVersion: SCHEMA_VERSION,
          // The note's object migrates a note below MIN_LAYOUT on its first
          // open (D34), before it serves it.
          layoutUpgrade: LAYOUT_HANDLE,
          // Initialized on the first sync (onSync below).
          synced: false,
          // Every status, with its cause: the page says why a note is read
          // only (NotePage's banner), and a cause that holds an edit the note
          // doesn't (unstorable-change) is never left unsaid.
          onYStatus: (status: YStatus) => {
            readOnlyCause.value = status.kind === 'readonly' ? status.cause : null;
          },
          selfCheck: import.meta.env.DEV,
        }),
      ],
      name: 'jot/note',
      onWarn: (warning) => {
        console.warn(warning);
      },
    }),
  );
  const collab = getExtensionDependencyFromEditor(editor, YCollabExtension).output;

  // Local edits (D38): only what the server has not taken, always on where
  // the browser has a store.
  const offlineProblem = signal<LocalProblem | null>(
    prepared.store === null ? (prepared.problem ?? 'unavailable') : null,
  );
  const offlineCaptures = signal<YOfflineRecovered[] | null>(null);
  // Why what this device kept of the note couldn't be opened from, or put
  // back (`corrupt`, `threw`, `failed`): said above the note; not a reason
  // edits aren't kept.
  const loadProblem = signal<LocalProblem | null>(
    prepared.store === null ? null : prepared.problem,
  );
  const attachOffline = (
    store: PreparedNote['store'],
    from: { epoch: string | null; loaded: typeof stored } = {
      epoch: stored?.epoch ?? null,
      loaded: store === null ? null : stored,
    },
  ): YOfflineSession =>
    attachYOfflineSession({
      binding: collab.collab,
      key: id,
      epoch: from.epoch,
      loaded: from.loaded,
      offline:
        store === null ? { stage: 'off' } : { stage: OFFLINE_STAGE, store, persist: 'unsynced' },
      // On a moved generation the session freezes the binding, then stops the
      // provider itself, before it stores the capture (startHandoff also does).
      stopSync: () => provider.disconnect(),
      writeDelay: OFFLINE_WRITE_DELAY_MS,
      onError: (error) => {
        console.warn('jot: an edit was not saved on this device', error.code, error.message);
        offlineProblem.value = error.code;
      },
    });
  let offline: YOfflineSession;
  try {
    offline = attachOffline(prepared.store);
  } catch (error) {
    // Edits live in the page, as without a store, and the page says so.
    console.error('jot: local edits did not start', error);
    offlineProblem.value = 'threw';
    offline = attachOffline(null);
  }
  const offlineStage: YOfflineStage = offline.stage;
  // The 'same' verdict of the note's generation: only it can mark the device's
  // copy synced, so a document of a replaced note never makes its unsynced
  // edits the base (D38).
  let markSynced: (() => void) | null = null;
  // A local update on its way to this device: `writingLocally` until the
  // session's flush after the latest one settles.
  const writingLocally = signal(false);
  let writes = 0;
  const trackLocalWrite = () => {
    const mine = ++writes;
    writingLocally.value = true;
    void offline.flush().finally(() => {
      if (mine === writes) {
        writingLocally.value = false;
      }
    });
  };
  // A write that succeeds again clears the problem (a cleared slot waits for
  // the page's next own edit, below).
  const onAfterTransaction = () => {
    const problem = offlineProblem.peek();
    if (problem !== null && problem !== 'cleared' && offlineStage !== 'off') {
      void offline.flush().then((result) => {
        if (result.ok && offline.persisted) {
          offlineProblem.value = null;
        }
      });
    }
  };
  if (offlineStage !== 'off') {
    doc.on('afterTransaction', onAfterTransaction);
  }
  const onPageHide = () => {
    void offline.flush();
  };
  window.addEventListener('pagehide', onPageHide);

  const awareness = new Awareness(doc);
  awareness.setLocalStateField('user', localUser());

  const connection = signal<Connection>('connecting');
  const everSynced = signal(false);
  const synced = signal(false);
  const confirmed = signal(false);
  const serverBytes = signal(0);
  const localBytes = signal(0);
  const bytes = signal(0);
  const rejected = signal(false);
  const cap = signal<CapState>('ok');
  const workOffline = signal(false);
  const pendingEdits = signal(0);
  const save = createSaveIndicator();
  const edited = signal(false);
  const merged = signal(false);
  const fence = signal<Fence>('ok');
  const reconnectListeners = new Set<(event: ReconnectEvent) => void>();
  const beforeHandoffListeners = new Set<() => void>();
  const replaceListeners = new Set<() => void>();

  // The fence's record for this page's document (D34): the generation its
  // content belongs to (adopted only when a sync with the note completes),
  // whether it holds anything of its own (local writes), and every client id
  // that wrote into it locally (the editor's, a peer's in this tab).
  let generation: string | null = stored?.epoch ?? null;
  let offered: string | null = null;
  // A stored document holds this device's edits (a never-synced one holds
  // nothing else).
  let localWrites = stored !== null && (stored.hasUnsyncedEdits || stored.epoch === null);
  const ownClients = new Set<number>();
  // `@lexical/y` builds the handshake (version 1: this release's layouts,
  // seed layout and features); never by hand.
  const handshake = (): Handshake =>
    LAYOUT_HANDLE.handshake({ generation, material: localWrites || generation !== null });
  // The socket's parameters: the handshake, and that this page speaks the
  // decision messages (D39).
  const socketParams = (): Record<string, string> => ({
    ...handshakeParams(handshake()),
    [DECISIONS_PARAM]: DECISIONS_VERSION,
  });

  const updateCap = () => {
    bytes.value = Math.max(serverBytes.value, localBytes.value);
    cap.value = rejected.value ? 'full' : capState(bytes.value);
  };
  const measure = () => {
    localBytes.value = compactedSize(doc);
    updateCap();
  };

  let offlineSpell: { manual: boolean } | null = null;
  let mergedTimer: ReturnType<typeof setTimeout> | null = null;

  let measureTimer: ReturnType<typeof setTimeout> | null = null;
  // Local edits made while connected that the relay has not echoed yet. A link
  // that dies silently is only noticed later, so these wait too once it drops.
  let inFlight = 0;
  // Edits waiting that were made after this connection's sync: the sync's
  // confirmation doesn't cover them, so they stay in flight.
  let sinceSync = 0;
  const onDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin !== provider) {
      if (!localWrites) {
        localWrites = true;
        provider.params = socketParams();
      }
      if (origin !== IMPORT_ORIGIN) {
        try {
          for (const struct of Y.decodeUpdate(update).structs) {
            ownClients.add(struct.id.client);
          }
        } catch {
          ownClients.add(doc.clientID);
        }
      }
    }
    if (measureTimer === null) {
      measureTimer = setTimeout(() => {
        measureTimer = null;
        measure();
      }, 1000);
    }
    // Edits after the first sync wait for the server's confirmation; the
    // people registry's own writes (blame) and the suggestions' records (D39)
    // are not edits. An imported snapshot is marked edited so the pill reports
    // "Saving…" until the new room confirms it (D46).
    if (
      origin !== provider &&
      (everSynced.peek() || origin === IMPORT_ORIGIN) &&
      origin !== REGISTRY_ORIGIN &&
      origin !== SUGGESTIONS_ORIGIN
    ) {
      edited.value = true;
      if (everSynced.peek()) {
        if (confirmed.peek()) {
          inFlight++;
        } else {
          pendingEdits.value++;
          if (synced.peek()) {
            sinceSync++;
          }
        }
      }
    }
    if (origin !== provider && offlineStage !== 'off') {
      trackLocalWrite();
    }
    // After Clear local copies, the page's next own edit stores the note
    // again (the restarted session's first row is the whole document).
    if (origin !== provider && offlineProblem.peek() === 'cleared') {
      void offline.flush().then((result) => {
        if (result.ok && offline.persisted && offlineProblem.peek() === 'cleared') {
          offlineProblem.value = null;
        }
      });
    }
    // The provider's own update listener ran first (it was added first), so
    // a local update is already unconfirmed here.
    refreshUnsaved();
  };
  // The acknowledgement ledger is the truth: once the server has every local
  // update, nothing is waiting, whatever the counters say.
  const refreshUnsaved = () => {
    const unsaved = provider.unconfirmedUpdates.length > 0;
    if (!unsaved) {
      inFlight = 0;
      sinceSync = 0;
      if (pendingEdits.peek() !== 0) {
        pendingEdits.value = 0;
      }
    }
    save.update(unsaved);
  };
  // The provider joins `${serverUrl}/${room}`, which is noteSocketPath(id).
  const provider = new WebsocketProvider(`${socketBase()}${NOTE_SOCKET_BASE}`, `${id}/ws`, doc, {
    connect: false,
    awareness,
    // The server is the one source of truth (it enforces the size cap), so
    // tabs sync through it rather than over a BroadcastChannel. Nothing but
    // the server ever delivers updates to this document (D34: `peers: false`).
    disableBc: true,
    // The fence's handshake (D34), re-read on every reconnect.
    params: socketParams(),
  });

  let restored: Unconfirmed | null = null;
  // Edits restored from this device are the page's own, unacknowledged until
  // the relay echoes the sync step 2 that carries them (D38): only then may
  // the device's copy go, and until then the pill says so.
  if (stored !== null && stored.hasUnsyncedEdits && stored.state !== null) {
    restored = unconfirmedSince(stored.state, stored.base);
    if (restored !== null) {
      provider.unconfirmedUpdates.push(restored);
    }
  }

  // The fence's verdict, first on every connection (D34).
  provider.messageHandlers[MESSAGE_NOTE_FENCE] = (_encoder, decoder) => {
    const verdict = decoding.readVarUint(decoder);
    const roomGeneration = decoding.readVarString(decoder);
    decoding.readVarUint(decoder);
    if (verdict === FENCE_STALE) {
      offered = null;
      startHandoff();
    } else if (verdict === FENCE_REFUSE_LAYOUT) {
      offered = null;
      provider.disconnect();
      fence.value = 'reload';
      reloadOnce(id);
    } else {
      offered = roomGeneration;
      // The note's generation is the offline session's epoch (D38): a
      // document that never synced adopts it. Admitted, the document is of
      // this generation, so the session agrees; should it not, its edits
      // are captured and the page opens the note afresh, as for stale.
      void offline.serverEpoch(roomGeneration).then((result) => {
        if (result.kind === 'moved') {
          startHandoff(result);
        } else if (result.kind === 'same') {
          markSynced = result.markSynced;
          confirmToStore();
        }
      });
    }
  };

  let handoff: Promise<HandoffResult> | null = null;
  // `moved`: the offline session already froze the binding and answered with
  // its capture (an admit verdict at a generation it wasn't made against).
  const startHandoff = (moved?: Extract<YOfflineVerdict, { kind: 'moved' }>) => {
    provider.disconnect();
    if (handoff !== null) {
      return;
    }
    fence.value = 'handing-off';
    for (const listener of beforeHandoffListeners) {
      try {
        listener();
      } catch (error) {
        console.error('jot: a writer did not stop for the handoff', error);
      }
    }
    handoff = (async (): Promise<HandoffResult> => {
      // On this device first (D38): the session freezes the binding and keeps
      // what it holds as a capture, which the fresh session writes into the
      // note. `freeze`, not `serverEpoch`: a session that never learnt its
      // epoch would adopt the new one, and its edits would then sync.
      let result: YOfflineVerdict | null = moved ?? null;
      if (result === null && offlineStage !== 'off' && !offline.ended) {
        try {
          result = await offline.freeze({ reason: 'stale' });
        } catch (error) {
          console.error('jot: the offline edits could not be kept on this device', error);
        }
      }
      if (result !== null && result.kind === 'moved') {
        if (result.saved.ok || result.capture === null) {
          return 'saved';
        }
        // The store could not take it (full, closed): to the note's offline
        // edits instead, as one record (D34).
        return handOffCapture({
          noteId: id,
          capture: result.capture,
          generation,
          clients: [...ownClients],
        });
      }
      // No store here (stage off), or the capture threw: the record upload (D34).
      return handOff({
        noteId: id,
        binding: collab.binding,
        generation,
        clients: [...ownClients],
      });
    })();
    void handoff
      .catch((error: unknown) => {
        console.error('jot: the offline edits could not be handed off', error);
        return 'refused' as HandoffResult;
      })
      .then((result) => {
        if (result === 'saved') {
          fence.value = 'saved';
          for (const listener of replaceListeners) {
            listener();
          }
        } else {
          fence.value = 'failed';
        }
      });
  };

  // jot's own message: the stored size, and whether an update was rejected.
  provider.messageHandlers[MESSAGE_NOTE_STATUS] = (_encoder, decoder) => {
    serverBytes.value = decoding.readVarUint(decoder);
    const flags = decoding.readVarUint(decoder);
    if ((flags & NOTE_STATUS_REJECTED) !== 0) {
      rejected.value = true;
    }
    updateCap();
  };

  // Entries that must be confirmed before this connection's sync counts.
  let outstanding: Unconfirmed[] | null = null;
  const settle = () => {
    if (!provider.synced) {
      return;
    }
    const unconfirmed = provider.unconfirmedUpdates;
    if (confirmed.peek()) {
      return;
    }
    if (outstanding !== null && outstanding.some((entry) => unconfirmed.includes(entry))) {
      return;
    }
    outstanding = null;
    confirmed.value = true;
    inFlight = unconfirmed.length > 0 ? sinceSync : 0;
    sinceSync = 0;
    pendingEdits.value = 0;
    if (unconfirmed.length === 0 && !rejected.peek() && (importApplied || stored !== null)) {
      settleImport();
    }
    measure();
    if (offlineSpell !== null) {
      const event: ReconnectEvent = { afterWorkOffline: offlineSpell.manual };
      offlineSpell = null;
      merged.value = true;
      if (mergedTimer !== null) {
        clearTimeout(mergedTimer);
      }
      mergedTimer = setTimeout(() => {
        mergedTimer = null;
        merged.value = false;
      }, MERGED_FLASH_MS);
      for (const listener of reconnectListeners) {
        listener(event);
      }
    }
  };

  const handleSync = provider.messageHandlers[MESSAGE_SYNC]!;
  provider.messageHandlers[MESSAGE_SYNC] = (encoder, decoder, ...rest) => {
    // The server's sync step 1 carries its state vector.
    const peek = decoding.createDecoder(decoder.arr);
    peek.pos = decoder.pos;
    const serverStep1 = decoding.readVarUint(peek) === SYNC_STEP_1;
    const stateVector = serverStep1 ? Y.decodeStateVector(decoding.readVarUint8Array(peek)) : null;
    handleSync(encoder, decoder, ...rest);
    if (stateVector !== null) {
      provider.unconfirmedUpdates = excludeServerState(provider.unconfirmedUpdates, stateVector);
      // What the server lacked of the restored edits is this page's edit
      // ("Saved" once echoed); what it already had was saved before.
      if (restored !== null) {
        // (Deletions it already had are confirmed by its step 2, next.)
        if (provider.unconfirmedUpdates.includes(restored) && !restored.ids.inserts.isEmpty()) {
          edited.value = true;
        }
        restored = null;
      }
    }
    settle();
    refreshUnsaved();
  };

  const onStatus = ({ status }: { status: 'connected' | 'disconnected' | 'connecting' }) => {
    if (status === 'connected') {
      connection.value = 'connected';
    } else if (status === 'disconnected' || everSynced.value) {
      connection.value = 'offline';
    } else {
      connection.value = 'connecting';
    }
  };
  const onSync = (isSynced: boolean) => {
    synced.value = isSynced;
    if (!isSynced) {
      const unconfirmed = provider.unconfirmedUpdates.length;
      if (confirmed.peek() && unconfirmed > 0) {
        pendingEdits.value += inFlight;
      }
      // Something unacknowledged is at least one edit waiting.
      if (unconfirmed > 0 && pendingEdits.peek() === 0) {
        pendingEdits.value = 1;
      }
      inFlight = 0;
      sinceSync = 0;
      confirmed.value = false;
      outstanding = null;
      if (everSynced.peek() && offlineSpell === null) {
        offlineSpell = { manual: workOffline.peek() };
      }
      return;
    }
    // The note's generation is this document's once a full sync with it
    // completed (D34): the next connection presents it.
    if (offered !== null && generation === null) {
      generation = offered;
      provider.params = socketParams();
    }
    // An imported `.jot` or forked snapshot (D46) applies onto the pristine
    // room via Y.applyUpdate so original client IDs and clocks stay untouched
    // and the provider syncs it cleanly to the new Durable Object. The durable
    // IndexedDB record stays until the room confirms the update (or if the
    // room already received remote content, it clears without overwriting).
    if (pendingImport !== null) {
      const state = pendingImport;
      pendingImport = null;
      if (doc.store.clients.size === 0) {
        importApplied = true;
        Y.applyUpdate(doc, state, IMPORT_ORIGIN);
      } else {
        settleImport();
      }
    }
    // A no-op after the first time. The binding's content-hashed seed keeps
    // two clients opening an empty note at once from doubling it. Before
    // everSynced, so the seed is not an edit. The server allows it only in a
    // note this release may seed (D34).
    collab.binding.initialize();
    everSynced.value = true;
    sinceSync = 0;
    outstanding = [...provider.unconfirmedUpdates];
    settle();
  };
  // The server holds everything this document holds once every local update
  // came back and stayed acknowledged for SYNCED_QUIET_MS (D38): what is
  // stored on this device goes (persist: unsynced). An update the server
  // refused (the 2 MB cap) is never acknowledged, so it stays on the device.
  // A refused update (the cap) may have come in a sync step 2, which the
  // acknowledgement ledger doesn't track: once the relay has refused anything,
  // this page's copy stays on the device.
  const mayMarkSynced = () =>
    markSynced !== null &&
    !rejected.peek() &&
    !offline.ended &&
    provider.synced &&
    confirmed.peek() &&
    provider.unconfirmedUpdates.length === 0;
  let syncedTimer: ReturnType<typeof setTimeout> | null = null;
  function confirmToStore() {
    if (!mayMarkSynced()) {
      if (syncedTimer !== null) {
        clearTimeout(syncedTimer);
        syncedTimer = null;
      }
      return;
    }
    if (syncedTimer !== null || !offline.hasUnsyncedEdits) {
      return;
    }
    syncedTimer = setTimeout(() => {
      syncedTimer = null;
      if (mayMarkSynced()) {
        markSynced!();
      }
    }, SYNCED_QUIET_MS);
  }
  let recovered = false;
  const refreshCaptures = async () => {
    const store = prepared.store;
    if (offline.ended || generation === null || store === null || offlineStage === 'off') {
      offlineCaptures.value = [];
      return;
    }
    try {
      await purgeExpired(store, Date.now(), [id]);
      const result = await recoverIntoNote({
        doc,
        binding: collab.collab,
        store,
        key: id,
        epoch: generation,
        session: offline,
        // Replay writes into the note: only into an editable one.
        mayWrite: collab.status.peek() === 'active',
      });
      if (result.ok) {
        offlineCaptures.value = result.value;
      } else {
        loadProblem.value = result.error.code;
        offlineCaptures.value = await rawUnwrittenCaptures(prepared.store, id, doc);
      }
    } catch (error) {
      // The captures stay on this device; ⋯ → Offline edits lists them as
      // they are (View, Export), and the page says why.
      console.error('jot: offline edits could not be put back', error);
      loadProblem.value = 'threw';
      offlineCaptures.value = await rawUnwrittenCaptures(prepared.store, id, doc);
    }
  };
  const stopConfirmed = confirmed.subscribe((value) => {
    if (value) {
      confirmToStore();
      if (!recovered) {
        recovered = true;
        void refreshCaptures();
      }
    }
  });
  const onSyncStatus = () => {
    if (provider.unconfirmedUpdates.length === 0) {
      inFlight = 0;
      if (confirmed.peek() && !rejected.peek() && (importApplied || stored !== null)) {
        settleImport();
      }
    }
    refreshUnsaved();
    confirmToStore();
  };
  // The handshake is re-read for the next connection (the URL is built when
  // a socket opens): after a close, before the provider reconnects.
  const refreshHandshake = () => {
    provider.params = socketParams();
  };
  provider.on('connection-close', refreshHandshake);
  provider.on('status', onStatus);
  provider.on('sync', onSync);
  provider.on('sync-status', onSyncStatus);
  doc.on('update', onDocUpdate);

  // The browser's `online` and `offline` events (J-001), unless the page
  // keeps the provider off: Work offline, or the fence (D34).
  const stopNetwork = listenToNetwork(
    window,
    provider,
    () => !workOffline.peek() && fence.peek() === 'ok',
  );
  // Every edit the server lacks is on this device, or the page asks before it
  // goes: the only leave prompt (D38).
  const onDevice = computed(() => offlineStage !== 'off' && offlineProblem.value === null);
  // Also while a write to this device is still on its way (each update is its
  // own IndexedDB transaction): normally a few milliseconds after a keystroke,
  // longer on a busy device, and leaving in that window would lose it.
  const atRisk = computed(
    () =>
      (save.unsaved.value && (!onDevice.value || writingLocally.value)) ||
      importPending.value === 'memory',
  );
  const stopGuard = guardLeave(window, atRisk);

  // Connect in a task, so React Strict Mode's mount, unmount, mount opens one
  // socket instead of closing a connecting one.
  const connectTimer = setTimeout(() => provider.connect());

  // A full note is read only. The binding sets the editor's editable state
  // whenever it re-reads its status, so hold it read only from a listener.
  const holdReadOnly = () => {
    if (cap.peek() === 'full' && editor.isEditable()) {
      editor.setEditable(false);
    }
  };
  const stopCap = cap.subscribe(holdReadOnly);
  const stopEditable = editor.registerEditableListener(holdReadOnly);

  // Clear local copies, here or in another tab: this note's slot went too, so
  // the session starts over. What the page holds unsynced is then only in
  // this tab: the pill counts it and leaving asks, until the next own edit
  // stores the note again.
  function clearedLocally() {
    if (offlineStage === 'off' || offline.ended || prepared.store === null) {
      return;
    }
    offline.dispose();
    markSynced = null;
    if (syncedTimer !== null) {
      clearTimeout(syncedTimer);
      syncedTimer = null;
    }
    offline = attachOffline(prepared.store, { epoch: generation, loaded: null });
    offlineCaptures.value = [];
    if (provider.unconfirmedUpdates.length > 0 || pendingEdits.peek() > 0) {
      offlineProblem.value = 'cleared';
    }
    if (generation !== null) {
      const confirmedAt = generation;
      void offline.serverEpoch(confirmedAt).then((result) => {
        if (result.kind === 'same' && generation === confirmedAt) {
          markSynced = result.markSynced;
          confirmToStore();
        }
      });
    }
  }
  const stopCleared = onLocalCopiesCleared(clearedLocally);

  const suggestions = createSuggestions({ noteId: id, editor, doc, provider });
  const comments = createComments({ editor, doc, bytes, cap });

  return {
    noteId: id,
    doc,
    awareness,
    provider,
    editor,
    binding: collab.binding,
    status: collab.status,
    readOnlyCause,
    connection,
    everSynced,
    synced,
    confirmed,
    cap,
    refused: rejected,
    bytes,
    workOffline,
    setWorkOffline(on) {
      if (workOffline.peek() === on) {
        return;
      }
      workOffline.value = on;
      if (on) {
        // The note stays editable; edits wait in the document.
        provider.disconnect();
      } else {
        refreshHandshake();
        provider.connect();
      }
    },
    pendingEdits,
    unsaved: save.unsaved,
    saving: save.saving,
    edited,
    merged,
    fence,
    offline: {
      stage: offlineStage,
      problem: offlineProblem,
      loadProblem,
      onDevice,
      atRisk,
      captures: offlineCaptures,
      refresh: refreshCaptures,
      async remove(captureId) {
        if (prepared.store !== null) {
          await prepared.store.deleteCapture(id, captureId);
        }
        await refreshCaptures();
      },
      cleared: clearedLocally,
    },
    suggestions,
    comments,
    importPending,
    generation: () => generation,
    onBeforeHandoff(listener) {
      beforeHandoffListeners.add(listener);
      return () => beforeHandoffListeners.delete(listener);
    },
    onReplace(listener) {
      replaceListeners.add(listener);
      return () => replaceListeners.delete(listener);
    },
    onReconnect(listener) {
      reconnectListeners.add(listener);
      return () => reconnectListeners.delete(listener);
    },
    link() {
      return `${window.location.origin}${notePath(id)}`;
    },
    dispose() {
      clearTimeout(connectTimer);
      if (measureTimer !== null) {
        clearTimeout(measureTimer);
      }
      if (mergedTimer !== null) {
        clearTimeout(mergedTimer);
      }
      if (syncedTimer !== null) {
        clearTimeout(syncedTimer);
      }
      reconnectListeners.clear();
      beforeHandoffListeners.clear();
      replaceListeners.clear();
      stopCap();
      stopEditable();
      stopNetwork();
      stopGuard();
      save.dispose();
      stopConfirmed();
      stopCleared();
      suggestions.dispose();
      comments.dispose();
      window.removeEventListener('pagehide', onPageHide);
      doc.off('afterTransaction', onAfterTransaction);
      // What is stored stays; the session lets go of its slot, and the note
      // opened again in this page waits until it has (in-app navigation).
      noteReleasing(
        id,
        offline.flush().finally(() => offline.dispose()),
      );
      doc.off('update', onDocUpdate);
      provider.off('connection-close', refreshHandshake);
      provider.off('status', onStatus);
      provider.off('sync', onSync);
      provider.off('sync-status', onSyncStatus);
      provider.destroy();
      awareness.destroy();
      editor.dispose();
      doc.destroy();
    },
  };
}

/** How soon a second refused connection may reload the page again. */
const RELOAD_GUARD_MS = 60_000;

/**
 * This release cannot open the note (D34): reload once, so the page loads the
 * release that can; a second refusal within a minute leaves the banner up.
 */
function reloadOnce(id: string): void {
  try {
    const key = `jot:fence-reload:${id}`;
    const last = Number(sessionStorage.getItem(key) ?? '0');
    if (Date.now() - last < RELOAD_GUARD_MS) {
      return;
    }
    sessionStorage.setItem(key, String(Date.now()));
  } catch {
    return;
  }
  window.location.reload();
}
