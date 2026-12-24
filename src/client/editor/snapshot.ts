/**
 * Portable `.jot` binary format (`JOT1`) and `/s#...` read-only snapshot URLs
 * (D46).
 *
 * Wire layout:
 *   bytes 0..3: ASCII magic `JOT1` (`0x4A, 0x4F, 0x54, 0x31`)
 *   bytes 4..N: compacted `Y.encodeStateAsUpdate(doc)` (<= NOTE_MAX_BYTES)
 *
 * Snapshot URL:
 *   `${origin}/s#${base64url(deflateRaw(JOT1 || state))}`
 *
 * Everything decoded from a `.jot` file or `#fragment` is untrusted input:
 * streaming decompression aborts immediately past `NOTE_MAX_BYTES + 4`, and
 * `readYState` verifies well-formed layout 4 + schema compatibility (D43)
 * before any state is rendered or handed off into a live note.
 */
import { UNSUPPORTED_LAYOUT_WARNING, UNSUPPORTED_SCHEMA_WARNING } from '@lexical/y';
import { createYDoc, readYState, YHeadlessError } from '@lexical/y/headless';
import * as Y from '@y/y';

import { NOTE_MAX_BYTES } from '../../shared/limits';
import { jotNodesExtension } from '../../shared/nodes';
import { SCHEMA_VERSION } from '../../shared/schema';

/** 4-byte ASCII magic header (`JOT1`). */
export const JOT_MAGIC = new Uint8Array([0x4a, 0x4f, 0x54, 0x31]);
export const JOT_HEADER_BYTES = JOT_MAGIC.byteLength;

/** Maximum total bytes of a `.jot` file or decompressed snapshot payload. */
export const JOT_MAX_FILE_BYTES = NOTE_MAX_BYTES + JOT_HEADER_BYTES;

/** Maximum full snapshot URL length (`${origin}/s#${encoded}`). */
export const SNAPSHOT_URL_MAX_CHARS = 16_000;

/** Upper bound on a `#fragment` base64url string before attempting decode. */
const MAX_FRAGMENT_CHARS = Math.ceil((JOT_MAX_FILE_BYTES * 4) / 3) + 1024;

export type SnapshotErrorCode =
  | 'empty'
  | 'too-large'
  | 'invalid-magic'
  | 'corrupt'
  | 'unsupported-layout'
  | 'unsupported-schema'
  | 'unreadable'
  | 'unsupported-browser';

export type DecodeSnapshotResult =
  | { ok: true; state: Uint8Array; bytes: number }
  | { ok: false; code: SnapshotErrorCode; message: string };

export type SnapshotUrlResult =
  | { ok: true; url: string; bytes: number }
  | {
      ok: false;
      reason: 'too-large' | 'unsupported' | 'failed';
      urlLength?: number;
      bytes: number;
    };

/** Thrown by streaming decompression the instant decompressed bytes pass `maxBytes`. */
export class SnapshotSizeError extends Error {
  constructor() {
    super('Snapshot exceeds the 2 MB note limit.');
    this.name = 'SnapshotSizeError';
  }
}

/** Prepends the 4-byte `JOT1` header to an encoded Yjs state update. */
export function encodeJotState(state: Uint8Array): Uint8Array {
  const out = new Uint8Array(JOT_HEADER_BYTES + state.byteLength);
  out.set(JOT_MAGIC, 0);
  out.set(state, JOT_HEADER_BYTES);
  return out;
}

/**
 * Encodes a live `Y.Doc` into a compacted `JOT1` payload. Compacting through a
 * gc-on scratch doc strips dead undo-stack items while keeping every live text,
 * blame, suggestion and comment item under its original client id and clock.
 */
export function encodeJotFile(doc: Y.Doc): Uint8Array {
  const scratch = createYDoc(Y.encodeStateAsUpdate(doc));
  try {
    return encodeJotState(Y.encodeStateAsUpdate(scratch));
  } finally {
    scratch.destroy();
  }
}

