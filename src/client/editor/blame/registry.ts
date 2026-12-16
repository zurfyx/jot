/**
 * The people registry: a second root in the note's Y.Doc (PEOPLE_ROOT) that
 * maps Yjs client ids to people, so blame can name who wrote what. Yjs gives
 * every tab a new client id; the registry maps each of them to a stable
 * person, and blame groups by person.
 *
 * One attribute per client id, its value a small object with short keys
 * (it counts towards the note's 2 MB):
 *   p: person id · n: name · c: colour index · k: kind · a: asked by (person id, AI only) · s: last seen (Unix seconds)
 *
 * Everything read from it is untrusted input from strangers.
 */
import * as Y from '@y/y';

import { PEOPLE_ROOT } from '../../../shared/protocol';
import { PEER_COLORS, type PeerUser } from '../presence';

export type PersonKind = 'person' | 'demo' | 'ai';

export interface RegistryEntry {
  personId: string;
  name: string;
  color: number;
  kind: PersonKind;
  /** For AI: the person id of who asked. */
  askedBy?: string;
  /** Unix seconds. */
  seen: number;
}

/** A person, merged over all their client ids. */
export interface BlamePerson {
  id: string;
  name: string;
  color: number;
  kind: PersonKind;
  askedBy?: string;
  /** Unix seconds; the latest over their client ids. */
  seen: number;
}

/** Origin of the registry's own transactions. */
export const REGISTRY_ORIGIN = 'jot-people';

/**
 * `seen` is refreshed at most this often while editing. Each refresh leaves a
 * little behind for good (the old value's tombstone, and the split it makes in
 * the writer's run of items: an entry of about 88 bytes holds about 249 after
 * ten refreshes), so it is rare.
 */
export const SEEN_REFRESH_MS = 10 * 60_000;

/** How far ahead of this browser's clock a `seen` may claim to be, in seconds. */
export const SEEN_ALLOWANCE_S = 5 * 60;

const PERSON_ID_KEY = 'jot:person';
const CLIENTS_KEY = 'jot:clients';
const CLIENT_CLOCKS_KEY = 'jot:client-clocks';
const MAX_OWN_CLIENTS = 100;
const MAX_NAME = 40;
const MAX_ID = 32;

/** Fallback clock bounds when localStorage is unavailable (private mode). */
const pageClientClocks = new Map<number, number>();

export function peopleRoot(doc: Y.Doc): Y.Node {
  return doc.get(PEOPLE_ROOT);
}

/** The id of a page whose storage refuses it, kept for the page's life (one person per tab). */
let pagePersonId: string | null = null;

/** This browser's stable person id (this page's own where storage refuses it). */
export function localPersonId(): string {
  if (pagePersonId !== null) {
    return pagePersonId;
  }
  try {
    const stored = localStorage.getItem(PERSON_ID_KEY);
    if (stored !== null && /^[\w-]{8,32}$/.test(stored)) {
      return stored;
    }
  } catch {
    // Private mode: a new person per page.
  }
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  const id = btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  try {
    localStorage.setItem(PERSON_ID_KEY, id);
    if (localStorage.getItem(PERSON_ID_KEY) === id) {
      return id;
    }
  } catch {
    // As above.
  }
  // Storage didn't keep it: the same id for every caller on this page, so
  // blame and suggestions name one person.
  pagePersonId = id;
  return id;
}

/** The Yjs client ids this browser's sessions have registered, newest last. */
export function ownClientIds(): Set<number> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(CLIENTS_KEY) ?? '[]');
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((id): id is number => Number.isSafeInteger(id)));
    }
  } catch {
    // Unreadable: no sessions of ours are known.
  }
  return new Set();
}

function rememberClientId(clientID: number): void {
  try {
    const ids = [...ownClientIds()].filter((id) => id !== clientID);
    ids.push(clientID);
    localStorage.setItem(CLIENTS_KEY, JSON.stringify(ids.slice(-MAX_OWN_CLIENTS)));
  } catch {
    // Private mode: only this page's session is known as ours.
  }
}

/**
 * Exclusive upper clock bound written locally by this browser per Yjs client id.
 * Items under a retired client id at clocks >= its recorded bound were never
 * written by this browser and must not be attributed to "You" (D45).
 */
