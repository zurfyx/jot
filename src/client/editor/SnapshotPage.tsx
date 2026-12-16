/**
 * Read-only client snapshot viewer at `/s#<base64url-deflated>` (D46).
 *
 * 100% client-side: zero WebSocket connection, zero Durable Object created,
 * zero IndexedDB writes, and zero recent-notes entries. Renders rich text,
 * Blame (toggleable in ⋯), Suggestions (readable in the side panel, decisions
 * disabled) and Comments (readable in the side panel, writes disabled), plus
 * a primary "Edit a copy" button that forks into a fresh live `/n/<id>` note
 * through the in-memory import handoff.
 */
import {
  buildEditorFromExtensions,
  getExtensionDependencyFromEditor,
  signal,
} from '@lexical/extension';
import {
  createYCollabConfig,
  createYDoc,
  createYServerLayoutUpgrade,
  YCollabExtension,
} from '@lexical/y';
import { Awareness } from '@y/protocols/awareness';
import * as Y from '@y/y';
import * as stylex from '@stylexjs/stylex';
import { $getRoot, defineExtension } from 'lexical';
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { NEW_NOTE_PATH, startNewNote } from '../notes';
import { navigate } from '../router';
import { currentTheme, setTheme, subscribeTheme } from '../theme';
import { colors, fonts, motion } from '../theme/tokens.stylex';
import { copyText } from './actions';
import { BlameChip, BlameMenuToggle, BlameSurface } from './blame/Blame';
import { buttonSmall } from './chrome.styles';
import { CommentsSurface } from './comments/Comments';
import { createComments } from './comments/controller';
import { dockButton } from './dock.styles';
import { jotEditorExtension } from './extensions';
import { formatBytes } from './format';
import { Icon } from './icons';
import { stageImport } from './importHandoff';
import {
  MenuItem,
  MenuSeparator,
  MenuToggle,
  moveMenuFocus,
  popoverProps,
  useFocusFirstItem,
  usePopover,
} from './menu';
import type { NoteSession } from './session';
import {
  DESKTOP_PANEL_QUERY,
  DesktopPanelContext,
  SidePanel,
  SidePanelToggle,
  type SidePanelTab,
} from './SidePanel';
import {
  decodeSnapshotFragment,
  downloadJotBytes,
  encodeJotState,
  type SnapshotErrorCode,
} from './snapshot';
import { createSuggestions } from './suggestions/controller';
import { $acceptedTextOf } from './suggestions/readers';
import { SuggestionSurface } from './suggestions/Suggestions';
import { useMediaQuery } from './useMediaQuery';
import { SCHEMA_VERSION } from '../../shared/schema';

const LAYOUT_HANDLE = createYServerLayoutUpgrade();
const PHONE = '@media (max-width: 640px)';

const rise = stylex.keyframes({ from: { opacity: 0, transform: 'translateY(4px)' } });

