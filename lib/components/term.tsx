/**
 * @file Render one xterm terminal and route its native link gestures.
 * Link activation and URL hit resolution use `web-link.ts`,
 * `terminal-web-links.ts` and `xterm-link-hit.ts`; the caller supplies
 * `isMac` so this component does not read process state.
 */
import React from 'react';

import Color from 'color';
import isEqual from 'lodash/isEqual';
import {Terminal} from 'xterm';
import type {ITerminalOptions, IDisposable} from 'xterm';
import {CanvasAddon} from 'xterm-addon-canvas';
import {FitAddon} from 'xterm-addon-fit';
import {ImageAddon} from 'xterm-addon-image';
import {LigaturesAddon} from 'xterm-addon-ligatures';
import {SearchAddon} from 'xterm-addon-search';
import type {ISearchDecorationOptions} from 'xterm-addon-search';
import {Unicode11Addon} from 'xterm-addon-unicode11';
import {
  createLinkGestureState,
  createWebLinkHandler,
  isMacControlClick,
  isPrimaryLinkActivation
} from '../utils/web-link';
import {TerminalWebLinks} from '../utils/terminal-web-links';
import {WebglAddon} from 'xterm-addon-webgl';

import {createRuntimeLatencyMetrics} from '../../app/utils/renderer-utils';
import type {TermProps} from '../../typings/hyper';
import {
  LONG_FRAME_THRESHOLD_MS,
  RUNTIME_METRICS_REPORT_INTERVAL_MS,
  clearInputSendTimestamps,
  enqueueInputSendTimestamp
} from '@shared/constants/runtime-telemetry';
import {asRendererUid, asSessionId} from '@shared/types/common';
import {asCommandId} from '@shared/types/commands';
import type {RendererFallbackReason, RendererRuntimeMetrics, RendererType, RendererUid} from '@shared/types/common';
import {isNumber} from '@shared/types/guards';
import {CommandDispatcherContext} from '../command-dispatch/inbound/command-dispatcher-provider';
import {requestSearchClose} from '../command-dispatch/inbound/search-close';
import terms from '../terms';
import {transport} from '../transport';
import {useTranslation} from '../hooks/use-translation';
import {copyText, readPastePayload} from '../utils/clipboard-routing';
import {clock} from '../utils/clock';
import {ObjectTypedKeys} from '../utils/object';
import {isPaneVisible} from '../utils/pane-visibility';
import {shouldInterceptFilePaste as platformNeedsFileListPaste} from '../utils/paste';
import {decorate} from '../utils/plugins';
import {WebGLContextPool} from '../utils/webgl-context-pool';
import {terminalLinkMenuAction} from '../utils/terminal-link-context-menu';

import _SearchBox from './search-box';
import * as styles from './term.module.css';

import 'xterm/css/xterm.css';

type ViewportDimensions = Readonly<{width: number; height: number}>;
type TerminalSize = Readonly<{cols: number; rows: number}>;
type TimeMs = number & {readonly brand: 'TimeMs'};
type RendererReportPayload = Readonly<{
  uid: RendererUid;
  type: RendererType;
  reason?: RendererFallbackReason;
  runtimeMetrics?: RendererRuntimeMetrics;
}>;

// SAFETY: This constructor is used only for durations already measured in milliseconds.
const asTimeMs = (value: number): TimeMs => value as TimeMs;
type TerminalRenderDimensions = {
  _core: {_renderService: {dimensions: {actualCellWidth: number; actualCellHeight: number}}};
};

const SearchBox = decorate(_SearchBox, 'SearchBox');

type TranslatedSearchBoxProps = Omit<
  import('../../typings/hyper').SearchBoxProps,
  | 'searchLabel'
  | 'noResultsLabel'
  | 'previousMatchLabel'
  | 'nextMatchLabel'
  | 'closeLabel'
  | 'matchCaseLabel'
  | 'matchWholeWordLabel'
  | 'useRegexLabel'
>;

const TranslatedSearchBox = (props: TranslatedSearchBoxProps) => {
  const t = useTranslation();

  return (
    <SearchBox
      {...props}
      searchLabel={t('search')}
      noResultsLabel={t('noResults')}
      previousMatchLabel={t('previousMatch')}
      nextMatchLabel={t('nextMatch')}
      closeLabel={t('close')}
      matchCaseLabel={t('matchCase')}
      matchWholeWordLabel={t('matchWholeWord')}
      useRegexLabel={t('useRegex')}
    />
  );
};

const isWindows = ['Windows', 'Win16', 'Win32', 'WinCE'].includes(navigator.platform) || process.platform === 'win32';

// map old hterm constants to xterm.js
const CURSOR_STYLES = {
  BEAM: 'bar',
  UNDERLINE: 'underline',
  BLOCK: 'block'
} as const;

const isWebgl2Supported = (() => {
  let isSupported: boolean | undefined;
  return () => {
    if (isSupported === undefined) {
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl2', {depth: false, antialias: false});
      isSupported = gl !== null;
    }
    return isSupported;
  };
})();

const DEFAULT_WEBGL_MAX_CONTEXTS = 16;
const KEYDOWN_TIMESTAMP_QUEUE_LIMIT = 64;
const KEYDOWN_TIMESTAMP_MAX_AGE_MS = 5000;
const NON_WRITING_KEYS = new Set([
  'Alt',
  'CapsLock',
  'Control',
  'Fn',
  'FnLock',
  'Meta',
  'NumLock',
  'ScrollLock',
  'Shift'
]);

// Pool entries are logical slot tokens, not reusable WebGL context objects.
type WebGLPoolSlot = Readonly<{paneId: string}>;

// These module-level singletons coordinate WebGL ownership across all Term instances.
// The pool is created on first access and intentionally lives for the renderer lifetime.
let sharedWebGLContextPool: WebGLContextPool<WebGLPoolSlot> | null = null;
let sharedWebGLContextPoolMax: number | null = null;
const webGLPoolReleaseHandlers = new Map<string, () => void>();

const resolveWebGLMaxContexts = (value: number) => {
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_WEBGL_MAX_CONTEXTS;
};

