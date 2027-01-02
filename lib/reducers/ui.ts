/**
 * @file UI reducer for terminal presentation state and configuration merging.
 *
 * Invariants:
 * - Configuration input is validated and normalized before being merged.
 * - Session/UI/notification actions only mutate UI-owned state slices.
 * - Unknown actions fall through and return the prior state unchanged.
 *
 * Related modules:
 * - `lib/reducers/index.ts` for root reducer composition.
 * - `lib/reducers/sessions.ts` and `lib/reducers/term-groups.ts` for adjacent state domains.
 */
import {release} from 'node:os';

import isEqual from 'lodash/isEqual';
import Immutable from 'seamless-immutable';
import type {Immutable as ImmutableType} from 'seamless-immutable';

import {CONFIG_LOAD, CONFIG_RELOAD} from '@shared/constants/config';
import type {ConfigActions} from '@shared/constants/config';
import {CURSOR_STYLE_CONFIG_KEY} from '@shared/types/config';
import {isBoolean, isNumber} from '@shared/types/guards';
import {NOTIFICATION_MESSAGE, NOTIFICATION_DISMISS} from '@shared/constants/notifications';
import type {NotificationActions} from '@shared/constants/notifications';
import {
  SESSION_ADD,
  SESSION_RESIZE,
  SESSION_PTY_DATA,
  SESSION_PTY_EXIT,
  SESSION_SET_ACTIVE,
  SESSION_SET_CWD
} from '@shared/constants/sessions';
import {
  UI_FONT_SIZE_SET,
  UI_FONT_SIZE_RESET,
  UI_FONT_SMOOTHING_SET,
  UI_WINDOW_MAXIMIZE,
  UI_WINDOW_UNMAXIMIZE,
  UI_WINDOW_GEOMETRY_CHANGED,
  UI_ENTER_FULLSCREEN,
  UI_LEAVE_FULLSCREEN
} from '@shared/constants/ui';
import {UPDATE_AVAILABLE} from '@shared/constants/updater';
import type {UpdateAvailableAction} from '@shared/constants/updater';
import type {uiState, Mutable, IUiReducer} from '../../typings/hyper';
import {decorateUIReducer} from '../utils/plugins';

const isWindows = ['Windows', 'Win16', 'Win32', 'WinCE'].includes(navigator.platform) || process.platform === 'win32';

// Config values arrive as arbitrary JSON, so every membership test is against
// `unknown`. Typing the sets by their members would make `.has` reject the
// `undefined` that a partial config legitimately supplies.
const allowedCursorStyles: ReadonlySet<unknown> = new Set(['BEAM', 'BLOCK', 'UNDERLINE']);
const allowedCursorBlinkValues: ReadonlySet<unknown> = new Set([true, false]);
const allowedBells: ReadonlySet<unknown> = new Set(['SOUND', 'false', false]);
const allowedHamburgerMenuValues: ReadonlySet<unknown> = new Set([true, false, '']);
const allowedWindowControlsValues: ReadonlySet<unknown> = new Set([true, false, 'left', '']);