const root = stylex.create({
  withDock: {
    scrollPaddingBottom: 'calc(max(18px, env(safe-area-inset-bottom)) + 76px)',
  },
});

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
    gap: '6px',
    maxWidth: { default: 'calc(100vw - 28px)', [PHONE]: 'calc(100vw - 20px)' },
    padding: '2px',
    borderRadius: '10px',
    backgroundColor: colors['--bg'],
  },
  chromePanel: {
    right: '374px',
  },
  pill: {
    display: 'inline-flex',
    minWidth: 0,
    alignItems: 'center',
    gap: '7px',
    height: '30px',
    paddingBlock: 0,
    paddingInline: '10px',
    borderRadius: '999px',
    backgroundColor: colors['--hover'],
    color: colors['--muted'],
    fontSize: '13px',
    whiteSpace: 'nowrap',
  },
  dot: {
    flexShrink: 0,
    width: '7px',
    height: '7px',
    borderRadius: '50%',
    backgroundColor: colors['--muted'],
  },
  editCopy: {
    backgroundColor: { default: colors['--btn'], ':hover': colors['--accent'] },
    color: colors['--btn-ink'],
  },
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
  surface: {
    position: 'relative',
    display: 'flex',
    flexGrow: 1,
    flexShrink: 0,
    flexBasis: 'auto',
    flexDirection: 'column',
  },
  /* Bottom dock, matching Dock.tsx. */
  dockWrap: {
    position: 'fixed',
    right: 0,
    bottom: 'max(18px, env(safe-area-inset-bottom))',
    left: 0,
    zIndex: 25,
    display: 'flex',
    justifyContent: 'center',
    pointerEvents: 'none',
  },
  dockWrapPanel: {
    right: 360,
  },
  dock: {
    position: 'relative',
    isolation: 'isolate',
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    padding: 5,
    borderRadius: 14,
    pointerEvents: 'auto',
  },
  pillBg: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: '50%',
    zIndex: -1,
    width: '100%',
    transform: 'translateX(-50%)',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: colors['--rule'],
    borderRadius: 14,
    backgroundColor: colors['--bg'],
    boxShadow: `0 10px 30px ${colors['--shadow-soft']}`,
    pointerEvents: 'none',
  },
  noticeWrap: {
    position: 'fixed',
    right: 0,
    bottom: 'calc(max(18px, env(safe-area-inset-bottom)) + 58px)',
    left: 0,
    zIndex: 26,
    display: 'flex',
    justifyContent: 'center',
    paddingInline: 12,
    pointerEvents: 'none',
  },
  noticeWrapPanel: {
    right: 360,
  },
  noticePill: {
    maxWidth: 440,
    paddingBlock: 7,
    paddingInline: 12,
    borderRadius: 10,
    backgroundColor: colors['--btn'],
    color: colors['--btn-ink'],
    fontSize: '13px',
    lineHeight: 1.4,
    boxShadow: `0 8px 24px ${colors['--shadow-soft']}`,
    animationName: rise,
    animationDuration: motion['--enter'],
    animationTimingFunction: motion['--ease'],
  },
  /* Error state, matching NotFound.tsx. */
  errorPage: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    minHeight: '100vh',
    paddingBlock: 48,
    paddingInline: 24,
    backgroundColor: colors['--bg'],
    color: colors['--ink'],
    textAlign: 'center',
  },
  errorCode: {
    margin: 0,
    color: colors['--muted'],
    fontFamily: fonts['--mono'],
    fontSize: 14,
  },
  errorTitle: {
    fontSize: { default: 34, [PHONE]: 28 },
    lineHeight: 1.15,
    fontWeight: 680,
    letterSpacing: '-0.022em',
  },
  errorText: {
    maxWidth: '44ch',
    margin: 0,
    color: colors['--body'],
    fontSize: 16,
    lineHeight: 1.6,
  },
  errorActions: {
    display: 'flex',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 10,
    marginTop: 12,
  },
  errorPrimary: {
    display: 'inline-flex',
    alignItems: 'center',
    height: 40,
    paddingBlock: 0,
    paddingInline: 16,
    borderRadius: 12,
    backgroundColor: colors['--btn'],
    color: colors['--btn-ink'],
    fontSize: 15,
    fontWeight: 650,
    textDecorationLine: 'none',
  },
  errorQuiet: {
    display: 'inline-flex',
    alignItems: 'center',
    height: 40,
    paddingBlock: 0,
    paddingInline: 16,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: colors['--rule'],
    borderRadius: 12,
    backgroundColor: { default: 'transparent', ':hover': colors['--hover'] },
    color: colors['--ink'],
    fontSize: 15,
    fontWeight: 550,
    textDecorationLine: 'none',
  },
});

function errorHeading(code: SnapshotErrorCode): string {
  switch (code) {
    case 'empty':
      return 'This snapshot link is empty.';
    case 'too-large':
      return 'This snapshot is too large.';
    case 'unsupported-schema':
      return 'This snapshot needs a newer jot.';
    case 'unsupported-layout':
      return 'This snapshot uses an unsupported layout.';
    case 'unsupported-browser':
      return "This browser can't open snapshots.";
    default:
      return "This snapshot can't be opened.";
  }
}

/**
 * Builds a purely local, read-only NoteSession for `/s#...`: zero WebSocket,
 * zero Durable Object, zero IndexedDB. Original client IDs and clocks stay
 * untouched via `Y.applyUpdate(doc, state)` so attribution stays honest.
 */
