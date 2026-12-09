/**
 * Wire protocol between the client's `@y/websocket` provider and the note's
 * Durable Object: the y-websocket message types (sync and awareness), plus
 * one message of jot's own that reports the note's stored size.
 *
 * Every message starts with a varuint message type.
 */

/** y-websocket: a y-protocols sync message (step 1, step 2 or update). */
export const MESSAGE_SYNC = 0;
/** y-websocket: a y-protocols awareness update. */
export const MESSAGE_AWARENESS = 1;
/** y-websocket: auth (permission denied). jot does not send it. */
export const MESSAGE_AUTH = 2;
/** y-websocket: asks for every known awareness state. */
export const MESSAGE_QUERY_AWARENESS = 3;

/**
 * jot: the note's stored size. Body: varuint bytes, varuint flags.
 * Sent on connect, after each save, and when an update is rejected.
 */
export const MESSAGE_NOTE_STATUS = 64;

/** Flag: the server rejected an update because the note is full. */
export const NOTE_STATUS_REJECTED = 1;

/**
 * jot: the note's verdict on this session (the generation fence, D34).
 * Body: varuint verdict (FENCE_*), varstring the note's generation, varuint
 * 1 when the client may seed an empty note. Sent first, and only to a socket
 * that presented the handshake: a client from before the fence does not skip
 * an unknown message's body (`@y/websocket` reads it as further messages).
 */
export const MESSAGE_NOTE_FENCE = 65;

/** Sync both ways. */
export const FENCE_ADMIT = 0;
/** A replica with nothing of its own: the server's sync step 2 is the whole note. */
export const FENCE_BOOTSTRAP = 1;
/** Edits made against another generation: no sync; hand them off, then connect again. */
export const FENCE_STALE = 2;
/** This release cannot read or seed the note: reload. */
export const FENCE_REFUSE_LAYOUT = 3;

/**
 * jot: a client asks the note to decide suggestions (D39). Body: varuint
 * request number, varuint verdict (VERDICT_*), varuint the last decision its
 * copy of the note holds, varuint count (0 to 256), then that many varstring
 * suggestion ids (none: only asks for decisions still to apply). Only
 * admitted sockets are heard; the room answers the sender alone with
 * MESSAGE_DECIDED. `shared/decisions.ts` encodes both.
 */
export const MESSAGE_DECIDE = 66;

/**
 * jot: the room's answer to MESSAGE_DECIDE, to its sender only, or unasked
 * (request 0) on connect when a granted decision is still missing from the
 * note. Body: varuint request, varuint status (DECIDE_*), varuint the number
 * granted (0: none), varuint count, per id: varstring id, varuint outcome
 * (DECISION_*), varuint the verdict the room holds; then varuint count of
 * pending decisions, each varuint number, varuint verdict, varuint count and
 * its ids.
 */
export const MESSAGE_DECIDED = 67;

/** Accept a suggestion: its insertion stays, its deletion goes. */
export const VERDICT_ACCEPT = 0;
/** Reject a suggestion: its insertion goes, its deletion stays. */
export const VERDICT_REJECT = 1;

/** Decided: the results say what the room allowed, under the number granted. */
export const DECIDE_DONE = 0;
/** This copy of the note misses the last decision (or the room's does): ask again shortly. */
export const DECIDE_RETRY = 1;
/** A granted decision is still missing from the note: apply the pending ones, then ask again. */
export const DECIDE_PENDING = 2;
/** Nothing decided: a socket the fence keeps out, a stuck note, or too many requests. */
export const DECIDE_REFUSED = 3;

/** The room holds this verdict for the id (first, or the same as the first): apply it. */
export const DECISION_ALLOW = 0;
/** Someone decided the id the other way first: apply nothing. */
export const DECISION_DENY = 1;
/** The room did not decide (the note keeps too many decisions). */
export const DECISION_REFUSED = 2;
/** The note holds no suggestion with this id: nothing to decide, nothing recorded. */
export const DECISION_MISSING = 3;

/**
 * The root that carries the last decision applied to the note (D39): key
 * `seq`, its number, written in the same transaction as the decision's effect.
 */
export const DECISIONS_ROOT = 'jot-decisions';

/**
 * The root that records who made each suggestion (D39): suggestion id to
 * `{ person, at }`, the person id from the people registry (`PEOPLE_ROOT`)
 * and the time. The relay stores it like any other content.
 */
export const SUGGESTIONS_ROOT = 'jot-suggestions';

/**
 * The second root of a note's Y.Doc, beside `lexical-y`: the people registry
 * that maps Yjs client ids to people, for blame (D19). The relay stores it
 * like any other content.
 */
export const PEOPLE_ROOT = 'jot-people';

/**
 * The root that records which captures of this device's offline edits were
 * written into the note as leftovers (D38): capture id to when it was taken
 * and the state vector the write reached (a receipt counts only where that
 * write is held too).
 * A replay checks it first, so a capture whose own record of being written was
 * lost (a failed store write, a closed tab) never goes in twice.
 */
export const LEFTOVERS_ROOT = 'jot-leftovers';

/** y-protocols sync message subtypes. */
export const SYNC_STEP_1 = 0;
export const SYNC_STEP_2 = 1;
export const SYNC_UPDATE = 2;

/** WebSocket close codes the Durable Object uses. */
export const CLOSE_MALFORMED = 1007;
export const CLOSE_GOING_AWAY = 1001;
export const CLOSE_INTERNAL_ERROR = 1011;
/** The note moved on (a new incarnation or a migration): every socket reconnects through the fence (D34). */
export const CLOSE_NOTE_UPGRADED = 4000;
