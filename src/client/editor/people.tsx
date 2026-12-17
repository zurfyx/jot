import type { Awareness } from '@y/protocols/awareness';
import { type CSSProperties, useEffect, useMemo, useState } from 'react';

import { parsePeerUser } from './presence';
import { hasLiveCaret } from './RemoteCarets';
import type { NoteSession } from './session';

/** Someone whose caret moved this recently is "editing"; otherwise "idle". */
const EDITING_MS = 60_000;

export interface Person {
  clientID: number;
  name: string;
  color: number;
  self: boolean;
  state: 'editing' | 'idle';
  /** True for a remote collaborator with an active resolvable caret in the note. */
  hasCaret: boolean;
}

interface Activity {
  /** When each client's caret last moved (0: not since it arrived). */
  moved: Map<number, { cursor: string; at: number }>;
}

const activities = new WeakMap<Awareness, Activity>();

/**
 * Caret movements per client, watched from the first time anyone asks (the
 * top bar mounts with the page), so "editing" covers what happened before
 * the popover or Note info opened.
 */
function activityOf(awareness: Awareness): Activity {
  let activity = activities.get(awareness);
  if (activity === undefined) {
    const created: Activity = { moved: new Map() };
    const record = () => {
      const now = Date.now();
      for (const [clientID, state] of awareness.getStates()) {
        const cursor = JSON.stringify(state.cursor ?? null);
        const seen = created.moved.get(clientID);
        if (seen === undefined || seen.cursor !== cursor) {
          // A caret seen for the first time counts as idle until it moves.
          created.moved.set(clientID, { cursor, at: seen === undefined ? 0 : now });
        }
      }
      for (const clientID of created.moved.keys()) {
        if (!awareness.getStates().has(clientID)) {
          created.moved.delete(clientID);
        }
      }
    };
    record();
    // Lives as long as the awareness: destroying it drops its listeners.
    awareness.on('change', record);
    activities.set(awareness, created);
    activity = created;
  }
  return activity;
}

function readPeople(session: NoteSession): Person[] {
  const { awareness } = session;
  const { moved } = activityOf(awareness);
  const now = Date.now();
  const next: Person[] = [];
  for (const [clientID, state] of awareness.getStates()) {
    const user = parsePeerUser(state.user);
    if (user === null) {
      continue;
    }
    const self = clientID === awareness.clientID;
    next.push({
      clientID,
      name: user.name,
      color: user.color,
      self,
      state: now - (moved.get(clientID)?.at ?? 0) < EDITING_MS ? 'editing' : 'idle',
      hasCaret: false,
    });
  }
  next.sort((a, b) => Number(b.self) - Number(a.self) || a.clientID - b.clientID);
  return next;
}

/**
 * Everyone on the note now, from awareness: you first, then the others.
 * Pass `{ checkCarets: true }` (e.g. while the People & Share popover is open)
 * to resolve whether remote collaborators have active carets on demand.
 */
export function usePeople(session: NoteSession, options?: { checkCarets?: boolean }): Person[] {
  const { awareness } = session;
  const checkCarets = options?.checkCarets ?? false;
  const [people, setPeople] = useState<Person[]>(() => readPeople(session));

  useEffect(() => {
    const update = () => setPeople(readPeople(session));
    update();
    awareness.on('change', update);
    const stopStatus = checkCarets ? session.status.subscribe(update) : null;
    // "editing" turns "idle" with time, not only with changes.
    const timer = setInterval(update, 15_000);
    return () => {
      awareness.off('change', update);
      stopStatus?.();
      clearInterval(timer);
    };
  }, [awareness, session, checkCarets]);

  return useMemo(
    () =>
      checkCarets
        ? people.map((person) => ({
            ...person,
            hasCaret: !person.self && hasLiveCaret(session, person.clientID),
          }))
        : people,
    [people, checkCarets, session],
  );
}

/** Slices `people` into the faces shown in the top bar (3 on desktop, 2 on phone) and overflow count. */
export function visibleFaces<T>(
  people: readonly T[],
  phone: boolean,
): { shown: T[]; more: number } {
  const maxFaces = phone ? 2 : 3;
  const shown = people.slice(0, maxFaces);
  return { shown, more: Math.max(0, people.length - shown.length) };
}

/** Accessible name for the top-right facepile button. */
export function facepileLabel(count: number): string {
  return count > 0 ? `People and sharing, ${count} online` : 'People and sharing';
}

export function peerStyle(color: number): CSSProperties {
  return { '--peer': `var(--peer-${color})` } as CSSProperties;
}

/** The avatar initial for a person's name (Unicode-safe). */
export function initial(name: string): string {
  return Array.from(name.trim())[0]?.toUpperCase() ?? '?';
}
