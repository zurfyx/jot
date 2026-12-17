import * as stylex from '@stylexjs/stylex';
import { $getRoot, $isElementNode } from 'lexical';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { copyNoteLink, copyText, startNewNote } from './actions';
import { aiState } from './ai/controller';
import { isBusy } from './ai/AskAI';
import { registerClickToFocus } from './clickToFocus';
import { CommandMenu } from './CommandMenu';
import { Dock, isMac } from './Dock';
import { titleStyle } from './extensions';
import { NOTE_FEATURES } from './features';
import { clearPendingImport, loadPendingImport } from './importHandoff';
import { RemoteCarets } from './RemoteCarets';
import { pushLegacyCopies } from './legacy';
import { readOnlyMessage } from './readOnly';
import { localProblemText, prepareNote, setAsideLoaded } from './offline';
import { createNoteSession, type NoteSession } from './session';
import {
  DESKTOP_PANEL_QUERY,
  DesktopPanelContext,
  SidePanel,
  type SidePanelTab,
} from './SidePanel';
import { $acceptedTextOf, copyableText } from './suggestions/readers';
import { Facepile } from './Facepile';
import { StatusPill } from './StatusPill';
import { useMediaQuery } from './useMediaQuery';
import { useRecentVisit } from './useRecentVisit';
import { useEditable, useSignal } from './useSignal';
import { colors, motion } from '../theme/tokens.stylex';

const fadeIn = stylex.keyframes({ from: { opacity: 0 } });

const PHONE = '@media (max-width: 640px)';

/*
 * On <html> while a note shows the dock: typing at the bottom keeps the caret
 * line above the dock, because Lexical's scroll-into-view stops short of the
 * root's scroll-padding. The dock sits max(18px, safe area) from the bottom
 * and is 46px tall; 30px more clears it.
 */
const root = stylex.create({
  withDock: {
    scrollPaddingBottom: 'calc(max(18px, env(safe-area-inset-bottom)) + 76px)',
  },
});

/** Puts the note page's root style on <html>, beside its other classes, while `on`. */
function useRootStyle(on: boolean): void {
  useLayoutEffect(() => {
    if (!on) {
      return;
    }
    const classes = (stylex.props(root.withDock).className ?? '').split(' ').filter(Boolean);
    const html = document.documentElement;
    html.classList.add(...classes);
    return () => html.classList.remove(...classes);
  }, [on]);
}

const styles = stylex.create({
  /*
   * The page is exactly one window tall until the note outgrows it: the
   * column fills the page with its padding inside that height, and the editor
   * takes whatever the column leaves, so an empty note never scrolls. svh,
   * not dvh or vh: phones size the root's client height to the small
   * viewport, and a larger page would scroll by the toolbar's height.
   */
  page: {
    display: 'flex',
    flexDirection: 'column',
    minHeight: stylex.firstThatWorks('100svh', '100vh'),
  },
  pagePanel: {
    paddingRight: '360px',
  },
  chrome: {
    position: 'fixed',
    top: { default: '12px', [PHONE]: '10px' },
    right: { default: '14px', [PHONE]: '10px' },
    zIndex: 20,
    display: 'flex',
    alignItems: 'center',
    gap: '4px',
    maxWidth: { default: 'calc(100vw - 28px)', [PHONE]: 'calc(100vw - 20px)' },
    padding: '2px',
    borderRadius: '10px',
    backgroundColor: colors['--bg'],
  },
  chromePanel: {
    right: '374px',
  },
  // The bottom padding lets the last line scroll up clear of the dock.
  column: {
    display: 'flex',
    flexGrow: 1,
    flexShrink: 0,
    flexBasis: 'auto',
    flexDirection: 'column',
    width: '100%',
    maxWidth: '680px',
    marginBlock: 0,
    marginInline: 'auto',
    paddingTop: { default: '80px', [PHONE]: '68px' },
    paddingInline: { default: '32px', [PHONE]: '20px' },
    paddingBottom: stylex.firstThatWorks('45svh', '45vh'),
  },
  message: {
    marginTop: 0,
    marginInline: 0,
    marginBottom: '20px',
    fontSize: '13.5px',
    lineHeight: 1.5,
    animationName: fadeIn,
    animationDuration: motion['--enter'],
    animationTimingFunction: motion['--ease'],
  },
  // Read only and full stay in view while the page scrolls.
  banner: {
    position: 'sticky',
    top: '60px',
    zIndex: 10,
    paddingBlock: '8px',
    paddingInline: '12px',
    borderRadius: '8px',
    backgroundColor: `color-mix(in srgb, ${colors['--warn']} 12%, ${colors['--bg']})`,
    color: colors['--warn'],
  },
  bannerLink: {
    color: 'inherit',
    fontWeight: 600,
  },
  // A banner's action that is a button, set like its links.
  bannerButton: {
    padding: 0,
    fontSize: 'inherit',
    textDecorationLine: 'underline',
    cursor: 'pointer',
  },
  notice: {
    color: colors['--muted'],
  },
  surface: {
    position: 'relative',
    display: 'flex',
    flexGrow: 1,
    flexShrink: 0,
    flexBasis: 'auto',
    flexDirection: 'column',
  },
  placeholder: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 'auto',
    left: 0,
    color: colors['--muted'],
    fontSize: { default: '18px', [PHONE]: '16px' },
    lineHeight: 1.65,
    pointerEvents: 'none',
    userSelect: 'none',
  },
  placeholderLine: {
    marginTop: 0,
    marginInline: 0,
    marginBottom: '12px',
  },
});

