/**
 * Wire protocol between the client's `@y/websocket` provider and the note's
 * Durable Object: the y-websocket message types (sync and awareness), plus
 * jot's own: the note's stored size (64), the generation fence's verdict (65,
 * D34) and the two that order suggestion decisions (66 and 67, D39).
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
 * jot: a client asks the note to commit a decision (D39). Body: varuint
 * request number, varuint verdict (VERDICT_*), varuint base (the number of
 * the last decision the client's copy holds), varuint count (1 to 256), that
 * many varstring suggestion ids, then varuint8array the decision's Yjs update,
 * computed by the client against its copy. Only admitted sockets are heard;
 * the room answers the sender alone with MESSAGE_DECIDED. `shared/decisions.ts`
 * encodes both.
 */
export const MESSAGE_DECIDE = 66;

/**
 * jot: the room's answer to MESSAGE_DECIDE, to its sender only; or unasked
 * (request 0) to sockets that connected with the `jd` parameter: the number of
 * the note's last decision (DECIDED_SEQ, before each sync step 2), or a
 * committed decision's update with its number and committed ids + verdict
 * (DECIDED_COMMIT, to every such socket; the others get the update as a plain
 * sync update). Body: varuint request, varuint status (DECIDED_*), varuint the
 * note's decision number, varuint count, per id: varstring id, varuint the
 * verdict the room holds (for DECIDED_DENIED, conflicting ids; for
 * DECIDED_COMMIT, the ids committed by this decision); for DECIDED_COMMIT,
 * then varuint8array the update.
 */
export const MESSAGE_DECIDED = 67;

/** Accept a suggestion: its insertion stays, its deletion goes. */
export const VERDICT_ACCEPT = 0;
/** Reject a suggestion: its insertion goes, its deletion stays. */
export const VERDICT_REJECT = 1;

/** Committed: the update is in the note, under the number sent. */
export const DECIDED_ALLOWED = 0;
/** The base is not the note's last decision: catch up to the number sent, compute again. */
export const DECIDED_STALE = 1;
/** Some ids were decided the other way: the ids listed, with their verdicts; nothing committed. */
export const DECIDED_DENIED = 2;
/** Nothing committed: a fenced socket, a stuck note, a full note, or too many decisions. */
export const DECIDED_REFUSED = 3;
/** Unasked (request 0): the number of the last decision the note holds. */
export const DECIDED_SEQ = 4;
/** Unasked (request 0): a committed decision's update and its number, together. */
export const DECIDED_COMMIT = 5;

/**
 * The root that records who made each suggestion (D39): suggestion id to
 * `{ person, at }`, the person id from the people registry (`PEOPLE_ROOT`)
 * and the time. The relay stores it like any other content.
 */
export const SUGGESTIONS_ROOT = 'jot-suggestions';

/**
 * The root that holds comment threads (D45): comment id to thread metadata,
 * replies and `+1` reactions. Anchors live in `lexical-y` as `@lexical/mark`
 * (`markIds`) NodeState. The relay stores it like any other content.
 */
export const COMMENTS_ROOT = 'jot-comments';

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
