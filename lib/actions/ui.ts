/**
 * @file UI action creators: tab and pane movement, window state, and the file
 * and shell helpers the context menu uses.
 *
 * `activateTab` and `selectTabStrip` decide which surface is active, so tab
 * movement includes the settings tab while the terminal keeps its session.
 */
import type {OpenPathResult} from '@shared/ipc/bridge';
import {inspectOpenPath, openPermittedPath} from '../transport/file-transport';
import {openPath} from './open-path';
import {fileInput, queueFile} from './session-file-transport';

import type parseUrl from 'parse-url';

import {
  UI_FONT_SIZE_SET,
  UI_FONT_SIZE_INCR,
  UI_FONT_SIZE_DECR,
  UI_FONT_SIZE_RESET,
  UI_FONT_SMOOTHING_SET,
  UI_MOVE_LEFT,
  UI_MOVE_RIGHT,
  UI_MOVE_TO,
  UI_MOVE_NEXT_PANE,
  UI_MOVE_PREV_PANE,
  UI_WINDOW_GEOMETRY_CHANGED,
  UI_WINDOW_MOVE,
  UI_OPEN_FILE,
  UI_ENTER_FULLSCREEN,
  UI_LEAVE_FULLSCREEN,
  UI_OPEN_SSH_URL,
  UI_CONTEXTMENU_OPEN
} from '@shared/constants/ui';
import type {HyperState, HyperDispatch, HyperActions, ITermGroups} from '../../typings/hyper';
import notify from '../utils/notify';
import findBySession, {getTermGroup} from '../utils/term-groups';
import {transport} from '../transport';

import {requestSession, sendSessionData, setActiveSession} from './sessions';

import {SETTINGS_TAB_UID} from '../settings/tab-contracts';
import {selectTabStrip} from '../selectors/tab-strip';
import {activateTab} from './tab-strip';

export function openContextMenu(uid: string, selection: string) {
  return (dispatch: HyperDispatch, getState: () => HyperState) => {
    dispatch({
      type: UI_CONTEXTMENU_OPEN,
      uid,
      effect() {
        const state = getState();
        const show = !state.ui.quickEdit;
        if (show) {
          transport.emit('open context menu', selection);
        }
      }
    });
  };
}

function changeFontSize(type: typeof UI_FONT_SIZE_INCR | typeof UI_FONT_SIZE_DECR) {
  return (dispatch: HyperDispatch, getState: () => HyperState) => {
    dispatch({
      type,
      effect() {
        const {ui} = getState();
        const old = ui.fontSizeOverride || ui.fontSize;
        // xterm does not render reliably below 5 px. Preserve smaller configured sizes.
        const smaller = old > 5 ? old - 1 : old;
        dispatch({type: UI_FONT_SIZE_SET, value: type === UI_FONT_SIZE_INCR ? old + 1 : smaller});
      }
    });
  };
}

export const increaseFontSize = () => changeFontSize(UI_FONT_SIZE_INCR);
export const decreaseFontSize = () => changeFontSize(UI_FONT_SIZE_DECR);

export function resetFontSize(): HyperActions {
  return {
    type: UI_FONT_SIZE_RESET
  };
}

export function setFontSmoothing() {
  return (dispatch: HyperDispatch) => {
    setTimeout(() => {
      const devicePixelRatio = window.devicePixelRatio;
      const fontSmoothing = devicePixelRatio < 2 ? 'subpixel-antialiased' : 'antialiased';

      dispatch({
        type: UI_FONT_SMOOTHING_SET,
        fontSmoothing
      });
    }, 100);
  };
}

export function windowGeometryUpdated({isMaximized}: {isMaximized: boolean}): HyperActions {
  return {
    type: UI_WINDOW_GEOMETRY_CHANGED,
    isMaximized
  };
}