const getWebGLContextPool = (maxContexts: number) => {
  const resolvedMaxContexts = resolveWebGLMaxContexts(maxContexts);

  if (!sharedWebGLContextPool) {
    sharedWebGLContextPool = new WebGLContextPool<WebGLPoolSlot>({maxContexts: resolvedMaxContexts});
    sharedWebGLContextPoolMax = resolvedMaxContexts;
    return sharedWebGLContextPool;
  }

  if (sharedWebGLContextPoolMax !== resolvedMaxContexts) {
    console.warn(
      'Changing `webGLRendererMaxContexts` at runtime recreates the shared pool and re-syncs active terminals. ' +
        `Applying ${resolvedMaxContexts}.`
    );

    sharedWebGLContextPool = new WebGLContextPool<WebGLPoolSlot>({maxContexts: resolvedMaxContexts});
    sharedWebGLContextPoolMax = resolvedMaxContexts;

    for (const releaseHandler of webGLPoolReleaseHandlers.values()) {
      releaseHandler();
    }
  }

  return sharedWebGLContextPool;
};

const getTermOptions = (props: TermProps): ITerminalOptions => {
  // Set a background colour only if it is opaque
  const needTransparency = Color(props.backgroundColor).alpha() < 1;
  const backgroundColor = needTransparency ? 'rgba(0,0,0,0)' : props.backgroundColor;

  return {
    macOptionIsMeta: props.modifierKeys.altIsMeta,
    scrollback: props.scrollback,
    cursorStyle: CURSOR_STYLES[props.cursorShape],
    cursorBlink: props.cursorBlink,
    fontFamily: props.fontFamily,
    fontSize: props.fontSize,
    fontWeight: props.fontWeight,
    fontWeightBold: props.fontWeightBold,
    lineHeight: props.lineHeight,
    letterSpacing: props.letterSpacing,
    allowTransparency: needTransparency,
    macOptionClickForcesSelection: props.macOptionSelectionMode === 'force',
    ...(isWindows && props.windowsPty && {windowsPty: props.windowsPty}),
    theme: {
      foreground: props.foregroundColor,
      background: backgroundColor,
      cursor: props.cursorColor,
      cursorAccent: props.cursorAccentColor,
      selectionBackground: props.selectionColor,
      black: props.colors.black,
      red: props.colors.red,
      green: props.colors.green,
      yellow: props.colors.yellow,
      blue: props.colors.blue,
      magenta: props.colors.magenta,
      cyan: props.colors.cyan,
      white: props.colors.white,
      brightBlack: props.colors.lightBlack,
      brightRed: props.colors.lightRed,
      brightGreen: props.colors.lightGreen,
      brightYellow: props.colors.lightYellow,
      brightBlue: props.colors.lightBlue,
      brightMagenta: props.colors.lightMagenta,
      brightCyan: props.colors.lightCyan,
      brightWhite: props.colors.lightWhite
    },
    screenReaderMode: props.screenReaderMode,
    overviewRulerWidth: 20,
    allowProposedApi: true
  };
};

const createRuntimeFrameTimingMetrics = () => ({
  sampleCount: 0,
  totalMs: 0,
  maxMs: 0,
  lastMs: 0,
  longFrameCount: 0,
  longFrameThresholdMs: LONG_FRAME_THRESHOLD_MS
});

/** Terminal view component that wraps xterm and renderer-specific behaviour. */
export default class Term extends React.PureComponent<
  TermProps,
  {
    searchOptions: {
      caseSensitive: boolean;
      wholeWord: boolean;
      regex: boolean;
    };
    searchResults:
      | {
          resultIndex: number;
          resultCount: number;
        }
      | undefined;
  }