function createSnapshotSession(state: Uint8Array, byteLength: number): NoteSession {
  const doc = createYDoc(null);
  Y.applyUpdate(doc, state);

  const editor = buildEditorFromExtensions(
    defineExtension({
      dependencies: [
        jotEditorExtension,
        createYCollabConfig({
          doc,
          schemaVersion: SCHEMA_VERSION,
          layoutUpgrade: LAYOUT_HANDLE,
          synced: true,
          onYStatus: () => {},
        }),
      ],
      name: 'jot/snapshot',
      onWarn: (warning) => {
        console.warn(warning);
      },
    }),
  );
  const collab = getExtensionDependencyFromEditor(editor, YCollabExtension).output;
  collab.binding.initialize();
  editor.setEditable(false);
  const stopEditable = editor.registerEditableListener(() => {
    if (editor.isEditable()) {
      editor.setEditable(false);
    }
  });

  const awareness = new Awareness(doc);
  const bytes = signal(byteLength);
  const cap = signal<'ok' | 'warn' | 'full'>('ok');
  const suggestions = createSuggestions({ noteId: '', editor, doc, provider: null });
  const comments = createComments({ editor, doc, bytes, cap, shortcuts: false });

  return {
    noteId: '',
    snapshot: true,
    doc,
    awareness,
    provider: null,
    editor,
    binding: collab.binding,
    status: signal('readonly'),
    readOnlyCause: signal(null),
    connection: signal('offline'),
    everSynced: signal(true),
    synced: signal(true),
    confirmed: signal(true),
    cap,
    refused: signal(false),
    bytes,
    workOffline: signal(false),
    setWorkOffline: () => {},
    pendingEdits: signal(0),
    unsaved: signal(false),
    saving: signal(false),
    edited: signal(false),
    merged: signal(false),
    onReconnect: () => () => {},
    fence: signal('ok'),
    generation: () => null,
    onBeforeHandoff: () => () => {},
    onReplace: () => () => {},
    offline: {
      stage: 'off',
      problem: signal(null),
      loadProblem: signal(null),
      onDevice: signal(false),
      atRisk: signal(false),
      captures: signal([]),
      refresh: () => Promise.resolve(),
      remove: () => Promise.resolve(),
      cleared: () => {},
    },
    suggestions,
    comments,
    importPending: signal<'none' | 'durable' | 'memory'>('none'),
    link: () => window.location.href,
    dispose() {
      stopEditable();
      suggestions.dispose();
      comments.dispose();
      awareness.destroy();
      editor.dispose();
      doc.destroy();
    },
  };
}

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready'; session: NoteSession; state: Uint8Array; bytes: number }
  | { kind: 'error'; code: SnapshotErrorCode; message: string };

function readHash(): string {
  return typeof window === 'undefined' ? '' : window.location.hash;
}