// Populate `config-default.js` from this :)
const initial: uiState = Immutable<Mutable<uiState>>({
  cols: null,
  rows: null,
  scrollback: 1000,
  activeUid: null,
  cursorColor: '#F81CE5',
  cursorAccentColor: '#000',
  [CURSOR_STYLE_CONFIG_KEY]: 'BLOCK',
  cursorBlink: false,
  borderColor: '#333',
  selectionColor: 'rgba(248,28,229,0.3)',
  fontSize: 12,
  padding: '12px 14px',
  fontFamily: 'Menlo, "DejaVu Sans Mono", "Lucida Console", monospace',
  uiFontFamily:
    '-apple-system, BlinkMacSystemFont, "Segoe UI", "Roboto", "Oxygen", "Ubuntu", "Cantarell", "Fira Sans", "Droid Sans", "Helvetica Neue", sans-serif',
  fontSizeOverride: null,
  fontSmoothingOverride: 'antialiased',
  fontWeight: 'normal',
  fontWeightBold: 'bold',
  imageSupport: true,
  lineHeight: 1,
  letterSpacing: 0,
  css: '',
  termCSS: '',
  openAt: {},
  resizeAt: 0,
  colors: {
    black: '#000000',
    red: '#C51E14',
    green: '#1DC121',
    yellow: '#C7C329',
    blue: '#0A2FC4',
    magenta: '#C839C5',
    cyan: '#20C5C6',
    white: '#C7C7C7',
    lightBlack: '#686868',
    lightRed: '#FD6F6B',
    lightGreen: '#67F86F',
    lightYellow: '#FFFA72',
    lightBlue: '#6A76FB',
    lightMagenta: '#FD7CFC',
    lightCyan: '#68FDFE',
    lightWhite: '#FFFFFF'
  },
  activityMarkers: {},
  notifications: {
    font: false,
    resize: false,
    updates: false,
    message: false
  },
  fullScreen: false,
  foregroundColor: '#fff',
  backgroundColor: '#000',
  maximized: false,
  updateVersion: null,
  updateNotes: null,
  updateReleaseUrl: null,
  updateCanInstall: null,
  _lastUpdate: null,
  messageText: null,
  messageURL: null,
  messageDismissable: null,
  bell: 'SOUND',
  bellSoundURL: null, // directly relates to the value in the configuration file
  bellSound: null, // A base64 encoded binary string representation of the audio data from the bellSoundURL
  copyOnSelect: false,
  modifierKeys: {
    altIsMeta: false,
    cmdIsMeta: false
  },
  showHamburgerMenu: '',
  showWindowControls: '',
  quickEdit: false,
  webGLRenderer: true,
  webGLRendererMaxContexts: 16,
  webLinksActivationKey: '',
  macOptionSelectionMode: 'vertical',
  disableLigatures: true,
  screenReaderMode: false,
  defaultProfile: '',
  profiles: []
});

type UiStatePartial = Immutable.DeepPartial<Mutable<uiState>>;
type UiConfig = Omit<Partial<Mutable<uiState>>, 'bell' | 'quickEdit' | 'padding' | 'copyOnSelect' | 'termCSS'> & {
  useConpty?: boolean;
  bell?: uiState['bell'] | 'false';
  quickEdit?: boolean | null;
  padding?: string | null;
  copyOnSelect?: boolean | null;
  termCSS?: string | null;
};

const processFontSize = (config: UiConfig, state: uiState): UiStatePartial => {
  const ret: UiStatePartial = {};

  if (state.fontSizeOverride && config.fontSize !== state.fontSize) {
    ret.fontSizeOverride = null;
  }

  if (config.fontSize) {
    ret.fontSize = config.fontSize;
  }

  if (config.fontFamily) {
    ret.fontFamily = config.fontFamily;
  }

  if (config.uiFontFamily) {
    ret.uiFontFamily = config.uiFontFamily;
  }

  return ret;
};

const processFontMetrics = (config: UiConfig): UiStatePartial => {
  const ret: UiStatePartial = {};

  if (config.fontWeight) {
    ret.fontWeight = config.fontWeight;
  }

  if (config.fontWeightBold) {
    ret.fontWeightBold = config.fontWeightBold;
  }

  if (config.lineHeight !== undefined && Number.isFinite(config.lineHeight)) {
    ret.lineHeight = config.lineHeight;
  }

  if (config.letterSpacing !== undefined && Number.isFinite(config.letterSpacing)) {
    ret.letterSpacing = config.letterSpacing;
  }

  return ret;
};

const applyFontConfig = (config: UiConfig, state: uiState): UiStatePartial => {
  return {
    ...processFontSize(config, state),
    ...processFontMetrics(config)
  };
};

const processCursorConfig = (config: UiConfig): UiStatePartial => {
  const ret: UiStatePartial = {};

  if (config.cursorColor) {
    ret.cursorColor = config.cursorColor;
  }

  if (config.cursorAccentColor) {
    ret.cursorAccentColor = config.cursorAccentColor;
  }

  if (config.cursorShape !== undefined && allowedCursorStyles.has(config.cursorShape)) {
    ret.cursorShape = config.cursorShape;
  }

  if (config.cursorBlink !== undefined && allowedCursorBlinkValues.has(config.cursorBlink)) {
    ret.cursorBlink = config.cursorBlink;
  }

  return ret;
};

const hasColorConfigChanged = (stateColors: uiState['colors'], configColors: NonNullable<UiConfig['colors']>) => {
  return !isEqual(stateColors, configColors);
};

const processColorPalette = (config: UiConfig, state: uiState): UiStatePartial => {
  const ret: UiStatePartial = {};

  if (config.colors && hasColorConfigChanged(state.colors, config.colors)) {
    ret.colors = config.colors;
  }

  return ret;
};

