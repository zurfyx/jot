import { buildEditorFromExtensions, getExtensionDependencyFromEditor } from '@lexical/extension';
import {
  createYCollabConfig,
  createYDoc,
  createYServerLayoutUpgrade,
  parseYGeneration,
  YCollabExtension,
  type YGeneration,
} from '@lexical/y';
import { WebsocketProvider } from '@y/websocket';
import { defineExtension } from 'lexical';
import * as decoding from 'lib0/decoding';

import { handshakeParams } from '../../shared/fence';
import { isNoteId } from '../../shared/ids';
import { jotNodesExtension } from '../../shared/nodes';
import {
  FENCE_ADMIT,
  FENCE_BOOTSTRAP,
  MESSAGE_NOTE_FENCE,
  MESSAGE_NOTE_STATUS,
} from '../../shared/protocol';
import { SCHEMA_VERSION } from '../../shared/schema';

export function openNote(element: HTMLElement, id: string, server = 'wss://jot.rovira.sh') {
  // jot's relay only opens 22-character note ids; anything else is a 400.
  if (!isNoteId(id)) throw new Error('Not a jot note id');
  const doc = createYDoc();
  const editor = buildEditorFromExtensions(
    defineExtension({
      name: 'my-app/note',
      dependencies: [
        jotNodesExtension, // every node a jot note can hold: lists, tables, suggestions…
        createYCollabConfig({
          doc,
          schemaVersion: SCHEMA_VERSION, // jot's: with a lower one, its notes open read only
          layoutUpgrade: createYServerLayoutUpgrade(), // the relay migrates older notes
          synced: false, // binding.initialize() after the first sync
          // Say why a note is read only: a newer schema, a node it doesn't register…
          onYStatus: (status) => {
            element.title = status.kind === 'readonly' ? `Read only: ${status.cause.code}` : '';
          },
        }),
      ],
    }),
  );
  const { binding, collab } = getExtensionDependencyFromEditor(editor, YCollabExtension).output;
  editor.setRootElement(element);
  // Typing only while the binding can write: after the first sync, unless read only.
  const editable = () => {
    element.contentEditable = String(editor.isEditable());
  };
  editor.registerEditableListener(editable);
  editable();

  // The handshake goes in the socket's URL: the generation this copy belongs to
  // (none yet) and whether it holds anything of its own. Once synced, it holds the
  // note as it was, so it counts as material: a note that moved on meanwhile (migrated,
  // or expired and created again) answers stale, and never takes this copy's text.
  let generation: YGeneration | null = null;
  let offered: YGeneration | null = null;
  const params = () => {
    const handshake = collab.handshake(generation);
    return handshakeParams({ ...handshake, material: handshake.material || generation !== null });
  };
  const provider = new WebsocketProvider(`${server}/api/n`, `${id}/ws`, doc, { params: params() });
  provider.on('connection-close', () => {
    provider.params = params(); // read again for the next connection
  });
  // The relay's verdict comes first, before any sync message.
  provider.messageHandlers[MESSAGE_NOTE_FENCE] = (_encoder, decoder) => {
    const verdict = decoding.readVarUint(decoder);
    const noteGeneration = parseYGeneration(decoding.readVarString(decoder));
    decoding.readVarUint(decoder); // 1 when this client may seed an empty note
    if (verdict === FENCE_ADMIT || verdict === FENCE_BOOTSTRAP) {
      offered = noteGeneration;
    } else {
      // The note moved on since these edits, or this release can't read it.
      provider.disconnect();
      collab.freeze(); // read only; keep what it returns to put back later
    }
  };
  // The note's stored size, and whether the relay refused an update.
  provider.messageHandlers[MESSAGE_NOTE_STATUS] = (_encoder, decoder) => {
    decoding.readVarUint(decoder); // stored bytes
    decoding.readVarUint(decoder); // flags: 1 when an update was refused
  };
  provider.on('sync', (synced: boolean) => {
    if (!synced) return;
    generation = offered; // from here on, this copy is of the note's generation
    binding.initialize(); // a no-op after the first time
  });
  return { doc, editor, provider };
}
