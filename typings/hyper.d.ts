/**
 * @file Global type surface for Velocetty renderer-main contracts, including
 * shared immutable UI/runtime state shapes and ambient browser global helpers.
 */
// eslint-disable-next-line eslint-comments/disable-enable-pair
/* eslint-disable import/order */
import type {Immutable} from 'seamless-immutable';
import type Client from '../lib/utils/rpc';
import type {ThunkDispatch} from 'redux-thunk';
import {CURSOR_STYLE_CONFIG_KEY} from '../shared/src/types/config';

declare global {
  interface Window {
    __rpcId: string;
    rpc: Client;
    focusActiveTerm?: (uid?: string) => void;
    profileName: string;
    require?: NodeJS.Require;
  }
}

export type ITermGroup = Immutable<{
  uid: string;
  sessionUid: string | null;
  parentUid: string | null;
  direction: 'HORIZONTAL' | 'VERTICAL' | null;
  sizes: number[] | null;
  children: string[];
}>;

export type ITermGroups = Immutable<Partial<Record<string, ITermGroup>>>;

export type ITermState = Immutable<{
  termGroups: Mutable<ITermGroups>;
  activeSessions: Record<string, string>;
  activeRootGroup: string | null;
}>;

export type CursorStyle = 'BEAM' | 'UNDERLINE' | 'BLOCK';
import type {FontWeight, IWindowsPty, Terminal} from 'xterm';
import type {ColorMap, configOptions} from './config';
import type {TabDecorationProvider} from '../lib/utils/tab-decoration-providers';

export type uiState = Immutable<{
  _lastUpdate: number | null;
  activeUid: string | null;
  activityMarkers: Record<string, boolean>;
  backgroundColor: string;
  bell: 'SOUND' | false;
  bellSoundURL: string | null;
  bellSound: string | null;
  borderColor: string;
  colors: ColorMap;
  cols: number | null;
  copyOnSelect: boolean;
  css: string;
  cursorAccentColor: string;
  cursorBlink: boolean;
  cursorColor: string;
  [CURSOR_STYLE_CONFIG_KEY]: CursorStyle;
  cwd?: string;
  disableLigatures: boolean;
  fontFamily: string;
  fontSize: number;
  fontSizeOverride: null | number;
  fontSmoothingOverride: string;
  fontWeight: FontWeight;
  fontWeightBold: FontWeight;
  foregroundColor: string;
  fullScreen: boolean;
  imageSupport: boolean;
  letterSpacing: number;
  lineHeight: number;
  macOptionSelectionMode: string;
  maximized: boolean;
  messageDismissable: null | boolean;
  messageText: string | null;
  messageURL: string | null;
  modifierKeys: {
    altIsMeta: boolean;
    cmdIsMeta: boolean;
  };
  notifications: {
    font: boolean;
    message: boolean;
    resize: boolean;
    updates: boolean;
  };
  openAt: Partial<Record<string, number>>;
  padding: string;
  quickEdit: boolean;
  resizeAt: number;
  rows: number | null;
  screenReaderMode: boolean;
  scrollback: number;
  selectionColor: string;
  showHamburgerMenu: boolean | '';
  showWindowControls: boolean | 'left' | '';
  termCSS: string;
  uiFontFamily: string;
  updateCanInstall: null | boolean;
  updateNotes: string | null;
  updateReleaseUrl: string | null;
  updateVersion: string | null;
  webGLRenderer: boolean;
  webGLRendererMaxContexts: number;
  webLinksActivationKey: 'ctrl' | 'alt' | 'meta' | 'shift' | '';
  windowsPty?: IWindowsPty;
  defaultProfile: string;
  profiles: configOptions['profiles'];
}>;

export type session = {
  cleared: boolean;
  cols: number | null;
  pid: number | null;
  resizeAt?: number;
  rows: number | null;
  search: boolean;
  shell: string | null;
  title: string;
  uid: string;
  splitDirection?: 'HORIZONTAL' | 'VERTICAL';
  activeUid?: string;
  profile: string;
};

export type sessionState = Immutable<{
  sessions: Partial<Record<string, session>>;
  activeUid: string | null;
  write?: unknown;
}>;

export type ITermGroupReducer = Reducer<ITermState, HyperActions>;

export type IUiReducer = Reducer<uiState, HyperActions>;

export type ISessionReducer = Reducer<sessionState, HyperActions>;

import type {Middleware, Reducer} from 'redux';
/** Hyper plugins supply heterogeneous extension hooks with no common call signature. */
// biome-ignore lint/suspicious/noExplicitAny: the upstream Hyper plugin hook boundary accepts incompatible callback shapes
type HyperPluginExtensionHook = any;

