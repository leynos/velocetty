/** @file Session action creators for state transitions and IPC effects. */
import {asProfileId, asRendererUid, asSessionId, type Session, type SessionId} from '@shared/types/common';
import {clearInputSendTimestamps, dequeueInputSendTimestamp} from '@shared/constants/runtime-telemetry';
import {
  SESSION_ADD,
  SESSION_RESIZE,
  SESSION_REQUEST,
  SESSION_ADD_DATA,
  SESSION_PTY_DATA,
  SESSION_PTY_EXIT,
  SESSION_USER_EXIT,
  SESSION_SET_ACTIVE,
  SESSION_CLEAR_ACTIVE,
  SESSION_USER_DATA,
  SESSION_SET_XTERM_TITLE,
  SESSION_SEARCH
} from '@shared/constants/sessions';
import type {HyperState, HyperDispatch, HyperActions} from '../../typings/hyper';
import type {AddSessionDataParams, SendSessionDataParams} from '../bootstrap/renderer-bootstrap';
import {transport} from '../transport';
import findBySession from '../utils/term-groups';

/** Add a session to state and emit initial metadata. */
export function addSession({uid, shell, pid, cols = null, rows = null, splitDirection, activeUid, profile}: Session) {
  return (dispatch: HyperDispatch, getState: () => HyperState) => {
    const {sessions} = getState();
    const now = Date.now();
    dispatch({
      type: SESSION_ADD,
      uid,
      shell,
      pid,
      cols,
      rows,
      splitDirection,
      // An explicit target wins; otherwise follow whichever session the
      // renderer currently has active, which may legitimately be none.
      activeUid: activeUid ?? (sessions.activeUid ? asSessionId(sessions.activeUid) : null),
      now,
      profile
    });
  };
}

type SessionLaunch = Readonly<{cwd?: string | undefined; requestId?: string}>;

/** Request a new session and forward decorated profile context to RPC. */
export function requestSession(profile?: string, launch: SessionLaunch = {}) {
  return (dispatch: HyperDispatch, getState: () => HyperState) => {
    dispatch({
      type: SESSION_REQUEST,
      effect: () => {
        // Only an explicit OS-open directory carries a one-use grant. The main
        // process resolves inherited directories from the active session.
        const {activeUid} = getState().sessions;
        const inherited = activeUid ? {activeUid: asSessionId(activeUid)} : {};
        const source = launch.cwd === undefined ? inherited : {cwd: launch.cwd};
        const options = {...source, profile: profile ? asProfileId(profile) : undefined};
        transport.emit('new', launch.requestId ? {...options, requestId: launch.requestId} : options);
      }
    });
  };
}

/** Queue incoming PTY data and stamp it with the current timestamp. */
export function addSessionData({uid, data, outputBytes}: AddSessionDataParams) {
  return (dispatch: HyperDispatch) => {
    dispatch({
      type: SESSION_ADD_DATA,
      data,
      effect() {
        const now = Date.now();
        dispatch({
          type: SESSION_PTY_DATA,
          uid: asSessionId(uid),
          data,
          outputBytes,
          now
        });
      }
    });
  };
}

function createExitAction(type: typeof SESSION_USER_EXIT | typeof SESSION_PTY_EXIT) {
  return (uid: string) => (dispatch: HyperDispatch, getState: () => HyperState) => {
    const sessionUid = asSessionId(uid);
    return dispatch({
      type,
      uid: sessionUid,
      effect() {
        if (type === SESSION_USER_EXIT) {
          transport.emit('exit', {uid: sessionUid});
        }
        clearInputSendTimestamps(asRendererUid(uid));

        const sessions = Object.keys(getState().sessions.sessions);
        if (sessions.length === 0) {
          window.close();
        }
      }
    });
  };
}

// we want to distinguish an exit
// that's UI initiated vs pty initiated
/** Create an action creator for user-initiated session exits. */
export const userExitSession = createExitAction(SESSION_USER_EXIT);
/** Create an action creator for PTY-initiated session exits. */
export const ptyExitSession = createExitAction(SESSION_PTY_EXIT);

/** Set the active session identifier in state. */
export function setActiveSession(uid: string) {
  return (dispatch: HyperDispatch) => {
    dispatch({
      type: SESSION_SET_ACTIVE,
      uid: asSessionId(uid)
    });
  };
}

/** Clear any active session reference from state. */
export function clearActiveSession(): HyperActions {
  return {
    type: SESSION_CLEAR_ACTIVE
  };
}

/** Set the xterm title for the given session identifier. */
export function setSessionXtermTitle({uid, title}: {uid: SessionId; title: string}): HyperActions {
  return {
    type: SESSION_SET_XTERM_TITLE,
    uid,
    title
  };
}

/** Resize a session and forward dimensions to the backend PTY. */
export function resizeSession(uid: string, cols: number, rows: number) {
  return (dispatch: HyperDispatch, getState: () => HyperState) => {
    const {termGroups} = getState();
    const group = findBySession(termGroups, uid)!;
    const isStandaloneTerm = !group.parentUid && group.children.length === 0;
    const now = Date.now();
    const sessionUid = asSessionId(uid);
    dispatch({
      type: SESSION_RESIZE,
      uid: sessionUid,
      cols,
      rows,
      isStandaloneTerm,
      now,
      effect() {
        transport.emit('resize', {uid: sessionUid, cols, rows});
      }
    });
  };
}

/** Open the session search overlay for the target or active session. */
export function openSearch(uid?: string) {
  return (dispatch: HyperDispatch, getState: () => HyperState) => {
    const targetUid = uid || getState().sessions.activeUid!;
    dispatch({
      type: SESSION_SEARCH,
      uid: asSessionId(targetUid),
      value: true
    });
  };
}

/** Close the session search overlay or release key handling when inactive. */
export function closeSearch(uid?: string, keyEvent?: any) {
  return (dispatch: HyperDispatch, getState: () => HyperState) => {
    const targetUid = uid || getState().sessions.activeUid!;
    if (getState().sessions.sessions[targetUid]?.search) {
      dispatch({
        type: SESSION_SEARCH,
        uid: asSessionId(targetUid),
        value: false
      });
    } else {
      if (keyEvent) {
        keyEvent.catched = false;
      }
    }
  };
}

/** Send session input data to RPC with optional shell escaping. */
export function sendSessionData({uid, data, escaped}: SendSessionDataParams) {
  return (dispatch: HyperDispatch, getState: () => HyperState) => {
    dispatch({
      type: SESSION_USER_DATA,
      data,
      effect() {
        // If no uid is passed, data is sent to the active session.
        const targetUid = uid || getState().sessions.activeUid;
        const inputSentAtMs = targetUid ? dequeueInputSendTimestamp(asRendererUid(targetUid)) : undefined;

        transport.emit('data', {uid: targetUid ? asSessionId(targetUid) : null, data, escaped, inputSentAtMs});
      }
    });
  };
}