export default function SnapshotPage() {
  const [hash, setHash] = useState(readHash);
  const [loaded, setLoaded] = useState<LoadState>({ kind: 'loading' });
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelTab, setPanelTab] = useState<SidePanelTab>('comments');
  const [panelViaKeyboard, setPanelViaKeyboard] = useState(false);
  const desktop = useMediaQuery(DESKTOP_PANEL_QUERY);
  const panelToggleRef = useRef<HTMLButtonElement>(null);
  const returnPanelFocusRef = useRef(false);

  useEffect(() => {
    const onHashChange = () => setHash(window.location.hash);
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let created: NoteSession | null = null;
    void decodeSnapshotFragment(hash).then((decoded) => {
      if (cancelled) {
        return;
      }
      if (!decoded.ok) {
        document.title = 'Snapshot unavailable · jot';
        setLoaded({ kind: 'error', code: decoded.code, message: decoded.message });
        return;
      }
      try {
        created = createSnapshotSession(decoded.state, decoded.bytes);
      } catch {
        document.title = 'Snapshot unavailable · jot';
        setLoaded({
          kind: 'error',
          code: 'corrupt',
          message: "This snapshot couldn't be rendered.",
        });
        return;
      }
      setLoaded({ kind: 'ready', session: created, state: decoded.state, bytes: decoded.bytes });
    });
    return () => {
      cancelled = true;
      created?.dispose();
    };
  }, [hash]);

  const session = loaded.kind === 'ready' ? loaded.session : null;
  const desktopPanel = session !== null && panelOpen && desktop;
  const modalSheet = session !== null && panelOpen && !desktop;

  useRootStyle(session !== null);

  // Clicking a comment highlight in the read-only note opens the Comments tab at that thread.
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
          return false;
        }
        setPanelViaKeyboard(detail === 0);
        if (session !== null) {
          const openComments = session.comments.openCount.peek();
          const hasPending = session.suggestions.pending.peek().length > 0;
          if (openComments > 0) {
            setPanelTab('comments');
          } else if (hasPending) {
            setPanelTab('suggestions');
          }
        }
        return true;
      });
    },
    [session],
  );

  const handleClosePanel = useCallback((returnFocus = false) => {
    returnPanelFocusRef.current = returnFocus;
    setPanelOpen(false);
  }, []);

  useEffect(() => {
    if (!panelOpen && returnPanelFocusRef.current) {
      returnPanelFocusRef.current = false;
      panelToggleRef.current?.focus();
    }
  }, [panelOpen]);

  if (loaded.kind === 'error') {
    return (
      <main {...stylex.props(styles.errorPage)} data-testid="snapshot-error">
        <p {...stylex.props(styles.errorCode)}>Snapshot</p>
        <h1 {...stylex.props(styles.errorTitle)}>{errorHeading(loaded.code)}</h1>
        <p {...stylex.props(styles.errorText)}>{loaded.message}</p>
        <div {...stylex.props(styles.errorActions)}>
          <a
            href={NEW_NOTE_PATH}
            {...stylex.props(styles.errorPrimary)}
            onClick={(event) => {
              event.preventDefault();
              startNewNote();
            }}
          >
            Start a new note
          </a>
          <a
            href="/"
            {...stylex.props(styles.errorQuiet)}
            onClick={(event) => {
              event.preventDefault();
              navigate('/');
            }}
          >
            Go to jot
          </a>
        </div>
      </main>
    );
  }

  if (loaded.kind !== 'ready') {
    return null;
  }

  const handleEditCopy = () => {
    void stageImport(loaded.state).then(navigate);
  };

  return (
    <DesktopPanelContext.Provider value={desktopPanel}>
      <div
        {...stylex.props(styles.page, desktopPanel && styles.pagePanel)}
        data-snapshot-page-root=""
      >
        <header
          {...stylex.props(styles.chrome, desktopPanel && styles.chromePanel)}
          data-own-press=""
          inert={modalSheet}
        >
          <span
            {...stylex.props(styles.pill)}
            title={`Read-only snapshot · ${formatBytes(loaded.bytes)}`}
            data-testid="snapshot-pill"
          >
            <span {...stylex.props(styles.dot)} aria-hidden="true" />
            <span>Snapshot · read-only</span>
          </span>
          <button
            type="button"
            {...stylex.props(buttonSmall.base, styles.editCopy)}
            data-testid="edit-copy-button"
            onClick={handleEditCopy}
          >
            Edit a copy
          </button>
        </header>

        <main {...stylex.props(styles.column)} inert={modalSheet}>
          <SnapshotBody session={loaded.session} />
        </main>

        <SnapshotDock
          session={loaded.session}
          state={loaded.state}
          panelOpen={panelOpen}
          onTogglePanel={handleTogglePanel}
          panelToggleRef={panelToggleRef}
          desktopPanel={desktopPanel}
          inert={modalSheet}
        />

        <SidePanel
          session={loaded.session}
          open={panelOpen}
          desktop={desktop}
          tab={panelTab}
          viaKeyboard={panelViaKeyboard}
          onSelectTab={setPanelTab}
          onClose={handleClosePanel}
        />
      </div>
    </DesktopPanelContext.Provider>
  );
}

function SnapshotBody({ session }: { session: NoteSession }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const { editor } = session;
    editor.setRootElement(rootRef.current);
    const readTitle = () =>
      editor.getEditorState().read(() => {
        const title = $acceptedTextOf($getRoot().getFirstChild()).trim();
        document.title = `${title === '' ? 'Untitled' : title.slice(0, 80)} · Snapshot · jot`;
      });
    readTitle();
    const stop = editor.registerUpdateListener(readTitle);
    return () => {
      stop();
      editor.setRootElement(null);
    };
  }, [session]);

  return (
    <div {...stylex.props(styles.surface)} ref={surfaceRef}>
      <div
        ref={rootRef}
        contentEditable={false}
        suppressContentEditableWarning
        aria-readonly="true"
        role="textbox"
        aria-multiline="true"
        aria-label="Note snapshot"
        data-testid="editor"
      />
      <CommentsSurface session={session} />
      <SuggestionSurface session={session} surfaceRef={surfaceRef} />
      <BlameSurface session={session} surfaceRef={surfaceRef} />
    </div>
  );
}