const processBasicColorProperties = (config: UiConfig): UiStatePartial => {
  const ret: UiStatePartial = {};

  if (config.borderColor) {
    ret.borderColor = config.borderColor;
  }

  if (config.selectionColor) {
    ret.selectionColor = config.selectionColor;
  }

  if (config.foregroundColor) {
    ret.foregroundColor = config.foregroundColor;
  }

  if (config.backgroundColor) {
    ret.backgroundColor = config.backgroundColor;
  }

  return ret;
};

const processColorConfig = (config: UiConfig, state: uiState): UiStatePartial => {
  return {
    ...processBasicColorProperties(config),
    ...processColorPalette(config, state)
  };
};

/**
 * Reports whether a configured context count can actually be applied.
 *
 * Zero and negatives would describe a renderer with no usable contexts, so
 * they are rejected alongside absent and non-integer values rather than being
 * copied into state.
 */
const isUsableContextCount = (value: number | undefined): value is number =>
  value !== undefined && Number.isInteger(value) && value > 0;

const processRendererConfig = (config: UiConfig): UiStatePartial => {
  const ret: UiStatePartial = {};

  if (config.webGLRenderer !== undefined) {
    ret.webGLRenderer = config.webGLRenderer;
  }

  const maxContexts = config.webGLRendererMaxContexts;
  if (isUsableContextCount(maxContexts)) {
    ret.webGLRendererMaxContexts = maxContexts;
  }

  return ret;
};

const processBellConfig = (config: UiConfig, state: uiState): UiStatePartial => {
  const ret: UiStatePartial = {};

  const bellValue = config.bell;
  if (bellValue !== undefined && allowedBells.has(bellValue)) {
    ret.bell = bellValue === 'false' ? false : bellValue;
  }

  if (config.bellSoundURL !== state.bellSoundURL) {
    ret.bellSoundURL = config.bellSoundURL || initial.bellSoundURL;
  }

  if (config.bellSound !== state.bellSound) {
    ret.bellSound = config.bellSound || initial.bellSound;
  }

  return ret;
};

const processUIControlsConfig = (config: UiConfig): UiStatePartial => {
  const ret: UiStatePartial = {};

  if (config.showHamburgerMenu !== undefined && allowedHamburgerMenuValues.has(config.showHamburgerMenu)) {
    ret.showHamburgerMenu = config.showHamburgerMenu;
  }

  if (config.showWindowControls !== undefined && allowedWindowControlsValues.has(config.showWindowControls)) {
    ret.showWindowControls = config.showWindowControls;
  }

  if (config.webLinksActivationKey !== undefined) {
    ret.webLinksActivationKey = config.webLinksActivationKey;
  }

  return ret;
};

const processQuickEditConfig = (config: UiConfig): UiStatePartial => {
  const ret: UiStatePartial = {};

  if (process.platform === 'win32' && (config.quickEdit === undefined || config.quickEdit === null)) {
    ret.quickEdit = true;
  } else if (config.quickEdit !== undefined && config.quickEdit !== null) {
    ret.quickEdit = config.quickEdit;
  }

  return ret;
};

const processMacOptionsConfig = (config: UiConfig): UiStatePartial => {
  const ret: UiStatePartial = {};

  if (config.macOptionSelectionMode) {
    ret.macOptionSelectionMode = config.macOptionSelectionMode;
  }

  return ret;
};

const processWindowsPtyConfig = (config: UiConfig): UiStatePartial => {
  const ret: UiStatePartial = {};

  if (!isWindows) {
    return ret;
  }

  const buildNumber = Math.trunc(Number(release().split('.').at(-1) || '0'));
  if (Number.isNaN(buildNumber) || buildNumber <= 0) {
    return ret;
  }

  const useConpty = isBoolean(config.useConpty) ? config.useConpty : buildNumber >= 18_309;
  ret.windowsPty = {
    backend: useConpty ? 'conpty' : 'winpty',
    buildNumber
  };

  return ret;
};

const processPlatformSpecificConfig = (config: UiConfig): UiStatePartial => {
  return {
    ...processQuickEditConfig(config),
    ...processMacOptionsConfig(config),
    ...processWindowsPtyConfig(config)
  };
};

const processScrollAndPaddingConfig = (config: UiConfig): UiStatePartial => {
  const ret: UiStatePartial = {};

  if (isNumber(config.scrollback)) {
    ret.scrollback = config.scrollback;
  }

  if (config.padding !== undefined && config.padding !== null) {
    ret.padding = config.padding;
  }

  return ret;
};

