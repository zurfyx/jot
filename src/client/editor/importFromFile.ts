/**
 * Lazy entry point for importing a `.jot` file from the landing page's left
 * fan card (D46). Dynamically imported only when a person chooses or drops a
 * file so the landing bundle never statically pulls Yjs or Lexical.
 */
import { stageImport } from './importHandoff';
import { readJotFileInput, type SnapshotErrorCode } from './snapshot';

export type ImportFileResult =
  { ok: true; path: string } | { ok: false; code: SnapshotErrorCode; message: string };

export async function importJotFile(file: Blob): Promise<ImportFileResult> {
  const decoded = await readJotFileInput(file);
  if (!decoded.ok) {
    return decoded;
  }
  return { ok: true, path: await stageImport(decoded.state) };
}
