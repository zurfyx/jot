/**
 * The app schema version jot records in every note it writes (`@lexical/y`'s
 * `schemaVersion`). Raise it in the release that first writes something an older jot
 * can't keep: a new node type, or a changed stored state. A tab still running the older
 * jot then opens the notes the newer one wrote read only, with the reload banner, instead
 * of editing over what it can't read (D29).
 *
 * 2: suggestions (D39), ids on text as the two `@lexical/mark` suggestion
 * flavors' NodeState. Version 1 would show both texts of a replacement as
 * plain text and edit them, so a version 1 tab opens any note version 2 wrote
 * read only.
 */
export const SCHEMA_VERSION = 2;