function useTheme() {
  return useSyncExternalStore(subscribeTheme, currentTheme);
}

function SnapshotDock({
  session,
  state,
  panelOpen,
  onTogglePanel,
  panelToggleRef,
  desktopPanel,
  inert,
}: {
  session: NoteSession;
  state: Uint8Array;
  panelOpen: boolean;
  onTogglePanel: (detail: number) => void;
  panelToggleRef: RefObject<HTMLButtonElement | null>;
  desktopPanel: boolean;
  inert: boolean;
}) {
  const dockRef = useRef<HTMLDivElement>(null);
  const noticeSeqRef = useRef(0);
  const [notice, setNotice] = useState<{ seq: number; text: string } | null>(null);
  const { open, viaKeyboard, close, toggle } = usePopover<'more'>(dockRef);

  useEffect(() => {
    if (notice === null) {
      return;
    }
    const timer = setTimeout(() => {
      setNotice((current) => (current?.seq === notice.seq ? null : current));
    }, 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  const showNotice = (text: string) => {
    setNotice({ seq: ++noticeSeqRef.current, text });
  };

  const handleExport = () => {
    const title = session.editor
      .getEditorState()
      .read(() => $acceptedTextOf($getRoot().getFirstChild()).trim());
    downloadJotBytes(encodeJotState(state), title);
  };

  const handleCopyLink = async () => {
    const copied = await copyText(window.location.href);
    showNotice(copied ? 'Snapshot link copied' : "Couldn't copy snapshot link.");
  };

  return (
    <>
      <div
        {...stylex.props(styles.noticeWrap, desktopPanel && styles.noticeWrapPanel)}
        role="status"
        data-testid="snapshot-status"
      >
        {notice !== null && (
          <p key={notice.seq} {...stylex.props(styles.noticePill)} data-testid="snapshot-notice">
            {notice.text}
          </p>
        )}
      </div>
      <div {...stylex.props(styles.dockWrap, desktopPanel && styles.dockWrapPanel)} inert={inert}>
        <div
          ref={dockRef}
          {...stylex.props(styles.dock)}
          data-dock=""
          role="toolbar"
          aria-label="Snapshot"
          data-testid="dock"
        >
          <div {...stylex.props(styles.pillBg)} aria-hidden="true" />
          <SidePanelToggle
            session={session}
            open={panelOpen}
            onToggle={onTogglePanel}
            buttonRef={panelToggleRef}
          />
          <BlameChip session={session} />
          <button
            type="button"
            {...stylex.props(dockButton.base, dockButton.icon)}
            aria-label="More"
            aria-haspopup="menu"
            aria-expanded={open === 'more'}
            title="More"
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => toggle('more', event.detail)}
          >
            <Icon name="more" />
          </button>
          {open === 'more' && (
            <SnapshotMoreMenu
              session={session}
              viaKeyboard={viaKeyboard}
              close={close}
              onCopyLink={() => void handleCopyLink()}
              onExport={handleExport}
            />
          )}
        </div>
      </div>
    </>
  );
}

function SnapshotMoreMenu({
  session,
  viaKeyboard,
  close,
  onCopyLink,
  onExport,
}: {
  session: NoteSession;
  viaKeyboard: boolean;
  close: () => void;
  onCopyLink: () => void;
  onExport: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const theme = useTheme();
  useFocusFirstItem(ref, viaKeyboard);

  return (
    <div
      ref={ref}
      {...popoverProps()}
      role="menu"
      aria-label="More"
      onKeyDown={moveMenuFocus}
      onMouseDown={(event) => event.preventDefault()}
    >
      <BlameMenuToggle session={session} />
      <MenuSeparator />
      <MenuItem
        icon="link"
        label="Copy snapshot link"
        onSelect={() => {
          close();
          onCopyLink();
        }}
        testId="copy-snapshot-link"
      />
      <MenuItem
        icon="download"
        label="Export .jot"
        onSelect={() => {
          close();
          onExport();
        }}
        testId="export-jot"
      />
      <MenuSeparator />
      <MenuItem
        icon="plus"
        label="New note"
        onSelect={() => {
          close();
          startNewNote();
        }}
      />
      <MenuToggle
        icon="moon"
        label="Dark theme"
        checked={theme === 'dark'}
        onChange={(dark) => setTheme(dark ? 'dark' : 'light')}
      />
    </div>
  );
}