> {
  termRef: HTMLElement | null;
  termWrapperRef: HTMLElement | null;
  termOptions: ITerminalOptions;
  disposableListeners: IDisposable[];
  defaultBellSound: HTMLAudioElement | null;
  bellSound: HTMLAudioElement | null;
  fitAddon: FitAddon;
  searchAddon: SearchAddon;
  canvasAddon: CanvasAddon | null;
  webglAddon: WebglAddon | null;
  ligaturesAddon: LigaturesAddon | null;
  static rendererTypes: Partial<Record<RendererUid, RendererType>> = {};
  static contextType = CommandDispatcherContext;
  declare context: React.ContextType<typeof CommandDispatcherContext>;
  private readonly linkGesture = createLinkGestureState();
  term!: Terminal;
  resizeObserver?: ResizeObserver;
  resizeTimeout?: NodeJS.Timeout;
  visibilityFrame: number | null;
  hasWarnedAboutTransparentWebGL: boolean;
  hasWarnedAboutUnsupportedWebGL: boolean;
  webglFailureCount: number;
  webglLastFailureAt: number;
  webglCooldownMs: number;
  webglFailureThreshold: number;
  webglFailureDecayMs: number;
  webglRetryTimer: number | NodeJS.Timeout | null;
  frameTimingRaf: TimeMs | null;
  lastFrameTimestamp: TimeMs | null;
  keydownTimestamps: TimeMs[];
  hasUnreportedRuntimeMetrics: boolean;
  lastRuntimeMetricsReportAt: TimeMs;
  runtimeInputLatencyMetrics: ReturnType<typeof createRuntimeLatencyMetrics>;
  runtimeFrameTimingMetrics: ReturnType<typeof createRuntimeFrameTimingMetrics>;
  searchDecorations: ISearchDecorationOptions;
  state = {
    searchOptions: {
      caseSensitive: false,
      wholeWord: false,
      regex: false
    },
    searchResults: undefined
  };

  constructor(props: TermProps) {
    super(props);
    props.ref_(props.uid, this);
    this.termRef = null;
    this.termWrapperRef = null;
    this.termOptions = {};
    this.disposableListeners = [];
    this.defaultBellSound = null;
    this.bellSound = null;
    this.fitAddon = new FitAddon();
    this.searchAddon = new SearchAddon();
    this.canvasAddon = null;
    this.webglAddon = null;
    this.ligaturesAddon = null;
    this.visibilityFrame = null;
    this.hasWarnedAboutTransparentWebGL = false;
    this.hasWarnedAboutUnsupportedWebGL = false;
    this.webglFailureCount = 0;
    this.webglLastFailureAt = 0;
    this.webglCooldownMs = 500;
    this.webglFailureThreshold = 3;
    this.webglFailureDecayMs = 15_000;
    this.webglRetryTimer = null;
    this.frameTimingRaf = null;
    this.lastFrameTimestamp = null;
    this.keydownTimestamps = [];
    this.hasUnreportedRuntimeMetrics = false;
    this.lastRuntimeMetricsReportAt = asTimeMs(0);
    this.runtimeInputLatencyMetrics = createRuntimeLatencyMetrics();
    this.runtimeFrameTimingMetrics = createRuntimeFrameTimingMetrics();
    this.searchDecorations = {
      activeMatchColorOverviewRuler: Color(this.props.cursorColor).hex(),
      matchOverviewRuler: Color(this.props.borderColor).hex(),
      activeMatchBackground: Color(this.props.cursorColor).hex(),
      activeMatchBorder: Color(this.props.cursorColor).hex(),
      matchBorder: Color(this.props.cursorColor).hex()
    };
  }

  // The main process shows this in the About dialog
  static reportRenderer(payload: RendererReportPayload) {
    const {uid, type, reason, runtimeMetrics} = payload;
    const hasTypeChanged = Term.rendererTypes[uid] !== type;
    Term.rendererTypes[uid] = type;
    const hasNoUpdateToReport = !hasTypeChanged && !reason && !runtimeMetrics;

    if (hasNoUpdateToReport) {
      return;
    }

    transport.emit('info renderer', {uid: asSessionId(uid), type, reason, runtimeMetrics});
  }

  private attachWebLinks() {
    // A cached xterm can outlive the pane that owns its current settings.
    const activate = createWebLinkHandler(
      () => this.props.webLinksActivationKey,
      this.openExternalLink,
      this.props.isMac,
      {terminal: this.term, gesture: this.linkGesture}
    );
    const links = new TerminalWebLinks(activate);
    this.term.options.linkHandler = {activate};
    this.term.loadAddon(links);
    this.disposableListeners.push(links);
  }

  private readonly openExternalLink = async (url: string): Promise<void> => {
    const result = await this.context?.dispatcher.invoke(
      {id: asCommandId('link.open'), args: {url}, source: 'ui'},
      undefined,
      {triggerEvent: undefined}
    );
    if (result?.status !== 'ok') throw new Error('Unable to open external link');
  };

  private initializeTerminal() {
    const {props} = this;

    // The parent element for the terminal is attached and removed manually so
    // that we can preserve it across mounts and unmounts of the component
    this.termRef = props.term?.element?.parentElement ?? document.createElement('div');
    this.termRef.className = `${styles.termFit} term_fit term_term`;

    this.termWrapperRef?.append(this.termRef);
    this.attachWebLinks();

    if (props.term) {
      // get the cached plugins
      this.fitAddon = props.fitAddon!;
      this.searchAddon = props.searchAddon!;
    } else {
      this.term.attachCustomKeyEventHandler(this.keyboardHandler);
      this.term.loadAddon(this.fitAddon);
      this.term.loadAddon(this.searchAddon);
      this.term.open(this.termRef);

      this.term.loadAddon(new Unicode11Addon());
      this.term.unicode.activeVersion = '11';

      if (props.imageSupport) {
        this.term.loadAddon(new ImageAddon());
      }
    }

    if (this.term.element) {
      this.term.element.style.padding = props.padding;
    }

    this.fitAddon.fit();
    this.syncRendererForVisibility();

    if (this.props.isTermActive) {
      this.term.focus();
    }
  }

  private recordInputLatencyIfAvailable(inputSentAtMs: number) {
    const keydownAtMs = this.dequeueKeydownTimestamp(asTimeMs(inputSentAtMs));
    if (keydownAtMs === undefined) {
      return;
    }

    this.recordLatencySample(this.runtimeInputLatencyMetrics, inputSentAtMs - keydownAtMs);
  }

  private setupDataHandler() {
    const {onData} = this.props;

    this.disposableListeners.push(
      this.term.onData((data) => {
        const inputSentAtMs = clock.now();
        enqueueInputSendTimestamp(asRendererUid(this.props.uid), inputSentAtMs);
        this.recordInputLatencyIfAvailable(inputSentAtMs);

        onData(data);
        this.maybeReportRuntimeMetrics();
      })
    );
  }

  private setupTerminalEventListeners() {
    const {props} = this;

    this.disposableListeners.push(this.term.onTitleChange(props.onTitle));

    this.term.textarea?.addEventListener('focus', props.onActive);
    this.disposableListeners.push({
      dispose: () => this.term.textarea?.removeEventListener('focus', this.props.onActive)
    });

    this.setupDataHandler();

    this.term.onBell(() => {
      this.ringBell();
    });

    this.disposableListeners.push(
      this.term.onResize(({cols, rows}) => {
        props.onResize(cols, rows);
      })
    );

    // The row and column of the initial session are null, so resize node-pty.
    props.onResize(this.term.cols, this.term.rows);

    if (props.onCursorMove) {
      this.disposableListeners.push(
        this.term.onCursorMove(() => {
          // SAFETY: Cursor geometry uses private cell dimensions exposed by the active xterm renderer.
          const {actualCellWidth, actualCellHeight} = (this.term as typeof this.term & TerminalRenderDimensions)._core
            ._renderService.dimensions;
          const cursorFrame = {
            x: this.term.buffer.active.cursorX * actualCellWidth,
            y: this.term.buffer.active.cursorY * actualCellHeight,
            width: actualCellWidth,
            height: actualCellHeight,
            col: this.term.buffer.active.cursorX,
            row: this.term.buffer.active.cursorY
          };
          props.onCursorMove?.(cursorFrame);
        })
      );
    }

    this.disposableListeners.push(
      this.searchAddon.onDidChangeResults((results) => {
        this.setState((state) => ({
          ...state,
          searchResults: results
        }));
      })
    );
  }

  private setupWindowEventListeners() {
    globalThis.addEventListener('paste', this.onWindowPaste, {
      capture: true
    });
    globalThis.addEventListener('resize', this.scheduleRendererVisibilitySync, {passive: true});
    globalThis.addEventListener('scroll', this.scheduleRendererVisibilitySync, true);
  }

  private finalizeTerminalMount() {
    this.scheduleRendererVisibilitySync();
    if (this.props.isActiveRootGroup) {
      this.startFrameTimingLoop();
    }
  }

  componentDidMount() {
    this.termOptions = getTermOptions(this.props);
    this.term = this.props.term || new Terminal(this.termOptions);
    this.defaultBellSound = new Audio(
      // Source: https://freesound.org/people/altemark/sounds/45759/
      // This sound is released under the Creative Commons Attribution 3.0 Unported
      // (CC BY 3.0) license. It was created by 'altemark'. No modifications have been
      // made, apart from the conversion to base64.
      'data:audio/mp3;base64,SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjU4LjMyLjEwNAAAAAAAAAAAAAAA//tQxAADB8AhSmxhIIEVCSiJrDCQBTcu3UrAIwUdkRgQbFAZC1CQEwTJ9mjRvBA4UOLD8nKVOWfh+UlK3z/177OXrfOdKl7pyn3Xf//WreyTRUoAWgBgkOAGbZHBgG1OF6zM82DWbZaUmMBptgQhGjsyYqc9ae9XFz280948NMBWInljyzsNRFLPWdnZGWrddDsjK1unuSrVN9jJsK8KuQtQCtMBjCEtImISdNKJOopIpBFpNSMbIHCSRpRR5iakjTiyzLhchUUBwCgyKiweBv/7UsQbg8isVNoMPMjAAAA0gAAABEVFGmgqK////9bP/6XCykxBTUUzLjEwMKqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq'
    );
    this.setBellSound(this.props.bell, this.props.bellSound);
    this.initializeTerminal();
    this.setupTerminalEventListeners();
    this.setupWindowEventListeners();
    this.finalizeTerminalMount();

    terms[this.props.uid] = this;
    if (this.termRef) this.props.output?.attach(this.term, this.termRef);
    this.syncOutputVisibility();
    this.unsubscribeOutputVisibility = this.props.outputVisibilityController?.observe(this.syncOutputVisibility);
  }

  getTermDocument() {
    console.warn(
      'The underlying terminal engine of Hyper no longer ' +
        'uses iframes with individual `document` objects for each ' +
        'terminal instance. This method call is retained for ' +
        "backwards compatibility reasons. It's ok to attach directly" +
        'to the `document` object of the main `window`.'
    );
    return document;
  }

  // Intercepts paste only when the clipboard may hold a file list that the
  // renderer cannot read itself. Electron 44 removed the renderer clipboard
  // module (RFC 0019), so the paths come from the main process over IPC.
  /**
   * Tail of the intercepted-paste chain.
   *
   * Two quick pastes would otherwise race their clipboard reads and insert
   * their text in whichever order the IPC replies happened to arrive. The
   * chain is never rejected, because `pasteClipboardFilePaths` handles its own
   * failures, so appending to the tail can neither stall nor poison it.
   */
  private pasteQueue: Promise<void> = Promise.resolve();

  onWindowPaste = (e: Event) => {
    if (!this.props.isTermActive || !this.hasPasteTarget(e)) return;

    // `preventDefault` only has an effect during the synchronous part of the
    // event, so it must run before awaiting the main process.
    if (!this.shouldInterceptFilePaste()) return;
    e.preventDefault();
    e.stopPropagation();

    this.pasteQueue = this.pasteQueue.then(() => this.pasteClipboardFilePaths());
  };

  /**
   * Whether a paste may carry a file list that only the main process can read.
   *
   * Overridable per instance so tests can exercise the main-process path on any
   * host platform without replacing this module in the process-wide registry.
   */
  shouldInterceptFilePaste(): boolean {
    return platformNeedsFileListPaste();
  }

  /**
   * Whether the paste event landed inside this terminal's wrapper element.
   *
   * `target` is only an `EventTarget`, so it must be narrowed before
   * `contains` can accept it. The `Node` constructor is taken from the
   * wrapper's own document because xterm may be opened in a separate DOM
   * realm, whose nodes are not instances of this realm's `Node`.
   */
  private hasPasteTarget(e: Event): boolean {
    const wrapper = this.termWrapperRef;
    if (wrapper === null) return false;

    const nodeConstructor = wrapper.ownerDocument.defaultView?.Node;
    const target = e.target;
    return nodeConstructor !== undefined && target instanceof nodeConstructor && wrapper.contains(target);
  }

  /**
   * The platform whose shell quoting applies to pasted file paths.
   *
   * Overridable per instance for the same reason as `shouldInterceptFilePaste`:
   * a test that asserts a specific quoting style must not depend on the host
   * platform running the suite.
   */
  pastePlatform(): string {
    return process.platform;
  }

  private async pasteClipboardFilePaths() {
    try {
      // Ask the main process for the text when no file list was found: the
      // renderer cannot read the clipboard itself, and re-triggering the DOM
      // paste event would loop back into this handler.
      this.term.paste(await readPastePayload(this.clipboardPorts(), this.pastePlatform()));
    } catch (error) {
      console.warn('Failed to paste clipboard contents.', error);
    }
  }

  /**
   * Main-process clipboard operations, read through the typed IPC seam.
   *
   * Passed to the routing helpers so their tests can supply ports directly
   * instead of intercepting this component's transport.
   */
  private clipboardPorts() {
    return {
      readFilePaths: () => transport.invoke('clipboard.readFilePaths'),
      readText: () => transport.invoke('clipboard.readText')
    };
  }

  /**
   * Copies the current selection through the main process.
   *
   * The selection is read before the first `await` so a caller that clears it
   * immediately afterwards still copies the text the user selected.
   */
  private async copySelectionToClipboard() {
    const selection = this.term.getSelection();
    await copyText((text) => transport.invoke('clipboard.writeText', text), selection);
  }

  onMouseUp = (e: React.MouseEvent) => {
    if (e.button === 2 && terminalLinkMenuAction(this.term, e.nativeEvent).kind === 'open-link') return;
    if (this.props.quickEdit && e.button === 2) {
      if (this.term.hasSelection()) {
        void this.copySelectionToClipboard();
        this.term.clearSelection();
      } else {
        void this.pasteClipboardText();
      }
    } else if (this.props.copyOnSelect && this.term.hasSelection()) {
      void this.copySelectionToClipboard();
    }
  };

  onMouseMoveCapture = () => {
    this.linkGesture.onPointerMove();
  };

  onMouseDownCapture = (event: React.MouseEvent) => {
    this.linkGesture.onPointerDown(event.nativeEvent);

    if (isPrimaryLinkActivation(event.nativeEvent, this.props.isMac)) return;
    if (!isMacControlClick(event.nativeEvent, this.props.isMac)) return;
    if (this.term.modes.mouseTrackingMode !== 'none') return;
    // Let Chromium deliver the native contextmenu while keeping xterm's selection intact.
    if (terminalLinkMenuAction(this.term, event.nativeEvent).kind === 'open-link') event.stopPropagation();
  };

  // On macOS xterm selects the clicked word before a bubbling handler runs.
  // Leave ordinary context gestures to xterm, including mouse reporting.
  onContextMenuCapture = (event: React.MouseEvent) => {
    const action = terminalLinkMenuAction(this.term, event.nativeEvent, true);
    if (action.kind !== 'open-link') return;
    event.preventDefault();
    event.stopPropagation();
    this.props.onContextMenu(this.term.getSelection() || globalThis.getSelection()?.toString() || '', action.target);
  };

  onContextMenu = (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    const selection = this.term.getSelection() || globalThis.getSelection()?.toString() || '';
    this.props.onContextMenu(selection);
  };

  private async pasteClipboardText() {
    try {
      this.term.paste(await transport.invoke('clipboard.readText'));
    } catch (error) {
      console.warn('Failed to paste text from the clipboard.', error);
    }
  }

  write(data: string | Uint8Array) {
    this.term.write(data);
  }

  focus = () => {
    this.term.focus();
  };

  clear() {
    this.term.clear();
  }

  reset() {
    this.term.reset();
  }

  searchNext = (searchTerm: string) => {
    this.searchAddon.findNext(searchTerm, {
      ...this.state.searchOptions,
      decorations: this.searchDecorations
    });
  };

  searchPrevious = (searchTerm: string) => {
    this.searchAddon.findPrevious(searchTerm, {
      ...this.state.searchOptions,
      decorations: this.searchDecorations
    });
  };

  /** The close button runs a command; the command owns the state change. */
  requestSearchClose = () => {
    requestSearchClose(this.context, this.props.uid, this.closeSearchBox);
  };

  closeSearchBox = () => {
    this.props.onCloseSearch();
    // `clearDecorations()` clears the active decoration too. The published
    // typings for xterm-addon-search 0.13 declare `clearActiveDecoration()`,
    // but the shipped runtime does not implement it, so calling it threw and
    // aborted the teardown before the search results were reset.
    this.searchAddon.clearDecorations();
    this.setState((state) => ({
      ...state,
      searchResults: undefined
    }));
    this.term.focus();
  };

  resize(size: TerminalSize) {
    const {cols, rows} = size;
    this.term.resize(cols, rows);
  }

  selectAll() {
    this.term.selectAll();
  }

  fitResize() {
    if (!this.termWrapperRef) {
      return;
    }
    this.fitAddon.fit();
  }

  keyboardHandler = (e: KeyboardEvent & {catched?: boolean}) => {
    // Has Mousetrap flagged this event as a command?
    const shouldProcess = !e.catched;
    if (shouldProcess && this.shouldTrackKeydownForLatency(e)) {
      this.keydownTimestamps.push(asTimeMs(clock.now()));
      if (this.keydownTimestamps.length > KEYDOWN_TIMESTAMP_QUEUE_LIMIT) {
        this.keydownTimestamps = this.keydownTimestamps.slice(-KEYDOWN_TIMESTAMP_QUEUE_LIMIT);
      }
    }

    return shouldProcess;
  };

  private shouldTrackKeydownForLatency(event: KeyboardEvent) {
    if (event.type !== 'keydown') {
      return false;
    }

    if (event.isComposing) {
      return false;
    }

    const isAltGraph = event.getModifierState('AltGraph');
    const isKeyboardShortcut = event.metaKey || (!isAltGraph && (event.ctrlKey || event.altKey));
    if (isKeyboardShortcut) {
      return false;
    }

    return !NON_WRITING_KEYS.has(event.key);
  }

  private dequeueKeydownTimestamp(nowMs: TimeMs = asTimeMs(clock.now())) {
    while (this.keydownTimestamps.length > 0) {
      const timestamp = this.keydownTimestamps.shift();
      if (timestamp === undefined) {
        return;
      }

      if (nowMs - timestamp <= KEYDOWN_TIMESTAMP_MAX_AGE_MS) {
        return timestamp;
      }
    }

    return;
  }

  private recordLatencySample(metrics: ReturnType<typeof createRuntimeLatencyMetrics>, sampleMs: number) {
    if (!Number.isFinite(sampleMs)) {
      return;
    }

    const sanitizedSampleMs = Math.max(0, sampleMs);
    metrics.sampleCount += 1;
    metrics.totalMs += sanitizedSampleMs;
    metrics.maxMs = Math.max(metrics.maxMs, sanitizedSampleMs);
    metrics.lastMs = sanitizedSampleMs;
    this.hasUnreportedRuntimeMetrics = true;
  }

  private recordFrameTimingSample(frameDurationMs: number) {
    if (!Number.isFinite(frameDurationMs)) {
      return;
    }

    const sanitizedFrameDurationMs = Math.max(0, frameDurationMs);
    this.runtimeFrameTimingMetrics.sampleCount += 1;
    this.runtimeFrameTimingMetrics.totalMs += sanitizedFrameDurationMs;
    this.runtimeFrameTimingMetrics.maxMs = Math.max(this.runtimeFrameTimingMetrics.maxMs, sanitizedFrameDurationMs);
    this.runtimeFrameTimingMetrics.lastMs = sanitizedFrameDurationMs;
    if (sanitizedFrameDurationMs > this.runtimeFrameTimingMetrics.longFrameThresholdMs) {
      this.runtimeFrameTimingMetrics.longFrameCount += 1;
    }
    this.hasUnreportedRuntimeMetrics = true;
  }

  private getCurrentRendererType(): RendererType {
    return Term.rendererTypes[asRendererUid(this.props.uid)] ?? 'Canvas';
  }

  private createRuntimeMetricsSnapshot(): RendererRuntimeMetrics {
    return {
      inputKeydownToSend: {...this.runtimeInputLatencyMetrics},
      frameTiming: {...this.runtimeFrameTimingMetrics},
      reportIntervalMs: RUNTIME_METRICS_REPORT_INTERVAL_MS,
      updatedAtMs: clock.now()
    };
  }

  private maybeReportRuntimeMetrics(force = false) {
    if (!force && !this.hasUnreportedRuntimeMetrics) {
      return;
    }

    const now = asTimeMs(clock.now());
    if (!force && now - this.lastRuntimeMetricsReportAt < RUNTIME_METRICS_REPORT_INTERVAL_MS) {
      return;
    }

    this.lastRuntimeMetricsReportAt = now;
    this.hasUnreportedRuntimeMetrics = false;
    Term.reportRenderer({
      uid: asRendererUid(this.props.uid),
      type: this.getCurrentRendererType(),
      runtimeMetrics: this.createRuntimeMetricsSnapshot()
    });
  }

  private startFrameTimingLoop() {
    if (this.frameTimingRaf !== null) {
      return;
    }

    const onFrame = (timestamp: number) => {
      this.frameTimingRaf = asTimeMs(globalThis.requestAnimationFrame(onFrame));
      const currentTimestamp = asTimeMs(timestamp);
      const shouldTrackFrame = document.visibilityState === 'visible';
      if (!shouldTrackFrame) {
        this.lastFrameTimestamp = currentTimestamp;
        return;
      }

      if (this.lastFrameTimestamp === null) {
        this.lastFrameTimestamp = currentTimestamp;
        return;
      }

      const frameDurationMs = currentTimestamp - this.lastFrameTimestamp;
      this.lastFrameTimestamp = currentTimestamp;

      this.recordFrameTimingSample(frameDurationMs);
      this.maybeReportRuntimeMetrics();
    };

    this.frameTimingRaf = asTimeMs(globalThis.requestAnimationFrame(onFrame));
  }

  private stopFrameTimingLoop() {
    if (this.frameTimingRaf !== null) {
      globalThis.cancelAnimationFrame(this.frameTimingRaf);
      this.frameTimingRaf = null;
    }
    this.lastFrameTimestamp = null;
  }

  setBellSound(bell: 'SOUND' | false, sound: string | null) {
    if (bell && bell.toUpperCase() === 'SOUND') {
      this.bellSound = sound ? new Audio(sound) : this.defaultBellSound;
    } else {
      this.bellSound = null;
    }
  }

  ringBell() {
    void this.bellSound?.play();
  }

  private recordWebGLFailure(timestamp: TimeMs = asTimeMs(clock.now())) {
    this.webglFailureCount += 1;
    this.webglLastFailureAt = timestamp;
  }

  private clearRendererRetryTimer() {
    if (this.webglRetryTimer === null) {
      return;
    }

    clearTimeout(this.webglRetryTimer);
    this.webglRetryTimer = null;
  }

  private getWebGLRetryDelayMs(currentTime: TimeMs = asTimeMs(clock.now())) {
    if (this.webglFailureCount === 0 || this.webglLastFailureAt === 0) {
      return this.webglCooldownMs;
    }

    if (this.webglFailureCount > this.webglFailureThreshold) {
      return Math.max(this.webglCooldownMs, this.webglLastFailureAt + this.webglFailureDecayMs - currentTime);
    }

    return Math.max(this.webglCooldownMs, this.webglLastFailureAt + this.webglCooldownMs - currentTime);
  }

  onWebGLContextLoss = () => {
    console.warn('WebGL context lost. Falling back to canvas-based rendering.');
    this.recordWebGLFailure();
    this.detachWebGLRenderer();
    this.ensureCanvasRenderer('context-loss');
    this.scheduleRendererVisibilitySync();
    this.scheduleDeterministicRendererRetry();
  };

  onWebGLEvicted = () => {
    this.recordWebGLFailure();
    this.detachWebGLRenderer();
    this.ensureCanvasRenderer('pool-evicted');
    this.scheduleDeterministicRendererRetry();
  };

  scheduleDeterministicRendererRetry = () => {
    if (this.webglRetryTimer !== null) {
      return;
    }

    this.webglRetryTimer = globalThis.setTimeout(() => {
      this.webglRetryTimer = null;
      this.syncRendererForVisibility();
    }, this.getWebGLRetryDelayMs());
  };

  scheduleRendererVisibilitySync = () => {
    if (this.visibilityFrame !== null) {
      return;
    }

    this.visibilityFrame = globalThis.requestAnimationFrame(() => {
      this.visibilityFrame = null;
      this.syncRendererForVisibility();
    });
  };

  private warnAboutTransparentWebGL() {
    if (!this.hasWarnedAboutTransparentWebGL) {
      console.warn(
        'WebGL Renderer has been disabled since it does not support transparent backgrounds yet. ' +
          'Falling back to canvas-based rendering.'
      );
      this.hasWarnedAboutTransparentWebGL = true;
    }
  }

  private warnAboutUnsupportedWebGL() {
    if (!this.hasWarnedAboutUnsupportedWebGL) {
      console.warn('WebGL2 is not supported on your machine. Falling back to canvas-based rendering.');
      this.hasWarnedAboutUnsupportedWebGL = true;
    }
  }

  private hasWebGLFailureCooldown(currentTime: TimeMs = asTimeMs(clock.now())) {
    if (this.webglFailureCount === 0) {
      return false;
    }

    if (this.webglLastFailureAt > 0 && currentTime - this.webglLastFailureAt >= this.webglFailureDecayMs) {
      this.webglFailureCount = 0;
      this.webglLastFailureAt = 0;
      return false;
    }

    if (this.webglFailureCount > this.webglFailureThreshold) {
      return true;
    }

    return currentTime < this.webglLastFailureAt + this.webglCooldownMs;
  }

  private markWebGLInitSuccess() {
    this.webglFailureCount = 0;
    this.webglLastFailureAt = 0;
  }

  canUseWebGLRenderer(hasFailureCooldown = this.hasWebGLFailureCooldown()) {
    if (!this.props.webGLRenderer) {
      return false;
    }

    const needTransparency = Color(this.props.backgroundColor).alpha() < 1;
    if (needTransparency) {
      this.warnAboutTransparentWebGL();
      return false;
    }

    if (!isWebgl2Supported()) {
      this.warnAboutUnsupportedWebGL();
      return false;
    }

    if (hasFailureCooldown) {
      return false;
    }

    return true;
  }

  private isCompletelyOutsideViewport(bounds: DOMRect, viewport: ViewportDimensions) {
    return bounds.right <= 0 || bounds.bottom <= 0 || bounds.left >= viewport.width || bounds.top >= viewport.height;
  }

  isPaneOccluded(bounds: DOMRect) {
    const viewport: ViewportDimensions = {width: window.innerWidth, height: window.innerHeight};

    if (this.isCompletelyOutsideViewport(bounds, viewport)) {
      return true;
    }

    const sampleX = Math.max(0, Math.min(viewport.width - 1, bounds.left + bounds.width / 2));
    const sampleY = Math.max(0, Math.min(viewport.height - 1, bounds.top + bounds.height / 2));
    const topElement = document.elementFromPoint(sampleX, sampleY);

    if (!topElement) {
      return false;
    }

    return this.termWrapperRef ? !this.termWrapperRef.contains(topElement) : true;
  }

  isPaneVisible() {
    if (!this.termWrapperRef) {
      return false;
    }

    const bounds = this.termWrapperRef.getBoundingClientRect();
    return isPaneVisible({
      isActiveTab: this.props.isActiveRootGroup && !this.props.isSettingsSurfaceActive,
      bounds: {width: bounds.width, height: bounds.height},
      isOccluded: this.isPaneOccluded(bounds)
    });
  }

  ensureCanvasRenderer(reason?: RendererFallbackReason) {
    if (!this.canvasAddon) {
      this.canvasAddon = new CanvasAddon();
      this.term.loadAddon(this.canvasAddon);
    }

    if (this.props.disableLigatures) {
      this.ligaturesAddon?.dispose();
      this.ligaturesAddon = null;
    } else if (!this.ligaturesAddon) {
      this.ligaturesAddon = new LigaturesAddon();
      this.term.loadAddon(this.ligaturesAddon);
    }

    Term.reportRenderer({uid: asRendererUid(this.props.uid), type: 'Canvas', reason});
  }

  detachWebGLRenderer() {
    webGLPoolReleaseHandlers.delete(this.props.uid);
    sharedWebGLContextPool?.release(this.props.uid);

    if (this.webglAddon) {
      this.webglAddon.dispose();
      this.webglAddon = null;
    }
  }

  ensureWebGLRenderer(webGLContextPool = getWebGLContextPool(this.props.webGLRendererMaxContexts)) {
    try {
      // Acquire/release manages logical slot ownership only. Each pane still
      // owns its own WebglAddon instance and underlying browser WebGL context.
      webGLContextPool.acquire(
        this.props.uid,
        () => ({paneId: this.props.uid}),
        (_context, paneId) => {
          const releaseHandler = webGLPoolReleaseHandlers.get(paneId);
          releaseHandler?.();
        }
      );
      webGLPoolReleaseHandlers.set(this.props.uid, this.onWebGLEvicted);

      if (!this.webglAddon) {
        this.webglAddon = new WebglAddon();
        this.term.loadAddon(this.webglAddon);
        this.webglAddon.onContextLoss(this.onWebGLContextLoss);
      }

      if (this.canvasAddon) {
        this.canvasAddon.dispose();
        this.canvasAddon = null;
      }

      if (this.ligaturesAddon) {
        this.ligaturesAddon.dispose();
        this.ligaturesAddon = null;
      }

      this.markWebGLInitSuccess();
      this.clearRendererRetryTimer();
      Term.reportRenderer({uid: asRendererUid(this.props.uid), type: 'WebGL'});
    } catch (error) {
      console.warn('WebGL renderer initialization failed. Falling back to canvas-based rendering.', error);
      this.recordWebGLFailure();
      this.detachWebGLRenderer();
      this.ensureCanvasRenderer('webgl-init-failed');
      this.scheduleDeterministicRendererRetry();
    }
  }

  // Every component update synchronizes eligibility. The output handle only
  // requests a barrier when visibility actually changes from hidden to visible.
  private unsubscribeOutputVisibility: (() => void) | undefined;

  syncOutputVisibility = () => {
    this.props.outputVisibilityController?.sync({
      uid: this.props.uid,
      output: this.props.output,
      isActiveRootGroup: this.props.isActiveRootGroup,
      isSettingsSurfaceActive: this.props.isSettingsSurfaceActive
    });
  };

  syncRendererForVisibility() {
    if (!this.termRef) {
      return;
    }

    const paneVisible = this.isPaneVisible();
    const hasFailureCooldown = this.hasWebGLFailureCooldown();
    if (!paneVisible || !this.canUseWebGLRenderer(hasFailureCooldown)) {
      this.detachWebGLRenderer();
      this.ensureCanvasRenderer();
      if (paneVisible && hasFailureCooldown) {
        this.scheduleDeterministicRendererRetry();
      }
      return;
    }

    const webGLContextPool = getWebGLContextPool(this.props.webGLRendererMaxContexts);
    this.ensureWebGLRenderer(webGLContextPool);
  }

  private hasFontPropsChanged(prevProps: TermProps): boolean {
    return (
      this.props.fontSize !== prevProps.fontSize ||
      this.props.fontFamily !== prevProps.fontFamily ||
      this.props.lineHeight !== prevProps.lineHeight ||
      this.props.letterSpacing !== prevProps.letterSpacing
    );
  }

  private hasRendererPropsChanged(prevProps: TermProps): boolean {
    return (
      prevProps.isActiveRootGroup !== this.props.isActiveRootGroup ||
      prevProps.isSettingsSurfaceActive !== this.props.isSettingsSurfaceActive ||
      prevProps.webGLRenderer !== this.props.webGLRenderer ||
      prevProps.webGLRendererMaxContexts !== this.props.webGLRendererMaxContexts ||
      prevProps.backgroundColor !== this.props.backgroundColor ||
      prevProps.disableLigatures !== this.props.disableLigatures
    );
  }

  private handleClearedStateChange(prevProps: TermProps): void {
    if (!prevProps.cleared && this.props.cleared) {
      this.clear();
    }
  }

  private handleBellSoundUpdate(prevProps: TermProps): void {
    if (prevProps.bell !== this.props.bell || prevProps.bellSound !== this.props.bellSound) {
      this.setBellSound(this.props.bell, this.props.bellSound);
    }
  }

  private handleSearchBoxUpdate(prevProps: TermProps): void {
    if (prevProps.search && !this.props.search) {
      this.closeSearchBox();
    }
  }

  private handleTerminalOptionsUpdate(): void {
    const nextTermOptions = getTermOptions(this.props);

    // Update only options that have changed.
    const changedOptions: Partial<ITerminalOptions> = {};
    for (const key of ObjectTypedKeys(nextTermOptions)) {
      const value = nextTermOptions[key];
      if (!isEqual(this.termOptions[key], value)) {
        Object.assign(changedOptions, {[key]: value});
      }
    }
    this.term.options = changedOptions;

    this.termOptions = nextTermOptions;
  }

  private handlePaddingUpdate(): void {
    if (this.term.element) {
      this.term.element.style.padding = this.props.padding;
    }
  }

  private handleResizeUpdate(prevProps: TermProps): void {
    if (this.hasFontPropsChanged(prevProps)) {
      // resize to fit the container
      this.fitResize();
    }

    const hasTerminalSize = isNumber(this.props.cols) && isNumber(this.props.rows);
    const hasTerminalSizeChanged =
      hasTerminalSize && (prevProps.rows !== this.props.rows || prevProps.cols !== this.props.cols);
    if (hasTerminalSizeChanged) {
      this.resize({cols: this.props.cols, rows: this.props.rows});
    }
  }

  private handleActiveRootGroupChange(prevProps: TermProps): void {
    if (!prevProps.isActiveRootGroup && this.props.isActiveRootGroup) {
      this.startFrameTimingLoop();
    } else if (prevProps.isActiveRootGroup && !this.props.isActiveRootGroup) {
      this.maybeReportRuntimeMetrics(true);
      this.stopFrameTimingLoop();
    }
  }

  componentDidUpdate(prevProps: TermProps) {
    this.syncOutputVisibility();
    this.handleClearedStateChange(prevProps);
    this.handleBellSoundUpdate(prevProps);
    this.handleSearchBoxUpdate(prevProps);
    this.handleTerminalOptionsUpdate();
    this.handlePaddingUpdate();
    this.handleResizeUpdate(prevProps);

    if (this.hasRendererPropsChanged(prevProps)) {
      this.scheduleRendererVisibilitySync();
    }

    this.handleActiveRootGroupChange(prevProps);
  }

  onTermWrapperRef = (component: HTMLElement | null) => {
    this.termWrapperRef = component;

    if (component) {
      this.resizeObserver = new ResizeObserver(() => {
        clearTimeout(this.resizeTimeout);
        this.resizeTimeout = setTimeout(() => {
          this.fitResize();
          this.scheduleRendererVisibilitySync();
        }, 500);
      });
      this.resizeObserver.observe(component);
    } else {
      this.resizeObserver?.disconnect();
    }
  };

  componentWillUnmount() {
    this.unsubscribeOutputVisibility?.();
    this.props.output?.detach();
    terms[this.props.uid] = null;
    const termElement = this.termRef;
    if (termElement) {
      termElement.remove();
    }
    this.props.ref_(this.props.uid, null);

    // to clean up the terminal, we remove the listeners
    // instead of invoking `destroy`, since it will make the
    // term insta un-attachable in the future (which we need
    // to do in case of splitting, see `componentDidMount`
    this.disposableListeners.forEach((handler) => handler.dispose());
    this.disposableListeners = [];

    this.maybeReportRuntimeMetrics(true);
    this.detachWebGLRenderer();
    this.canvasAddon?.dispose();
    this.canvasAddon = null;
    this.ligaturesAddon?.dispose();
    this.ligaturesAddon = null;
    if (this.visibilityFrame !== null) {
      globalThis.cancelAnimationFrame(this.visibilityFrame);
      this.visibilityFrame = null;
    }
    this.clearRendererRetryTimer();
    this.stopFrameTimingLoop();
    clearInputSendTimestamps(asRendererUid(this.props.uid));
    this.keydownTimestamps.length = 0;
    this.resizeObserver?.disconnect();
    clearTimeout(this.resizeTimeout);
    globalThis.removeEventListener('resize', this.scheduleRendererVisibilitySync);
    globalThis.removeEventListener('scroll', this.scheduleRendererVisibilitySync, true);

    globalThis.removeEventListener('paste', this.onWindowPaste, {
      capture: true
    });
  }

  render() {
    return (
      <div
        className={`${styles.termFit} term_fit ${this.props.isTermActive ? 'term_active' : ''}`}
        onMouseUp={this.onMouseUp}
        onMouseDownCapture={this.onMouseDownCapture}
        onMouseMoveCapture={this.onMouseMoveCapture}
        onContextMenuCapture={this.onContextMenuCapture}
        onContextMenu={this.onContextMenu}
      >
        {this.props.customChildrenBefore}
        <div ref={this.onTermWrapperRef} className={`${styles.termFit} ${styles.termWrapper} term_fit term_wrapper`} />
        {this.props.customChildren}
        {this.props.search ? (
          <TranslatedSearchBox
            next={this.searchNext}
            prev={this.searchPrevious}
            close={this.requestSearchClose}
            caseSensitive={this.state.searchOptions.caseSensitive}
            wholeWord={this.state.searchOptions.wholeWord}
            regex={this.state.searchOptions.regex}
            results={this.state.searchResults}
            toggleCaseSensitive={() =>
              this.setState({
                ...this.state,
                searchOptions: {...this.state.searchOptions, caseSensitive: !this.state.searchOptions.caseSensitive}
              })
            }
            toggleWholeWord={() =>
              this.setState({
                ...this.state,
                searchOptions: {...this.state.searchOptions, wholeWord: !this.state.searchOptions.wholeWord}
              })
            }
            toggleRegex={() =>
              this.setState({
                ...this.state,
                searchOptions: {...this.state.searchOptions, regex: !this.state.searchOptions.regex}
              })
            }
            selectionColor={this.props.selectionColor}
            backgroundColor={this.props.backgroundColor}
            foregroundColor={this.props.foregroundColor}
            borderColor={this.props.borderColor}
            font={this.props.uiFontFamily}
          />
        ) : null}
      </div>
    );
  }
}