export type hyperPlugin = {
  getTabProps: HyperPluginExtensionHook;
  getTabsProps: HyperPluginExtensionHook;
  getTabDecorationProviders?: () => TabDecorationProvider[];
  getTermGroupProps: HyperPluginExtensionHook;
  getTermProps: HyperPluginExtensionHook;
  mapHeaderDispatch: HyperPluginExtensionHook;
  mapHyperDispatch: HyperPluginExtensionHook;
  mapHyperTermDispatch: HyperPluginExtensionHook;
  mapNotificationsDispatch: HyperPluginExtensionHook;
  mapTermsDispatch: HyperPluginExtensionHook;
  mapHeaderState: HyperPluginExtensionHook;
  mapHyperState: HyperPluginExtensionHook;
  mapHyperTermState: HyperPluginExtensionHook;
  mapNotificationsState: HyperPluginExtensionHook;
  mapTermsState: HyperPluginExtensionHook;
  middleware: Middleware;
  onRendererUnload: HyperPluginExtensionHook;
  onRendererWindow: HyperPluginExtensionHook;
  reduceSessions: ISessionReducer;
  reduceTermGroups: ITermGroupReducer;
  reduceUI: IUiReducer;
};

export type HyperState = {
  ui: uiState;
  sessions: sessionState;
  termGroups: ITermState;
  settingsTab: SettingsTabState;
};

import type {UIActions} from './constants/ui';
import type {ConfigActions} from './constants/config';
import type {SessionActions} from './constants/sessions';
import type {NotificationActions} from './constants/notifications';
import type {UpdateActions} from './constants/updater';
import type {TermGroupActions} from './constants/term-groups';
import type {InitActions} from './constants';
import type {TabActions} from './constants/tabs';
import type {SettingsTabActions, SettingsTabState} from './constants/settings-tab';

export type HyperActions = (
  | UIActions
  | ConfigActions
  | SessionActions
  | NotificationActions
  | UpdateActions
  | TermGroupActions
  | InitActions
  | TabActions
  | SettingsTabActions
) & {effect?: () => void};

export type HyperDispatch = ThunkDispatch<HyperState, undefined, HyperActions>;

import type {ReactChild, ReactNode} from 'react';
type extensionProps = Partial<{
  customChildren: ReactChild | ReactChild[];
  customChildrenBefore: ReactChild | ReactChild[];
  customCSS: string;
  customInnerChildren: ReactChild | ReactChild[];
}>;

import type {HeaderConnectedProps} from '../lib/containers/header';
export type HeaderAriaProps = {
  openMenuAria: string;
  minimizeWindowAria: string;
  maximizeWindowAria: string;
  restoreWindowAria: string;
  closeWindowAria: string;
};
export type HeaderProps = HeaderConnectedProps & HeaderAriaProps & extensionProps;

import type {HyperConnectedProps} from '../lib/containers/hyper';
export type HyperProps = HyperConnectedProps & extensionProps;

import type {NotificationsConnectedProps} from '../lib/containers/notifications';
export type NotificationsProps = NotificationsConnectedProps & extensionProps;

import type Terms from '../lib/components/terms';
import type {TermsConnectedProps} from '../lib/containers/terms';
export type TermsProps = TermsConnectedProps & extensionProps & {ref_: (terms: Terms | null) => void};

export type TabProps = {
  borderColor: string;
  hasActivity: boolean;
  isActive: boolean;
  isFirst: boolean;
  isLast: boolean;
  onClick?: (event: React.MouseEvent<HTMLElement, MouseEvent>) => void;
  onClose: () => void;
  onSelect: () => void;
  text: string;
  tabDecoration?: {
    title?: string;
    subtitle?: string;
    badges?: Array<{text?: string; icon?: string; tooltip?: string; kind?: 'info' | 'warn' | 'error'}>;
    widgets?: Array<{icon: string; command: string; tooltip?: string}>;
  };
} & extensionProps;

export type ITab = {
  uid: string;
  title: string;
  isActive: boolean;
  hasActivity: boolean;
  /** Distinguishes the singleton settings tab from terminal tabs. */
  tabType?: 'terminal' | 'settings';
};

export type TabsProps = {
  tabs: ITab[];
  borderColor: string;
  backgroundColor: string;
  onChange: (uid: string) => void;
  onClose: (uid: string) => void;
  fullScreen: boolean;
  defaultProfile: string;
  profiles: configOptions['profiles'];
  openNewTab: (profile: string) => void;
} & extensionProps;

export type TimerSeam = {
  setTimeout: (callback: () => void, delay?: number) => ReturnType<typeof globalThis.setTimeout> | number;
  clearTimeout: (handle?: ReturnType<typeof globalThis.setTimeout> | number) => void;
};

export type NotificationProps = {
  backgroundColor: string;
  color?: string;
  dismissAfter?: number;
  onDismiss: Function;
  text?: string | null;
  timer?: TimerSeam;
  userDismissable?: boolean | null;
  userDismissColor?: string;
} & extensionProps;

export type SplitPaneProps = {
  borderColor: string;
  direction: 'horizontal' | 'vertical';
  onResize: (sizes: number[]) => void;
  sizes?: Immutable<number[]> | null;
  children: ReactNode[];
};

import type Term from '../lib/components/term';

