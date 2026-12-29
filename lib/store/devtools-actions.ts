/**
 * @file Keep terminal output out of the development action history.
 * The store passes this predicate to Redux DevTools. Middleware and xterm
 * still receive the original actions, including the byte accounting fields.
 */
import {SESSION_ADD_DATA, SESSION_PTY_DATA} from '@shared/constants/sessions';
import {isAction, type Action, type Middleware} from 'redux';

/** Example: omit every fragment even if the OSC header was in another write. */
export function includeDevToolsAction(_state: unknown, action: Action): boolean {
  return action.type !== SESSION_ADD_DATA && action.type !== SESSION_PTY_DATA;
}

/**
 * Strip output before the DevTools enhancer can retain a lifted action.
 * A display predicate alone cannot protect raw history or exported actions.
 * Example: a PTY update reaches the activity reducer with just uid and now.
 */
export const stripOutputForHistory: Middleware = () => (next) => (action) => {
  if (!isAction(action)) return next(action);
  if (action.type === SESSION_ADD_DATA) return next({type: action.type});
  if (action.type !== SESSION_PTY_DATA) return next(action);
  if (!('uid' in action) || !('now' in action)) return next({type: action.type});
  return next({type: action.type, uid: action.uid, now: action.now});
};