// Find all sessions that are below the given
// termGroup uid in the hierarchy:
const findChildSessions = (termGroups: ITermGroups, uid: string): string[] => {
  const group = getTermGroup(termGroups, uid);
  if (group.sessionUid) {
    return [uid];
  }

  const childSessions: string[] = [];
  for (const childUid of group.children) {
    childSessions.push(...findChildSessions(termGroups, childUid));
  }
  return childSessions;
};

// Get the index of the next or previous group,
// depending on the movement direction:
const getNeighbourIndex = (
  groups: string[],
  uid: string,
  type: typeof UI_MOVE_NEXT_PANE | typeof UI_MOVE_PREV_PANE
) => {
  if (type === UI_MOVE_NEXT_PANE) {
    return (groups.indexOf(uid) + 1) % groups.length;
  }

  return (groups.indexOf(uid) + groups.length - 1) % groups.length;
};

function moveToNeighbourPane(type: typeof UI_MOVE_NEXT_PANE | typeof UI_MOVE_PREV_PANE) {
  return () => (dispatch: HyperDispatch, getState: () => HyperState) => {
    dispatch({
      type,
      effect() {
        const {sessions, termGroups} = getState();
        const {uid} = findBySession(termGroups, sessions.activeUid!)!;
        const childGroups = findChildSessions(termGroups.termGroups, termGroups.activeRootGroup!);
        if (childGroups.length === 1) {
          console.log('ignoring move for single group');
        } else {
          const index = getNeighbourIndex(childGroups, uid, type);
          const nextGroupUid = childGroups[index];
          if (nextGroupUid) {
            const {sessionUid} = getTermGroup(termGroups.termGroups, nextGroupUid);
            if (sessionUid) {
              dispatch(setActiveSession(sessionUid));
            }
          }
        }
      }
    });
  };
}

export const moveToNextPane = moveToNeighbourPane(UI_MOVE_NEXT_PANE);

export const moveToPreviousPane = moveToNeighbourPane(UI_MOVE_PREV_PANE);

const getTabUids = (state: HyperState) => selectTabStrip(state).map(({uid}) => uid);

const getSurfaceUid = (state: HyperState): string | null =>
  state.settingsTab.isActive ? SETTINGS_TAB_UID : (state.termGroups.activeRootGroup ?? null);

function moveToAdjacentTab(type: typeof UI_MOVE_LEFT | typeof UI_MOVE_RIGHT) {
  return (dispatch: HyperDispatch, getState: () => HyperState) => {
    dispatch({
      type,
      effect() {
        const state = getState();
        const uid = getSurfaceUid(state);
        const tabs = getTabUids(state);
        const index = tabs.indexOf(uid ?? '');
        const next = type === UI_MOVE_LEFT ? tabs[index - 1] || tabs.at(-1) : tabs[index + 1] || tabs[0];
        if (next && next !== uid) dispatch(activateTab(next));
      }
    });
  };
}

export const moveLeft = () => moveToAdjacentTab(UI_MOVE_LEFT);
export const moveRight = () => moveToAdjacentTab(UI_MOVE_RIGHT);

const getLastTabIndex = (state: HyperState): number => getTabUids(state).length - 1;

export function moveTo(i: number | 'last') {
  return (dispatch: HyperDispatch, getState: () => HyperState) => {
    const targetIndex = i === 'last' ? getLastTabIndex(getState()) : i;
    dispatch({
      type: UI_MOVE_TO,
      index: targetIndex,
      effect() {
        const state = getState();
        const tabUids = getTabUids(state);
        const uid = getSurfaceUid(state);
        const target = tabUids[targetIndex];
        if (!target) {
          console.log('ignoring inexistent index', targetIndex);
        } else if (uid === target) {
          console.log('ignoring same uid');
        } else {
          dispatch(activateTab(target));
        }
      }
    });
  };
}

function refreshFontSmoothing(payload: {window?: unknown}) {
  return (dispatch: HyperDispatch) => {
    dispatch({
      type: UI_WINDOW_MOVE,
      ...payload,
      effect() {
        dispatch(setFontSmoothing());
      }
    });
  };
}