const processInputBehaviourConfig = (config: UiConfig): UiStatePartial => {
  const ret: UiStatePartial = {};

  if (config.copyOnSelect !== undefined && config.copyOnSelect !== null) {
    ret.copyOnSelect = config.copyOnSelect;
  }

  if (config.modifierKeys) {
    ret.modifierKeys = config.modifierKeys;
  }

  return ret;
};

const processAccessibilityConfig = (config: UiConfig): UiStatePartial => {
  const ret: UiStatePartial = {};

  if (config.disableLigatures !== undefined) {
    ret.disableLigatures = config.disableLigatures;
  }

  if (config.screenReaderMode !== undefined) {
    ret.screenReaderMode = config.screenReaderMode;
  }

  if (config.imageSupport !== undefined) {
    ret.imageSupport = config.imageSupport;
  }

  return ret;
};

const processTerminalBehaviourConfig = (config: UiConfig): UiStatePartial => {
  return {
    ...processScrollAndPaddingConfig(config),
    ...processInputBehaviourConfig(config),
    ...processAccessibilityConfig(config)
  };
};

const processStyleConfig = (config: UiConfig): UiStatePartial => {
  const ret: UiStatePartial = {};

  if (config.css || config.css === '') {
    ret.css = config.css;
  }

  if (config.termCSS !== undefined && config.termCSS !== null) {
    ret.termCSS = config.termCSS;
  }

  return ret;
};

const processProfileConfig = (config: UiConfig): UiStatePartial => {
  const ret: UiStatePartial = {};

  if (config.defaultProfile !== undefined) {
    ret.defaultProfile = config.defaultProfile;
  }

  if (config.profiles !== undefined) {
    ret.profiles = config.profiles;
  }

  return ret;
};

const mergeConfigIntoState = (config: UiConfig, state: uiState, now: number): UiStatePartial => {
  return {
    ...applyFontConfig(config, state),
    ...processCursorConfig(config),
    ...processColorConfig(config, state),
    ...processRendererConfig(config),
    ...processBellConfig(config, state),
    ...processUIControlsConfig(config),
    ...processPlatformSpecificConfig(config),
    ...processTerminalBehaviourConfig(config),
    ...processStyleConfig(config),
    ...processProfileConfig(config),
    _lastUpdate: now
  };
};

type SessionAddAction = Readonly<{
  type: typeof SESSION_ADD;
  uid: string;
  now: number;
}>;

type SessionResizeAction = Readonly<{
  type: typeof SESSION_RESIZE;
  rows: number;
  cols: number;
  now: number;
  isStandaloneTerm: boolean;
}>;

type SessionPtyExitAction = Readonly<{
  type: typeof SESSION_PTY_EXIT;
  uid: string;
}>;

type SessionSetActiveAction = Readonly<{
  type: typeof SESSION_SET_ACTIVE;
  uid: string;
}>;

type SessionPtyDataAction = Readonly<{
  type: typeof SESSION_PTY_DATA;
  uid: string;
  now: number;
}>;

type SessionSetCwdAction = Readonly<{
  type: typeof SESSION_SET_CWD;
  cwd: string;
}>;

type UIFontSizeSetAction = Readonly<{
  type: typeof UI_FONT_SIZE_SET;
  value: uiState['fontSizeOverride'];
}>;

type UIFontSizeResetAction = Readonly<{
  type: typeof UI_FONT_SIZE_RESET;
}>;

type UIFontSmoothingSetAction = Readonly<{
  type: typeof UI_FONT_SMOOTHING_SET;
  fontSmoothing: uiState['fontSmoothingOverride'];
}>;

type UIWindowMaximizeAction = Readonly<{
  type: typeof UI_WINDOW_MAXIMIZE;
}>;

type UIWindowUnmaximizeAction = Readonly<{
  type: typeof UI_WINDOW_UNMAXIMIZE;
}>;

type UIWindowGeometryChangedAction = Readonly<{
  type: typeof UI_WINDOW_GEOMETRY_CHANGED;
  isMaximized: boolean;
}>;

type UIEnterFullscreenAction = Readonly<{
  type: typeof UI_ENTER_FULLSCREEN;
}>;

type UILeaveFullscreenAction = Readonly<{
  type: typeof UI_LEAVE_FULLSCREEN;
}>;