export type TermGroupOwnProps = {
  cursorAccentColor?: string;
  fontSmoothing?: string;
  isActiveRootGroup: boolean;
  isSettingsSurfaceActive?: boolean;
  parentProps: TermsProps;
  ref_: (uid: string, term: Term | null) => void;
  termGroup: ITermGroup;
  terms: Record<string, Term | null>;
} & Pick<
  TermsProps,
  | 'activeSession'
  | 'backgroundColor'
  | 'bell'
  | 'bellSound'
  | 'bellSoundURL'
  | 'borderColor'
  | 'colors'
  | 'copyOnSelect'
  | 'cursorBlink'
  | 'cursorColor'
  | 'cursorShape'
  | 'disableLigatures'
  | 'fontFamily'
  | 'fontSize'
  | 'fontWeight'
  | 'fontWeightBold'
  | 'foregroundColor'
  | 'letterSpacing'
  | 'lineHeight'
  | 'macOptionSelectionMode'
  | 'modifierKeys'
  | 'onActive'
  | 'onContextMenu'
  | 'onCloseSearch'
  | 'onData'
  | 'onOpenSearch'
  | 'onResize'
  | 'onTitle'
  | 'padding'
  | 'quickEdit'
  | 'screenReaderMode'
  | 'scrollback'
  | 'selectionColor'
  | 'sessions'
  | 'uiFontFamily'
  | 'webGLRenderer'
  | 'webGLRendererMaxContexts'
  | 'webLinksActivationKey'
  | 'windowsPty'
  | 'imageSupport'
>;

import type {TermGroupConnectedProps} from '../lib/components/term-group';
export type TermGroupProps = TermGroupConnectedProps & TermGroupOwnProps;

export type SearchBoxProps = {
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
  results: {resultIndex: number; resultCount: number} | undefined;
  searchLabel: string;
  noResultsLabel: string;
  previousMatchLabel: string;
  nextMatchLabel: string;
  closeLabel: string;
  matchCaseLabel: string;
  matchWholeWordLabel: string;
  useRegexLabel: string;
  toggleCaseSensitive: () => void;
  toggleWholeWord: () => void;
  toggleRegex: () => void;
  next: (searchTerm: string) => void;
  prev: (searchTerm: string) => void;
  close: () => void;
  backgroundColor: string;
  foregroundColor: string;
  borderColor: string;
  selectionColor: string;
  font: string;
};

import type {FitAddon} from 'xterm-addon-fit';
import type {SearchAddon} from 'xterm-addon-search';
export type TermProps = {
  isSettingsSurfaceActive?: boolean;
  outputVisibilityController?: import('../lib/utils/output-visibility-controller').OutputVisibilityController;
  output?: import('../lib/utils/terminal-output').TerminalOutput;
  backgroundColor: string;
  bell: 'SOUND' | false;
  bellSound: string | null;
  bellSoundURL: string | null;
  borderColor: string;
  cleared: boolean;
  colors: ColorMap;
  cols: number | null;
  copyOnSelect: boolean;
  cursorAccentColor?: string;
  cursorBlink: boolean;
  cursorColor: string;
  [CURSOR_STYLE_CONFIG_KEY]: CursorStyle;
  disableLigatures: boolean;
  fitAddon: FitAddon | null;
  fontFamily: string;
  fontSize: number;
  fontSmoothing?: string;
  fontWeight: FontWeight;
  fontWeightBold: FontWeight;
  foregroundColor: string;
  imageSupport: boolean;
  isTermActive: boolean;
  letterSpacing: number;
  lineHeight: number;
  macOptionSelectionMode: string;
  modifierKeys: Immutable<{altIsMeta: boolean; cmdIsMeta: boolean}>;
  onActive: () => void;
  onCloseSearch: () => void;
  onContextMenu: (selection: ReturnType<Terminal['getSelection']>) => void;
  onCursorMove?: (cursorFrame: {x: number; y: number; width: number; height: number; col: number; row: number}) => void;
  onData: (data: string) => void;
  onOpenSearch: () => void;
  onResize: (cols: number, rows: number) => void;
  onTitle: (title: string) => void;
  padding: string;
  quickEdit: boolean;
  rows: number | null;
  screenReaderMode: boolean;
  scrollback: number;
  search: boolean;
  searchAddon: SearchAddon | null;
  selectionColor: string;
  term: Terminal | null;
  uid: string;
  uiFontFamily: string;
  webGLRenderer: boolean;
  webGLRendererMaxContexts: number;
  webLinksActivationKey: 'ctrl' | 'alt' | 'meta' | 'shift' | '';
  windowsPty?: IWindowsPty;
  isActiveRootGroup: boolean;
  ref_: (uid: string, term: Term | null) => void;
} & extensionProps;

// Utility types

export type Mutable<T> = T extends Immutable<infer U> ? (Exclude<U, T> extends never ? U : Exclude<U, T>) : T;

export type immutableRecord<T> = {[k in keyof T]: Immutable<T[k]>};

export type Assignable<T, U> = {[k in keyof U]: k extends keyof T ? T[k] : U[k]} & Partial<T>;