export function windowMove(window: unknown) {
  return refreshFontSmoothing({window});
}

export function windowGeometryChange() {
  return refreshFontSmoothing({});
}

function launchPath(
  path: string,
  kind: Parameters<typeof openPath>[1],
  dispatch: HyperDispatch,
  createRequestId: () => string
) {
  const route = openPath(path, kind);
  if (!route.ok) {
    notify('Unable to open file', 'The file name contains a control character or line separator.');
    return;
  }
  if (route.kind === 'directory') {
    dispatch(requestSession(undefined, {cwd: route.cwd}));
    return;
  }
  const requestId = createRequestId();
  const input = fileInput(route.path, route.kind);
  queueFile(
    transport,
    requestId,
    (uid) => dispatch(sendSessionData({uid, ...input})),
    () => notify('Unable to open file', 'The session ended before producing output.')
  );
  dispatch(requestSession(undefined, {requestId}));
}

function fallbackToDefaultSession(result: OpenPathResult, dispatch: HyperDispatch) {
  if (result.kind === 'described') return;
  const messages = {
    'not-permitted': 'The path was not opened by this window.',
    missing: 'The path no longer exists.',
    denied: 'The path cannot be accessed.',
    unavailable: 'The path could not be inspected.'
  } satisfies Record<Exclude<OpenPathResult['kind'], 'described'>, string>;
  notify('Unable to open path', messages[result.kind]);
  dispatch(requestSession());
}

async function inspectThenOpenPath(path: string, dispatch: HyperDispatch, createRequestId: () => string) {
  let inspection: OpenPathResult;
  try {
    inspection = await inspectOpenPath(path);
  } catch {
    fallbackToDefaultSession({kind: 'unavailable'}, dispatch);
    return;
  }
  if (inspection.kind === 'not-permitted') {
    fallbackToDefaultSession(inspection, dispatch);
    return;
  }

  let opened: OpenPathResult;
  try {
    opened = await openPermittedPath(path);
  } catch {
    fallbackToDefaultSession({kind: 'unavailable'}, dispatch);
    return;
  }
  if (opened.kind !== 'described') {
    fallbackToDefaultSession(opened, dispatch);
    return;
  }
  const kind = opened.executable ? 'executable-file' : 'regular-file';
  launchPath(path, opened.directory ? 'directory' : kind, dispatch, createRequestId);
}

/** Example: dispatch(openFile('/work')) opens an existing directory as a new session's cwd. */
export function openFile(path: string, createRequestId: () => string = () => crypto.randomUUID()) {
  return (dispatch: HyperDispatch) => {
    dispatch({
      type: UI_OPEN_FILE,
      effect() {
        void inspectThenOpenPath(path, dispatch, createRequestId);
      }
    });
  };
}

export function enterFullScreen(): HyperActions {
  return {
    type: UI_ENTER_FULLSCREEN
  };
}

export function leaveFullScreen(): HyperActions {
  return {
    type: UI_LEAVE_FULLSCREEN
  };
}

export function openSSH(parsedUrl: ReturnType<typeof parseUrl>) {
  return (dispatch: HyperDispatch) => {
    dispatch({
      type: UI_OPEN_SSH_URL,
      effect() {
        let command = `${parsedUrl.protocol} ${parsedUrl.user ? `${parsedUrl.user}@` : ''}${parsedUrl.resource}`;

        if (parsedUrl.port) command += ` -p ${parsedUrl.port}`;

        command += '\n';

        transport.once('session add', ({uid}) => {
          transport.once('session data', () => {
            dispatch(sendSessionData({uid, data: command}));
          });
        });

        dispatch(requestSession());
      }
    });
  };
}

// weave: run 'weave explain lib/actions/ui.ts' for per-hunk detail, 'weave check' to verify your resolution