type UIDisplayAction =
  | UIFontSizeSetAction
  | UIFontSizeResetAction
  | UIFontSmoothingSetAction
  | UIWindowMaximizeAction
  | UIWindowUnmaximizeAction
  | UIWindowGeometryChangedAction
  | UIEnterFullscreenAction
  | UILeaveFullscreenAction;

type NotificationAction = NotificationActions | UpdateAvailableAction;

const handleConfigLoad = (state: uiState, action: ConfigActions): uiState => {
  const {config} = action;
  const now = action.now ?? Date.now();
  // unset the user font size override if the
  // font size changed from the config
  return state.merge(mergeConfigIntoState(config, state, now));
};

const handleFontActions = (state: uiState, action: UIDisplayAction): uiState => {
  switch (action.type) {
    case UI_FONT_SIZE_SET: {
      return state.set('fontSizeOverride', action.value);
    }

    case UI_FONT_SIZE_RESET: {
      return state.set('fontSizeOverride', null);
    }

    case UI_FONT_SMOOTHING_SET: {
      return state.set('fontSmoothingOverride', action.fontSmoothing);
    }

    default: {
      return state;
    }
  }
};

const handleWindowActions = (state: uiState, action: UIDisplayAction): uiState => {
  switch (action.type) {
    case UI_WINDOW_MAXIMIZE: {
      return state.set('maximized', true);
    }

    case UI_WINDOW_UNMAXIMIZE: {
      return state.set('maximized', false);
    }

    case UI_WINDOW_GEOMETRY_CHANGED: {
      return state.maximized === action.isMaximized ? state : state.set('maximized', action.isMaximized);
    }

    default: {
      return state;
    }
  }
};

const handleFullscreenActions = (state: uiState, action: UIDisplayAction): uiState => {
  switch (action.type) {
    case UI_ENTER_FULLSCREEN: {
      return state.set('fullScreen', true);
    }

    case UI_LEAVE_FULLSCREEN: {
      return state.set('fullScreen', false);
    }

    default: {
      return state;
    }
  }
};

const handleUIActions = (state: uiState, action: UIDisplayAction): uiState => {
  const fontResult = handleFontActions(state, action);
  if (fontResult !== state) {
    return fontResult;
  }

  const windowResult = handleWindowActions(state, action);
  if (windowResult !== state) {
    return windowResult;
  }

  return handleFullscreenActions(state, action);
};

const handleNotifications = (state: uiState, action: NotificationAction): uiState => {
  switch (action.type) {
    case NOTIFICATION_DISMISS: {
      if (!isNotificationId(action.id)) {
        return state;
      }
      return state.merge(
        {
          notifications: {
            [action.id]: false
          }
        },
        {deep: true}
      );
    }

    case NOTIFICATION_MESSAGE: {
      return state.merge({
        messageText: action.text,
        messageURL: action.url,
        messageDismissable: action.dismissable === true
      });
    }

    case UPDATE_AVAILABLE: {
      return state.merge({
        updateVersion: action.version,
        updateNotes: action.notes || '',
        updateReleaseUrl: action.releaseUrl,
        updateCanInstall: !!action.canInstall
      });
    }

    default: {
      return state;
    }
  }
};

const isNotificationId = (value: string): value is keyof uiState['notifications'] =>
  Object.hasOwn(initial.notifications, value);

const handleSessionResize = (state: uiState, action: SessionResizeAction): uiState => {
  // only care about the sizes
  // of standalone terms (i.e. not splits):
  if (!action.isStandaloneTerm) {
    return state;
  }

  return state.merge({
    rows: action.rows,
    cols: action.cols,
    resizeAt: action.now
  });
};

const handleSessionPtyExit = (state: uiState, action: SessionPtyExitAction): uiState => {
  return state
    .updateIn(['openAt'], (times: ImmutableType<Record<string, number>>) => {
      const times_ = times.asMutable();
      delete times_[action.uid];
      return times_;
    })
    .updateIn(['activityMarkers'], (markers: ImmutableType<Record<string, boolean>>) => {
      const markers_ = markers.asMutable();
      delete markers_[action.uid];
      return markers_;
    });
};

type ActiveMergeProperty = 'openAt' | 'activityMarkers';
type ActiveMergeValueMap = {
  openAt: number;
  activityMarkers: boolean;
};

const setActiveUidAndMerge = <K extends ActiveMergeProperty>(
  state: uiState,
  uid: string,
  propertyName: K,
  propertyValue: ActiveMergeValueMap[K]
): uiState => {
  return state.merge(
    {
      activeUid: uid,
      [propertyName]: {
        [uid]: propertyValue
      }
    },
    {deep: true}
  );
};