export { default as SnapshotPage } from './SnapshotPage';

/** A note page: note `id`, shared through the relay (D23). */
export default function NotePage({ id }: { id: string }) {
  const [session, setSession] = useState<NoteSession | null>(null);
  // Bumped when a handoff is acknowledged (D34): the note opens afresh.
  const [generationKey, setGenerationKey] = useState(0);
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelTab, setPanelTab] = useState<SidePanelTab>('comments');
  const [panelViaKeyboard, setPanelViaKeyboard] = useState(false);
  const desktop = useMediaQuery(DESKTOP_PANEL_QUERY);
  const pageRef = useRef<HTMLDivElement>(null);
  const panelToggleRef = useRef<HTMLButtonElement>(null);
  const returnPanelFocusRef = useRef(false);
  const desktopPanel = session !== null && panelOpen && desktop;
  const modalSheet = session !== null && panelOpen && !desktop;

  useEffect(() => {
    // The session is an external system (socket, document, editor) whose
    // lifetime is this effect's; React state only hands it to the children.
    // It starts from what this device holds for the note (D38).
    let created: NoteSession | null = null;
    let stopReplace = () => {};
    let cancelled = false;
    const open = async () => {
      let prepared = await prepareNote(id);
      const staged = await loadPendingImport(id);
      if (cancelled) {
        // Unmounted first: let go of the slot it read; durable import stays for the next open.
        prepared.loaded?.slot?.close();
        return;
      }
      const imported =
        staged === null
          ? null
          : {
              state: staged.state,
              durable: staged.durable,
              onSettled: () => void clearPendingImport(id),
            };
      try {
        created = createNoteSession(id, prepared, imported);
      } catch (error) {
        if (prepared.loaded === null) {
          throw error;
        }
        // The note can't be opened from what this device kept: that becomes a
        // capture (leftovers once the note opens), and the note opens from
        // the server, saying why (D38).
        console.error('jot: the note did not open from this device’s copy', error);
        await setAsideLoaded(prepared, id);
        prepared = { store: prepared.store, problem: 'threw', loaded: null };
        if (cancelled) {
          return;
        }
        created = createNoteSession(id, prepared, imported);
      }
      stopReplace = created.onReplace(() => setGenerationKey((key) => key + 1));
      setSession(created);
      // Notes an earlier version of jot kept in this browser go to the note's offline edits.
      pushLegacyCopies();
    };
    void open();
    return () => {
      cancelled = true;
      stopReplace();
      created?.dispose();
      setSession(null);
    };
  }, [id, generationKey]);

  useEffect(() => {
    if (session === null) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector('[data-side-panel="sheet"]') !== null) {
        return;
      }
      if (
        (isMac ? event.metaKey : event.ctrlKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === 'c'
      ) {
        event.preventDefault();
        void copyNoteLink(session);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [session]);

  useRootStyle(session !== null);

  // A click on the blank page puts the caret in the note.
  useEffect(() => {
    const page = pageRef.current;
    if (session === null || page === null) {
      return;
    }
    return registerClickToFocus(page, session.editor);
  }, [session]);

  // Open the Comments tab when triggered from the selection chip, a mark click, ⌘⌥M, or ⌘K.
  useEffect(() => {
    if (session === null) {
      return;
    }
    return session.comments.onRequestOpen(() => {
      setPanelViaKeyboard(false);
      setPanelTab('comments');
      setPanelOpen(true);
    });
  }, [session]);

  const handleTogglePanel = useCallback(
    (detail: number) => {
      setPanelOpen((wasOpen) => {
        if (wasOpen) {
          session?.comments.cancelDraft();
          return false;
        }
        setPanelViaKeyboard(detail === 0);
        if (session !== null) {
          const openComments = session.comments.openCount.peek();
          const hasPending = session.suggestions.pending.peek().length > 0;
          const aiBusy = isBusy(aiState(session).phase.peek());
          if (openComments > 0) {
            setPanelTab('comments');
          } else if (hasPending) {
            setPanelTab('suggestions');
          } else if (aiBusy) {
            setPanelTab('ai');
          }
        }
        return true;
      });
    },
    [session],
  );

  const handleClosePanel = useCallback(
    (returnFocus = false) => {
      session?.comments.cancelDraft();
      returnPanelFocusRef.current = returnFocus;
      setPanelOpen(false);
    },
    [session],
  );

  // Restore focus to the panel toggle AFTER React commits panelOpen=false and
  // removes `inert` from the dock (calling .focus() on an inert button is a no-op).
  useEffect(() => {
    if (!panelOpen && returnPanelFocusRef.current) {
      returnPanelFocusRef.current = false;
      panelToggleRef.current?.focus();
    }
  }, [panelOpen]);

  return (
    // data-note-page-root: present from the first render, before a session
    // exists; opening a note from the landing page waits for it (landing/open.ts).
    <DesktopPanelContext.Provider value={desktopPanel}>
      <div
        {...stylex.props(styles.page, desktopPanel && styles.pagePanel)}
        ref={pageRef}
        data-note-page-root=""
      >
        <header
          {...stylex.props(styles.chrome, desktopPanel && styles.chromePanel)}
          data-own-press=""
          inert={modalSheet}
        >
          {session && (
            <>
              <StatusPill session={session} />
              <Facepile session={session} inert={modalSheet} />
            </>
          )}
        </header>
        <main {...stylex.props(styles.column)} inert={modalSheet}>
          {session && <NoteBody session={session} />}
        </main>
        {session && (
          <Dock
            session={session}
            panelOpen={panelOpen}
            onTogglePanel={handleTogglePanel}
            panelToggleRef={panelToggleRef}
            inert={modalSheet}
          />
        )}
        {session && (
          <SidePanel
            session={session}
            open={panelOpen}
            desktop={desktop}
            tab={panelTab}
            viaKeyboard={panelViaKeyboard}
            onSelectTab={setPanelTab}
            onClose={handleClosePanel}
          />
        )}
        {session && <CommandMenu session={session} />}
      </div>
    </DesktopPanelContext.Provider>
  );
}

function NoteBody({ session }: { session: NoteSession }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const status = useSignal(session.status);
  const cap = useSignal(session.cap);
  const fence = useSignal(session.fence);
  const readOnlyCause = useSignal(session.readOnlyCause);
  const offlineProblem = useSignal(session.offline.problem);
  const onDevice = useSignal(session.offline.onDevice);
  const pendingEdits = useSignal(session.pendingEdits);
  const unsaved = useSignal(session.unsaved);
  const loadProblem = useSignal(session.offline.loadProblem);
  const refused = useSignal(session.refused);
  const importPending = useSignal(session.importPending);
  const connection = useSignal(session.connection);
  const confirmed = useSignal(session.confirmed);
  const empty = useEmptyAndTitle(session);
  useRecentVisit(session);
  const editable = useEditable(session.editor);

  useEffect(() => {
    const { editor } = session;
    editor.setRootElement(rootRef.current);
    return () => editor.setRootElement(null);
  }, [session]);

  // Focus the page once the binding has read the note and it is writable.
  useEffect(() => {
    if (status === 'active' && cap !== 'full') {
      session.editor.focus();
    }
  }, [session, status, cap]);

  return (
    <>
      {fence === 'handing-off' && (
        <p {...stylex.props(styles.message, styles.notice)} role="status" data-own-press="">
          This note changed while you were offline. Saving your offline edits…
        </p>
      )}
      {fence === 'failed' && (
        <p {...stylex.props(styles.message, styles.banner)} role="status" data-own-press="">
          Your offline edits couldn&rsquo;t be saved, on this device or to this note. Copy them
          before you close this page. <CopyYourVersion session={session} />
        </p>
      )}
      {fence === 'reload' && (
        <p {...stylex.props(styles.message, styles.banner)} role="status" data-own-press="">
          This note was upgraded.{' '}
          <a
            {...stylex.props(styles.bannerLink)}
            href={window.location.href}
            onClick={(event) => {
              event.preventDefault();
              window.location.reload();
            }}
          >
            Reload
          </a>{' '}
          to keep editing.
        </p>
      )}
      {status === 'readonly' && fence === 'ok' && (
        <p {...stylex.props(styles.message, styles.banner)} role="status" data-own-press="">
          {readOnlyMessage(readOnlyCause)}
        </p>
      )}
      {cap === 'full' && (
        <p {...stylex.props(styles.message, styles.banner)} role="status" data-own-press="">
          This note is full.{' '}
          {refused && (
            <>
              Your last edits didn&rsquo;t fit, so they&rsquo;re{' '}
              {onDevice ? 'kept on this device' : 'only in this tab'}.{' '}
              <CopyYourVersion session={session} />{' '}
            </>
          )}
          <a
            {...stylex.props(styles.bannerLink)}
            href="/new"
            onClick={(event) => {
              event.preventDefault();
              startNewNote();
            }}
          >
            Start a new note
          </a>{' '}
          to keep writing.
        </p>
      )}
      {loadProblem !== null && fence === 'ok' && (
        <p
          {...stylex.props(styles.message, styles.notice)}
          role="status"
          data-own-press=""
          data-testid="load-problem"
        >
          {loadProblem === 'corrupt'
            ? 'Part of this device’s copy of the note couldn’t be read. What could be read is added to the note.'
            : 'This device’s copy of the note couldn’t be opened. It’s kept, and goes into the note when it can.'}
        </p>
      )}
      {offlineProblem !== null && (unsaved || pendingEdits > 0) && fence === 'ok' && (
        <p
          {...stylex.props(styles.message, styles.notice)}
          role="status"
          data-own-press=""
          data-testid="local-problem"
        >
          {localProblemText(offlineProblem)}, so edits waiting to sync are only in this tab. Keep it
          open until they sync.
        </p>
      )}
      {importPending !== 'none' && !confirmed && fence === 'ok' && (
        <p
          {...stylex.props(styles.message, styles.notice)}
          role="status"
          data-own-press=""
          data-testid="import-pending-notice"
        >
          {importPending === 'memory'
            ? connection === 'offline'
              ? 'Waiting to go online to finish importing this note. Kept in this tab only until connected; do not close or reload yet.'
              : 'Importing note… Kept in this tab only until connected; do not close or reload yet.'
            : connection === 'offline'
              ? 'Waiting to go online to finish importing this note…'
              : 'Importing note…'}
        </p>
      )}
      {cap === 'warn' && (
        <p {...stylex.props(styles.message, styles.notice)} role="status" data-own-press="">
          This note is almost full.
        </p>
      )}
      {NOTE_FEATURES.map(
        ({ id, banner: Banner }) => Banner && <Banner key={id} session={session} />,
      )}
      <div {...stylex.props(styles.surface)} ref={surfaceRef}>
        {empty && status === 'active' && (
          <div {...stylex.props(styles.placeholder)} aria-hidden="true" data-testid="placeholder">
            <p {...stylex.props(titleStyle)}>Untitled</p>
            <p {...stylex.props(styles.placeholderLine)}>
              Start writing. Anyone with this link can edit.
            </p>
          </div>
        )}
        {/* Its classes come from the editor's theme (extensions.ts), which the docs' inspector shares. */}
        <div
          ref={rootRef}
          contentEditable={editable}
          suppressContentEditableWarning
          aria-readonly={!editable}
          role="textbox"
          aria-multiline="true"
          aria-label="Note"
          spellCheck
          data-testid="editor"
        />
        <RemoteCarets session={session} surfaceRef={surfaceRef} />
        {NOTE_FEATURES.map(
          ({ id, surface: Surface }) =>
            Surface && <Surface key={id} session={session} surfaceRef={surfaceRef} />,
        )}
      </div>
    </>
  );
}

/** Whether the note is empty, and keeps document.title on its first line. */
function useEmptyAndTitle(session: NoteSession): boolean {
  const [empty, setEmpty] = useState(true);
  useEffect(() => {
    const { editor } = session;
    const read = () =>
      editor.getEditorState().read(() => {
        const root = $getRoot();
        const first = root.getFirstChild();
        // The accepted view: a pending suggestion is not the title yet (D39).
        const title = $acceptedTextOf(first).trim();
        document.title = `${title === '' ? 'Untitled' : title.slice(0, 80)} · jot`;
        const isEmpty =
          root.getChildrenSize() <= 1 &&
          (first === null || ($isElementNode(first) && first.getType() === 'paragraph')) &&
          root.getTextContent() === '';
        setEmpty(isEmpty);
      });
    read();
    return editor.registerUpdateListener(read);
  }, [session]);
  return empty;
}

/**
 * Copies the note as this page holds it, edits the server hasn't taken
 * included: the way to keep words a banner says are only here (D38).
 */
function CopyYourVersion({ session }: { session: NoteSession }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      {...stylex.props(styles.bannerLink, styles.bannerButton)}
      onClick={() => {
        const text = copyableText(session.editor);
        void copyText(text).then(setCopied);
      }}
    >
      {copied ? 'Copied' : 'Copy your version'}
    </button>
  );
}
