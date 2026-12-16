import * as stylex from '@stylexjs/stylex';
import { $getRoot } from 'lexical';
import { type RefObject, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { navigate } from '../router';
import { currentTheme, setTheme, subscribeTheme } from '../theme';
import { colors, motion } from '../theme/tokens.stylex';
import { copyNoteLink, copyText, startNewNote } from './actions';
import { AskInline, AskLiveCard, useDockMorph } from './ai/AskAI';
import { dockButton, panelButton } from './dock.styles';
import { NOTE_FEATURES } from './features';
import { formatBytes } from './format';
import { FormatMenu } from './FormatMenu';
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
import { NoteInfo } from './NoteInfo';
import type { NoteSession } from './session';
import { SidePanelToggle, useDesktopPanel } from './SidePanel';
import { buildSnapshotUrl, downloadJotBytes, encodeJotFile, readJotFileInput } from './snapshot';
import { $acceptedTextOf } from './suggestions/readers';
import { useEditable, useSignal } from './useSignal';

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
export const COPY_LINK_HINT = isMac ? '⌘⇧C' : 'Ctrl+Shift+C';

const rise = stylex.keyframes({ from: { opacity: 0, transform: 'translateY(4px)' } });

const styles = stylex.create({
  /** One floating row at the bottom, centred; only the dock itself takes the pointer. */
  wrap: {
    position: 'fixed',
    right: 0,
    bottom: 'max(18px, env(safe-area-inset-bottom))',
    left: 0,
    zIndex: 25,
    display: 'flex',
    justifyContent: 'center',
    pointerEvents: 'none',
  },
  wrapPanel: {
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
  dockMorphed: {
    width: 'min(560px, calc(100% - 24px))',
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
  slot: {
    display: 'contents',
  },
  hiddenInput: {
    display: 'none',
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
  fallbackCard: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
    maxWidth: 'min(480px, calc(100vw - 24px))',
    paddingBlock: 8,
    paddingInline: 12,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: colors['--rule'],
    borderRadius: 12,
    backgroundColor: colors['--bg'],
    color: colors['--ink'],
    fontSize: '13px',
    lineHeight: 1.4,
    boxShadow: `0 10px 28px ${colors['--shadow-soft']}`,
    pointerEvents: 'auto',
    animationName: rise,
    animationDuration: motion['--enter'],
    animationTimingFunction: motion['--ease'],
  },
  fallbackActions: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    marginLeft: 'auto',
  },
});

interface DockNotice {
  seq: number;
  kind: 'info' | 'error' | 'fallback';
  text: string;
}

function readTitle(session: NoteSession): string {
  return session.editor
    .getEditorState()
    .read(() => $acceptedTextOf($getRoot().getFirstChild()).trim());
}

/** `panel:<feature id>`: a feature's ⋯ panel (NoteFeature.menuPanel). */
type Open = 'format' | 'more' | 'info' | `panel:${string}`;

/**
 * The calmer bottom dock (D44): Aa · pen · comment · ✦ · (Blame) · ⋯.
 * Clicking ✦ (or pressing ⌘J) morphs the row inline into Ask AI's single-line
 * prompt input.
 */
export function Dock({
  session,
  panelOpen,
  onTogglePanel,
  panelToggleRef,
  inert = false,
}: {
  session: NoteSession;
  panelOpen: boolean;
  onTogglePanel: (detail: number) => void;
  panelToggleRef: RefObject<HTMLButtonElement | null>;
  inert?: boolean;
}) {
  const dockRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const noticeSeqRef = useRef(0);
  const [notice, setNotice] = useState<DockNotice | null>(null);
  const desktopPanel = useDesktopPanel();
  // Formatting and block types can't be suggested yet (D39): Aa waits for Editing.
  const suggesting = useSignal(session.suggestions.suggesting);
  const editable = useEditable(session.editor) && !suggesting;
  const { open, setOpen, viaKeyboard, close, toggle } = usePopover<Open>(dockRef, () => {
    // Focus goes back to the page rather than to a control that closed.
    if (dockRef.current?.contains(document.activeElement)) {
      session.editor.focus();
    }
  });
  const morph = useDockMorph(session, dockRef, pillRef, () => {
    if (open !== null) {
      setOpen(null);
    }
  });
  // A note that turns read only (full, or a newer layout) closes Aa at once.
  useEffect(() => {
    if (!editable && open === 'format') {
      close();
    }
  }, [editable, open, close]);

  useEffect(() => {
    if (notice === null || notice.kind === 'fallback') {
      return;
    }
    const timer = setTimeout(() => {
      setNotice((current) => (current?.seq === notice.seq ? null : current));
    }, 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  const showNotice = (kind: DockNotice['kind'], text: string) => {
    setNotice({ seq: ++noticeSeqRef.current, kind, text });
  };

  const handleCopySnapshotLink = async () => {
    const result = await buildSnapshotUrl(session.doc, window.location.origin);
    if (result.ok) {
      const copied = await copyText(result.url);
      showNotice(
        copied ? 'info' : 'error',
        copied ? 'Snapshot link copied' : "Couldn't copy snapshot link.",
      );
      return;
    }
    if (result.reason === 'too-large') {
      showNotice('fallback', 'This note is too large for a snapshot link.');
    } else if (result.reason === 'unsupported') {
      showNotice('fallback', "This browser can't compress snapshot links.");
    } else {
      showNotice('fallback', "Couldn't build a snapshot link.");
    }
  };

  const handleExportJot = () => {
    const bytes = encodeJotFile(session.doc);
    downloadJotBytes(bytes, readTitle(session));
  };

  const handleImportFile = async (file: File) => {
    const decoded = await readJotFileInput(file);
    if (!decoded.ok) {
      showNotice('error', decoded.message);
      return;
    }
    navigate(await stageImport(decoded.state));
  };

  return (
    <>
      <div
        {...stylex.props(styles.noticeWrap, desktopPanel && styles.noticeWrapPanel)}
        role="status"
        data-testid="snapshot-status"
      >
        {notice !== null && notice.kind !== 'fallback' && (
          <p key={notice.seq} {...stylex.props(styles.noticePill)} data-testid="snapshot-notice">
            {notice.text}
          </p>
        )}
        {notice !== null && notice.kind === 'fallback' && (
          <div
            key={notice.seq}
            {...stylex.props(styles.fallbackCard)}
            data-own-press=""
            data-testid="snapshot-fallback"
          >
            <span>{notice.text}</span>
            <span {...stylex.props(styles.fallbackActions)}>
              <button
                type="button"
                {...stylex.props(panelButton.go)}
                data-testid="snapshot-fallback-download"
                onClick={() => {
                  handleExportJot();
                  setNotice(null);
                }}
              >
                Download .jot file instead
              </button>
              <button
                type="button"
                {...stylex.props(panelButton.quiet)}
                onClick={() => setNotice(null)}
              >
                Dismiss
              </button>
            </span>
          </div>
        )}
      </div>
      <div {...stylex.props(styles.wrap, desktopPanel && styles.wrapPanel)} inert={inert}>
        <input
          ref={fileInputRef}
          type="file"
          accept=".jot,application/octet-stream"
          {...stylex.props(styles.hiddenInput)}
          tabIndex={-1}
          aria-hidden="true"
          data-testid="import-jot-input"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file !== undefined) {
              void handleImportFile(file);
            }
          }}
        />
        <div
          ref={dockRef}
          {...stylex.props(styles.dock, morph && styles.dockMorphed)}
          data-dock=""
          data-morphed={morph ? 'true' : undefined}
          role="toolbar"
          aria-label="Note"
          data-testid="dock"
        >
          <div ref={pillRef} {...stylex.props(styles.pillBg)} aria-hidden="true" />
          <AskLiveCard session={session} />
          {morph ? (
            <AskInline session={session} />
          ) : (
            <>
              <button
                type="button"
                {...stylex.props(dockButton.base)}
                aria-label="Format"
                aria-haspopup="menu"
                aria-expanded={open === 'format'}
                title={
                  editable
                    ? 'Format'
                    : suggesting
                      ? "Format (formatting can't be suggested: switch to Editing)"
                      : 'Format (this note is read only)'
                }
                disabled={!editable}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => toggle('format', event.detail)}
              >
                Aa
              </button>
              {/* A press on a feature's control closes Aa or ⋯ (features run their own popovers). */}
              <span {...stylex.props(styles.slot)} onPointerDown={() => open !== null && close()}>
                {NOTE_FEATURES.map(
                  ({ id, dockStart: Item }) => Item && <Item key={id} session={session} />,
                )}
                <SidePanelToggle
                  session={session}
                  open={panelOpen}
                  onToggle={onTogglePanel}
                  buttonRef={panelToggleRef}
                />
                {NOTE_FEATURES.map(
                  ({ id, dockEnd: Item }) => Item && <Item key={id} session={session} />,
                )}
              </span>
              <button
                type="button"
                {...stylex.props(dockButton.base, dockButton.icon)}
                aria-label="More"
                aria-haspopup="menu"
                aria-expanded={open !== null && open !== 'format'}
                title="More"
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) =>
                  open !== null && open !== 'format' && open !== 'more'
                    ? close()
                    : toggle('more', event.detail)
                }
              >
                <Icon name="more" />
              </button>

              {open === 'format' && editable && (
                <FormatMenu session={session} viaKeyboard={viaKeyboard} close={close} />
              )}
              {open === 'more' && (
                <MoreMenu
                  session={session}
                  viaKeyboard={viaKeyboard}
                  close={close}
                  showInfo={() => setOpen('info')}
                  showPanel={(id) => setOpen(`panel:${id}`)}
                  onCopySnapshotLink={() => void handleCopySnapshotLink()}
                  onExportJot={handleExportJot}
                  onImportJot={() => fileInputRef.current?.click()}
                />
              )}
              {open === 'info' && <NoteInfo session={session} viaKeyboard={viaKeyboard} />}
              {NOTE_FEATURES.map(
                ({ id, menuPanel }) =>
                  menuPanel &&
                  open === `panel:${id}` && (
                    <menuPanel.Panel key={id} session={session} viaKeyboard={viaKeyboard} />
                  ),
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}

function useTheme() {
  return useSyncExternalStore(subscribeTheme, currentTheme);
}

function MoreMenu({
  session,
  viaKeyboard,
  close,
  showInfo,
  showPanel,
  onCopySnapshotLink,
  onExportJot,
  onImportJot,
}: {
  session: NoteSession;
  viaKeyboard: boolean;
  close: () => void;
  showInfo: () => void;
  showPanel: (featureId: string) => void;
  onCopySnapshotLink: () => void;
  onExportJot: () => void;
  onImportJot: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const bytes = useSignal(session.bytes);
  const status = useSignal(session.status);
  const workOffline = useSignal(session.workOffline);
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
      {NOTE_FEATURES.map(
        ({ id, menuTop: Top }) => Top && <Top key={id} session={session} close={close} />,
      )}
      <MenuItem icon="info" label="Note info" hint={formatBytes(bytes)} onSelect={showInfo} />
      {NOTE_FEATURES.map(
        ({ id, menuPanel }) =>
          menuPanel && <menuPanel.Item key={id} session={session} open={() => showPanel(id)} />,
      )}
      <MenuToggle
        icon="offline"
        label="Work offline"
        checked={workOffline}
        disabled={status === 'readonly'}
        onChange={(on) => session.setWorkOffline(on)}
      />
      <MenuSeparator />
      <MenuItem
        icon="copy"
        label="Copy link"
        hint={COPY_LINK_HINT}
        onSelect={() => {
          close();
          void copyNoteLink(session);
        }}
      />
      <MenuItem
        icon="link"
        label="Copy snapshot link"
        onSelect={() => {
          close();
          onCopySnapshotLink();
        }}
        testId="copy-snapshot-link"
      />
      <MenuItem
        icon="download"
        label="Export .jot"
        onSelect={() => {
          close();
          onExportJot();
        }}
        testId="export-jot"
      />
      <MenuItem
        icon="upload"
        label="Import .jot"
        onSelect={() => {
          close();
          onImportJot();
        }}
        testId="import-jot"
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