function hasJotMagic(bytes: Uint8Array): boolean {
  if (bytes.byteLength < JOT_HEADER_BYTES) {
    return false;
  }
  for (let i = 0; i < JOT_HEADER_BYTES; i++) {
    if (bytes[i] !== JOT_MAGIC[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Validates untrusted `JOT1` bytes: magic header, non-empty well-formed Yjs
 * update, `<= NOTE_MAX_BYTES`, and layout/schema compatibility with this build
 * (rejecting unreadable, pre-freeze/older-layout and future-schema payloads
 * cleanly per D43).
 */
export function decodeJotFile(bytes: Uint8Array): DecodeSnapshotResult {
  if (bytes.byteLength === 0) {
    return { ok: false, code: 'empty', message: 'This file is empty.' };
  }
  if (!hasJotMagic(bytes)) {
    return { ok: false, code: 'invalid-magic', message: "This doesn't look like a .jot file." };
  }
  const state = bytes.slice(JOT_HEADER_BYTES);
  if (state.byteLength === 0) {
    return { ok: false, code: 'empty', message: 'This .jot file has no note data.' };
  }
  if (state.byteLength > NOTE_MAX_BYTES) {
    return {
      ok: false,
      code: 'too-large',
      message: "This note is over jot's 2 MB limit and can't be opened.",
    };
  }
  const checkDoc = createYDoc(null, { gc: false });
  try {
    Y.decodeUpdate(state);
    Y.applyUpdate(checkDoc, state);
    if (checkDoc.store.pendingStructs !== null || checkDoc.store.pendingDs !== null) {
      return {
        ok: false,
        code: 'corrupt',
        message: "This .jot file is incomplete and can't be opened.",
      };
    }
  } catch {
    return {
      ok: false,
      code: 'corrupt',
      message: "This .jot file is damaged and can't be read.",
    };
  } finally {
    checkDoc.destroy();
  }
  try {
    readYState(
      state,
      {
        extensions: [jotNodesExtension],
        schemaVersion: SCHEMA_VERSION,
        onWarn: null,
      },
      () => true,
    );
  } catch (error) {
    if (error instanceof YHeadlessError) {
      if (error.code === 'not-initialized') {
        return {
          ok: false,
          code: 'corrupt',
          message: 'This .jot file has no readable note content.',
        };
      }
      if (error.code === 'read-only') {
        if (error.warnings.some((w) => w.code === UNSUPPORTED_SCHEMA_WARNING)) {
          return {
            ok: false,
            code: 'unsupported-schema',
            message: 'This snapshot was written by a newer version of jot.',
          };
        }
        if (error.warnings.some((w) => w.code === UNSUPPORTED_LAYOUT_WARNING)) {
          return {
            ok: false,
            code: 'unsupported-layout',
            message: "This snapshot uses a note layout this version of jot can't open.",
          };
        }
        return {
          ok: false,
          code: 'unreadable',
          message: "This snapshot contains content this version of jot can't read.",
        };
      }
    }
    return {
      ok: false,
      code: 'corrupt',
      message: "This .jot file is damaged and can't be read.",
    };
  }
  return { ok: true, state, bytes: state.byteLength };
}

/** Encodes bytes to unpadded base64url without overflowing the argument stack. */
export function toBase64Url(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const BASE64URL = /^[A-Za-z0-9_-]+$/;

/** Decodes strict unpadded base64url; returns null on invalid input. */
export function fromBase64Url(text: string): Uint8Array | null {
  if (text.length === 0 || text.length % 4 === 1 || !BASE64URL.test(text)) {
    return null;
  }
  const padded =
    text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function concatChunks(chunks: readonly Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** Compresses bytes with raw DEFLATE using the browser's `CompressionStream`. */
export async function compressDeflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream !== 'function') {
    throw new Error('CompressionStream is not supported');
  }
  const cs = new CompressionStream('deflate-raw');
  const writer = cs.writable.getWriter();
  const writePromise = writer
    .write(bytes as Uint8Array<ArrayBuffer>)
    .then(() => writer.close())
    .catch(() => {
      // Surfacing happens on the readable side.
    });
  const reader = cs.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
    await writePromise;
  }
  return concatChunks(chunks, total);
}

/**
 * Bounded input slice fed into `DecompressionStream` per write. At DEFLATE's
 * theoretical 1032:1 maximum compression ratio, a 4 KB slice inflates to at
 * most ~4 MB before backpressure (`writer.ready`) lets the reader abort.
 */
const DECOMPRESS_SLICE_BYTES = 4 * 1024;

/**
 * Decompresses raw DEFLATE bytes chunk-by-chunk, feeding compressed input in
 * bounded slices and aborting both reader and writer immediately if
 * decompressed output exceeds `maxBytes` (zip-bomb protection: never buffers
 * unbounded output or inflates a whole bomb up front).
 */
export async function decompressDeflateRaw(
  bytes: Uint8Array,
  maxBytes: number = JOT_MAX_FILE_BYTES,
): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('DecompressionStream is not supported');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();
  let aborted = false;

  const feed = (async () => {
    try {
      for (
        let offset = 0;
        offset < bytes.byteLength && !aborted;
        offset += DECOMPRESS_SLICE_BYTES
      ) {
        await writer.ready;
        if (aborted) {
          break;
        }
        const slice = bytes.subarray(
          offset,
          Math.min(offset + DECOMPRESS_SLICE_BYTES, bytes.byteLength),
        );
        await writer.write(slice as Uint8Array<ArrayBuffer>);
      }
      if (!aborted) {
        await writer.close();
      }
    } catch {
      // Aborted on size limit or invalid stream; reader reports the failure.
    }
  })();

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      total += value.byteLength;
      if (total > maxBytes) {
        aborted = true;
        await Promise.allSettled([reader.cancel(), writer.abort()]);
        throw new SnapshotSizeError();
      }
      chunks.push(value);
    }
  } finally {
    aborted = true;
    reader.releaseLock();
    await feed;
  }
  return concatChunks(chunks, total);
}

/**
 * Builds a permanent `/s#<base64url-deflated>` snapshot URL for a note.
 * Enforces the full-URL cap (`SNAPSHOT_URL_MAX_CHARS`, ~16,000 chars) and
 * reports when the browser lacks `CompressionStream` so callers can offer a
 * one-click `.jot` download instead.
 */
export async function buildSnapshotUrl(
  source: Y.Doc | Uint8Array,
  origin: string,
  maxUrlChars: number = SNAPSHOT_URL_MAX_CHARS,
): Promise<SnapshotUrlResult> {
  const jot = source instanceof Uint8Array ? encodeJotState(source) : encodeJotFile(source);
  const bytes = jot.byteLength;
  if (typeof CompressionStream !== 'function') {
    return { ok: false, reason: 'unsupported', bytes };
  }
  try {
    const compressed = await compressDeflateRaw(jot);
    const url = `${origin}/s#${toBase64Url(compressed)}`;
    if (url.length > maxUrlChars) {
      return { ok: false, reason: 'too-large', urlLength: url.length, bytes };
    }
    return { ok: true, url, bytes };
  } catch {
    return { ok: false, reason: 'failed', bytes };
  }
}

/** Decodes and validates a `/s#<payload>` URL fragment (with or without leading `#`). */
export async function decodeSnapshotFragment(
  fragment: string,
  maxBytes: number = JOT_MAX_FILE_BYTES,
): Promise<DecodeSnapshotResult> {
  const raw = fragment.startsWith('#') ? fragment.slice(1) : fragment;
  if (raw.length === 0) {
    return {
      ok: false,
      code: 'empty',
      message: 'This snapshot link has no note data in its address.',
    };
  }
  if (raw.length > MAX_FRAGMENT_CHARS) {
    return {
      ok: false,
      code: 'too-large',
      message: "This snapshot is over jot's 2 MB limit and can't be opened.",
    };
  }
  const compressed = fromBase64Url(raw);
  if (compressed === null) {
    return {
      ok: false,
      code: 'corrupt',
      message: "This snapshot link is damaged or incomplete and can't be opened.",
    };
  }
  if (typeof DecompressionStream !== 'function') {
    return {
      ok: false,
      code: 'unsupported-browser',
      message: "This browser can't open compressed snapshot links.",
    };
  }
  let decompressed: Uint8Array;
  try {
    decompressed = await decompressDeflateRaw(compressed, maxBytes);
  } catch (error) {
    if (error instanceof SnapshotSizeError) {
      return {
        ok: false,
        code: 'too-large',
        message: "This snapshot is over jot's 2 MB limit and can't be opened.",
      };
    }
    return {
      ok: false,
      code: 'corrupt',
      message: "This snapshot link is damaged or incomplete and can't be opened.",
    };
  }
  return decodeJotFile(decompressed);
}

/** Turns a note title into `<slug>.jot`, falling back to `jot-note.jot`. */
export function jotFilename(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/, '');
  return `${slug || 'jot-note'}.jot`;
}

/** Downloads `bytes` as a `.jot` file in the browser. */
export function downloadJotBytes(bytes: Uint8Array, title: string): void {
  const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = jotFilename(title);
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Keep the blob URL alive briefly so the browser finishes starting the download.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Reads and validates a `.jot` file from a file picker or drag-and-drop. */
export async function readJotFileInput(file: Blob): Promise<DecodeSnapshotResult> {
  if (file.size === 0) {
    return { ok: false, code: 'empty', message: 'This file is empty.' };
  }
  if (file.size > JOT_MAX_FILE_BYTES) {
    return {
      ok: false,
      code: 'too-large',
      message: "This file is over jot's 2 MB limit and can't be opened.",
    };
  }
  try {
    const buffer = await file.arrayBuffer();
    return decodeJotFile(new Uint8Array(buffer));
  } catch {
    return { ok: false, code: 'corrupt', message: "This file couldn't be read." };
  }
}