const shouldIgnoreActivityMarker = (state: uiState, action: SessionPtyDataAction): boolean => {
  // ignore activity markers for current tab
  if (action.uid === state.activeUid) {
    return true;
  }

  const openAt = state.openAt[action.uid];
  if (openAt === undefined) {
    return true;
  }

  // if first data events after open, ignore
  if (action.now - openAt < 1000) {
    return true;
  }

  // ignore activity markers that are within
  // proximity of a resize event, since we
  // expect to get data packets from the resize
  // of the ptys as a result
  if (state.resizeAt && action.now - state.resizeAt <= 1000) {
    return true;
  }

  return false;
};

const handleSessionPtyData = (state: uiState, action: SessionPtyDataAction): uiState => {
  if (shouldIgnoreActivityMarker(state, action)) {
    return state;
  }

  return state.merge(
    {
      activityMarkers: {
        [action.uid]: true
      }
    },
    {deep: true}
  );
};

const updateConfigNotifications = (prev: uiState, next: uiState, actionType: string): uiState => {
  let result = next;

  if (
    actionType !== CONFIG_LOAD &&
    (result.fontSize !== prev.fontSize || result.fontSizeOverride !== prev.fontSizeOverride)
  ) {
    result = result.merge({notifications: {font: true}}, {deep: true});
  }

  if (prev.cols !== null && prev.rows !== null && (prev.rows !== result.rows || prev.cols !== result.cols)) {
    result = result.merge({notifications: {resize: true}}, {deep: true});
  }

  return result;
};

const updateStateNotifications = (prev: uiState, next: uiState): uiState => {
  let result = next;

  if (prev.messageText !== result.messageText || prev.messageURL !== result.messageURL) {
    result = result.merge({notifications: {message: true}}, {deep: true});
  }

  if (prev.updateVersion !== result.updateVersion) {
    result = result.merge({notifications: {updates: true}}, {deep: true});
  }

  return result;
};

const updateNotifications = (prev: uiState, next: uiState, actionType: string): uiState => {
  const configNotifications = updateConfigNotifications(prev, next, actionType);
  return updateStateNotifications(prev, configNotifications);
};

const handleSessionAdd = (state: uiState, action: SessionAddAction): uiState => {
  return setActiveUidAndMerge(state, action.uid, 'openAt', action.now);
};

const handleSessionSetActive = (state: uiState, action: SessionSetActiveAction): uiState => {
  return setActiveUidAndMerge(state, action.uid, 'activityMarkers', false);
};

const handleSessionSetCwd = (state: uiState, action: SessionSetCwdAction): uiState => {
  return state.set('cwd', action.cwd);
};

const reducer: IUiReducer = (state = initial, action) => {
  let state_ = state;
  switch (action.type) {
    case CONFIG_LOAD:
    case CONFIG_RELOAD: {
      state_ = handleConfigLoad(state, action);
      break;
    }

    case SESSION_ADD: {
      state_ = handleSessionAdd(state, action);
      break;
    }

    case SESSION_RESIZE: {
      state_ = handleSessionResize(state, action);
      break;
    }

    case SESSION_PTY_EXIT: {
      state_ = handleSessionPtyExit(state, action);
      break;
    }

    case SESSION_SET_ACTIVE: {
      state_ = handleSessionSetActive(state, action);
      break;
    }

    case SESSION_PTY_DATA: {
      state_ = handleSessionPtyData(state, action);
      break;
    }

    case SESSION_SET_CWD: {
      state_ = handleSessionSetCwd(state, action);
      break;
    }

    case UI_FONT_SIZE_SET:
    case UI_FONT_SIZE_RESET:
    case UI_FONT_SMOOTHING_SET:
    case UI_WINDOW_MAXIMIZE:
    case UI_WINDOW_UNMAXIMIZE:
    case UI_WINDOW_GEOMETRY_CHANGED:
    case UI_ENTER_FULLSCREEN:
    case UI_LEAVE_FULLSCREEN: {
      state_ = handleUIActions(state, action);
      break;
    }

    case NOTIFICATION_DISMISS:
    case NOTIFICATION_MESSAGE:
    case UPDATE_AVAILABLE: {
      state_ = handleNotifications(state, action);
      break;
    }
  }

  state_ = updateNotifications(state, state_, action.type);

  return state_;
};

export default decorateUIReducer(reducer);
