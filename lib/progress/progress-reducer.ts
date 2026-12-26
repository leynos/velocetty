/** @file Add per-session progress handling to the terminal session reducer. */
import {SESSION_SET_PROGRESS} from '@shared/constants/sessions';
import type {ISessionReducer} from '../../typings/hyper';
import {sameProgress} from './progress-state';

/** Example: withProgressReducer(baseReducer) ignores reports for closed sessions. */
export function withProgressReducer(baseReducer: ISessionReducer): ISessionReducer {
  return (state, action) => {
    const nextState = baseReducer(state, action);
    if (action.type !== SESSION_SET_PROGRESS) return nextState;
    const session = nextState.sessions[action.uid];
    if (!session || sameProgress(session.progress, action.progress)) return nextState;
    return nextState.setIn(['sessions', action.uid, 'progress'], action.progress);
  };
}
