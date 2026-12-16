import type { Diagram } from './draw';
import { noteStorage } from './note-storage';
import { relay } from './relay';

/** Every docs diagram, for the tests (D47): a page imports the one it shows. */
export const DIAGRAMS: readonly Diagram[] = [relay, noteStorage];
