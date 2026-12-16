import type { ComponentType, RefObject } from 'react';

import { AskAIDockItem, AskAISurface } from './ai/AskAI';
import { ModelMenuItem, ModelPanel } from './ai/ModelPanel';
import { BlameChip, BlameMenuToggle, BlameSurface } from './blame/Blame';
import { CodeLanguagePicker } from './code/CodeLanguage';
import { CommentsSurface } from './comments/Comments';
import { ExampleBanner, ExampleSurface, ReplayDemoItem } from './example/Example';
import { LocalCopiesMenuItem, LocalCopiesPanel } from './localCopies';
import { RecoveryBanner, RecoveryMenuItem, RecoveryPanel } from './recovery/Recovery';
import type { NoteSession } from './session';
import { SuggestionSurface, SuggestModeToggle } from './suggestions/Suggestions';

/**
 * Extension points for features that add to the editor's chrome without
 * editing it: suggestions put the icon-only pen switch in `dockStart` and the
 * inline review card in `surface`; Ask AI puts the icon-only sparkle trigger in
 * `dockStart`, tints its target from `surface` and puts its AI model setting in
 * `menuPanel`; blame puts its chip in `dockEnd`, Show blame in `menuTop`, its
 * margin in `surface`, and flashes blame from `session.onReconnect`; the
 * example note puts its banner in `banner`, Replay demo in `menuTop` and runs
 * its demo from `surface`; code blocks put their language picker in `surface`.
 */
export interface NoteFeature {
  id: string;
  /** In the dock, between Aa and the side panel toggle. */
  dockStart?: ComponentType<{ session: NoteSession }>;
  /** In the dock, between the side panel toggle and ⋯. */
  dockEnd?: ComponentType<{ session: NoteSession }>;
  /** At the top of the ⋯ menu; build it from MenuItem and MenuToggle. */
  menuTop?: ComponentType<{ session: NoteSession; close: () => void }>;
  /**
   * A ⋯ menu item, after Note info, that opens a panel of the feature's own
   * in the menu's place, as Note info does.
   */
  menuPanel?: {
    Item: ComponentType<{ session: NoteSession; open: () => void }>;
    Panel: ComponentType<{ session: NoteSession; viaKeyboard: boolean }>;
  };
  /** Above the note's text, below the read-only and full notices. */
  banner?: ComponentType<{ session: NoteSession }>;
  /** Over the note's surface (positioned relative to it), like remote carets. */
  surface?: ComponentType<{
    session: NoteSession;
    surfaceRef: RefObject<HTMLDivElement | null>;
  }>;
}

/** The features mounted on every note page, in order. */
export const NOTE_FEATURES: readonly NoteFeature[] = [
  // Comments (D45): selection Comment chip, mark click navigation, active highlight.
  { id: 'comments', surface: CommentsSurface },
  // Suggesting mode (D39, D44): icon-only pen toggle + badge in dockStart, inline card in surface.
  {
    id: 'suggestions',
    dockStart: SuggestModeToggle,
    surface: SuggestionSurface,
  },
  {
    id: 'ai',
    dockStart: AskAIDockItem,
    surface: AskAISurface,
    menuPanel: { Item: ModelMenuItem, Panel: ModelPanel },
  },
  { id: 'blame', dockEnd: BlameChip, menuTop: BlameMenuToggle, surface: BlameSurface },
  { id: 'example', banner: ExampleBanner, menuTop: ReplayDemoItem, surface: ExampleSurface },
  // The language picker on the code block the caret is in (D35).
  { id: 'code', surface: CodeLanguagePicker },
  // Offline edits the note could not take (D34).
  {
    id: 'recovery',
    banner: RecoveryBanner,
    menuPanel: { Item: RecoveryMenuItem, Panel: RecoveryPanel },
  },
  // What this browser keeps of unsynced edits, and Clear local copies (D38).
  { id: 'local-copies', menuPanel: { Item: LocalCopiesMenuItem, Panel: LocalCopiesPanel } },
];