export function ownClientClocks(): Map<number, number> {
  const out = new Map<number, number>();
  try {
    const raw = localStorage.getItem(CLIENT_CLOCKS_KEY);
    if (raw !== null) {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
          const clientID = Number(key);
          if (
            Number.isSafeInteger(clientID) &&
            clientID >= 0 &&
            typeof value === 'number' &&
            Number.isSafeInteger(value) &&
            value > 0
          ) {
            out.set(clientID, value);
          }
        }
      }
    }
  } catch {
    // Unreadable: fall through to in-memory page bounds below.
  }
  // Always merge in-memory fallback bounds (e.g. when getItem succeeds but setItem throws QuotaExceededError).
  for (const [clientID, clock] of pageClientClocks) {
    const prev = out.get(clientID) ?? 0;
    if (clock > prev) {
      out.set(clientID, clock);
    }
  }
  return out;
}

/** Records that this browser locally wrote up to exclusive clock `nextClock` under `clientID`. */
export function recordOwnClientClock(clientID: number, nextClock: number): void {
  if (
    !Number.isSafeInteger(clientID) ||
    clientID < 0 ||
    !Number.isSafeInteger(nextClock) ||
    nextClock <= 0
  ) {
    return;
  }
  rememberClientId(clientID);
  try {
    const clocks = ownClientClocks();
    const prev = clocks.get(clientID) ?? 0;
    if (nextClock <= prev) {
      return;
    }
    // Keep newest client ids bounded by MAX_OWN_CLIENTS.
    clocks.delete(clientID);
    clocks.set(clientID, nextClock);
    const entries = [...clocks.entries()].slice(-MAX_OWN_CLIENTS);
    const encoded = JSON.stringify(Object.fromEntries(entries));
    localStorage.setItem(CLIENT_CLOCKS_KEY, encoded);
    if (localStorage.getItem(CLIENT_CLOCKS_KEY) === encoded) {
      return;
    }
  } catch {
    // Fall through to in-memory page map when storage refuses writes.
  }
  const prev = pageClientClocks.get(clientID) ?? 0;
  if (nextClock > prev) {
    pageClientClocks.set(clientID, nextClock);
  }
}

/** Returns the exclusive next clock for `doc.clientID` in `doc.store`. */
export function docClientClock(doc: Y.Doc): number {
  const structs = doc.store.clients.get(doc.clientID);
  if (structs === undefined || structs.length === 0) {
    return 0;
  }
  const last = structs[structs.length - 1]!;
  return last.id.clock + last.length;
}

/** Tests only: clear in-memory fallback clock bounds. */
export function resetPageClientClocks(): void {
  pageClientClocks.clear();
}

/** Who "you" are when reading a registry: your person id and your sessions' client ids. */
export interface LocalIdentity {
  personId: string;
  clients: ReadonlySet<number>;
}

export function localIdentity(): LocalIdentity {
  return { personId: localPersonId(), clients: ownClientIds() };
}

function isKind(value: unknown): value is PersonKind {
  return value === 'person' || value === 'demo' || value === 'ai';
}

/** One registry value, defensively. */
export function parseEntry(value: unknown): RegistryEntry | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const { p, n, c, k, a, s } = value as Record<string, unknown>;
  if (typeof p !== 'string' || p === '' || typeof n !== 'string') {
    return null;
  }
  const color =
    typeof c === 'number' && Number.isFinite(c) ? Math.abs(Math.trunc(c)) % PEER_COLORS : 0;
  const entry: RegistryEntry = {
    personId: p.slice(0, MAX_ID),
    name: n.trim().slice(0, MAX_NAME) || 'Someone',
    color,
    kind: isKind(k) ? k : 'person',
    seen: typeof s === 'number' && Number.isFinite(s) ? s : 0,
  };
  if (entry.kind === 'ai' && typeof a === 'string' && a !== '') {
    entry.askedBy = a.slice(0, MAX_ID);
  }
  return entry;
}

function encodeEntry(entry: RegistryEntry): Record<string, string | number> {
  const value: Record<string, string | number> = {
    p: entry.personId,
    n: entry.name.slice(0, MAX_NAME),
    c: entry.color,
    k: entry.kind,
    s: entry.seen,
  };
  if (entry.askedBy !== undefined) {
    value.a = entry.askedBy;
  }
  return value;
}

/** Writes the entry for `clientID` (PR "example" and PR "ai" write their peers' too). */
export function writeEntry(doc: Y.Doc, clientID: number, entry: RegistryEntry): void {
  doc.transact(() => {
    peopleRoot(doc).setAttr(String(clientID), encodeEntry(entry));
  }, REGISTRY_ORIGIN);
}

export interface Registry {
  /** Client id to person id. */
  clients: Map<number, string>;
  /** Person id to person. */
  people: Map<string, BlamePerson>;
}

/**
 * Reads the registry. Never throws.
 *
 * Entries are strangers' input. Anyone can write any entry (there are no
 * accounts), so: a `seen` beyond now plus a small allowance counts as never
 * seen, so a forged entry can't name a person for good; an entry for one of your own
 * sessions' client ids is always you; and an entry claiming your person id
 * from a client id that isn't yours is a separate person, never "You".
 */
export function readRegistry(
  doc: Y.Doc,
  identity: LocalIdentity = { personId: '', clients: new Set() },
  now: number = Date.now(),
): Registry {
  const latest = Math.floor(now / 1000) + SEEN_ALLOWANCE_S;
  const clients = new Map<number, string>();
  const people = new Map<string, BlamePerson>();
  try {
    for (const [key, value] of peopleRoot(doc).attrEntries() as Iterable<[unknown, unknown]>) {
      const clientID = Number(key);
      const entry = parseEntry(value);
      if (!Number.isSafeInteger(clientID) || clientID < 0 || entry === null) {
        continue;
      }
      if (entry.seen > latest) {
        // From the future: a forgery (or a badly wrong clock). Capping it at
        // "now" would let it outrank every honest entry for good.
        entry.seen = 0;
      }
      if (identity.clients.has(clientID)) {
        entry.personId = identity.personId;
        entry.kind = 'person';
        delete entry.askedBy;
      } else if (entry.personId === identity.personId) {
        entry.personId = `~${clientID}`;
      }
      clients.set(clientID, entry.personId);
      const known = people.get(entry.personId);
      // The newest entry names the person (they may have renamed since).
      if (known === undefined || entry.seen >= known.seen) {
        people.set(entry.personId, {
          id: entry.personId,
          name: entry.name,
          color: entry.color,
          kind: entry.kind,
          askedBy: entry.askedBy,
          seen: entry.seen,
        });
      }
    }
  } catch {
    // A registry blame cannot read names nobody.
  }
  return { clients, people };
}

/**
 * Writes this session's own entry (kind `person`) and remembers its client id
 * as this browser's, so readers here always take it for "you". Every write
 * of a person's own entry goes through here: the tracker below, and Ask AI
 * registering the asker before jot AI's edit names them.
 */
export function writeLocalEntry(
  doc: Y.Doc,
  personId: string,
  user: PeerUser,
  now: number = Date.now(),
): void {
  rememberClientId(doc.clientID);
  writeEntry(doc, doc.clientID, {
    personId,
    name: user.name,
    color: user.color,
    kind: 'person',
    seen: Math.floor(now / 1000),
  });
  recordOwnClientClock(doc.clientID, docClientClock(doc));
}

/**
 * Keeps this session's entry: written on its first edit (an insert or a
 * deletion), and `seen` refreshed at most every ten minutes while editing.
 * Viewing alone writes nothing, so a visit does not grow the note. The check
 * per transaction is a couple of comparisons.
 */
export function trackLocalPerson(
  doc: Y.Doc,
  user: () => PeerUser,
  personId: string = localPersonId(),
): () => void {
  let writtenFor = -1;
  let writtenAt = 0;
  let queued = false;
  let stopped = false;
  const write = () => {
    queued = false;
    if (stopped) {
      return;
    }
    writtenFor = doc.clientID;
    writtenAt = Date.now();
    try {
      writeLocalEntry(doc, personId, user(), writtenAt);
    } catch {
      // Never let blame break editing.
    }
  };
  const onTransaction = (tr: Y.Transaction) => {
    if (tr.local && tr.insertSet.clients.has(doc.clientID)) {
      const nextClock = tr.afterState.get(doc.clientID);
      if (nextClock !== undefined && nextClock > 0) {
        recordOwnClientClock(doc.clientID, nextClock);
      }
    }
    if (
      queued ||
      !tr.local ||
      tr.origin === REGISTRY_ORIGIN ||
      (writtenFor === doc.clientID && Date.now() - writtenAt < SEEN_REFRESH_MS) ||
      (!tr.insertSet.clients.has(doc.clientID) && tr.deleteSet.isEmpty())
    ) {
      return;
    }
    // Outside the transaction that is finishing.
    queued = true;
    queueMicrotask(write);
  };
  doc.on('afterTransaction', onTransaction);
  return () => {
    stopped = true;
    doc.off('afterTransaction', onTransaction);
  };
}
