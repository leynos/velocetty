/**
 * @file Keep terminal output out of the development action history.
 * The store passes this predicate to Redux DevTools. Middleware and xterm
 * still receive the original actions, including the byte accounting fields.
 */
import {SESSION_ADD_DATA, SESSION_PTY_DATA} from '@shared/constants/sessions';
import type {Action} from 'redux';

/** Example: omit every fragment even if the OSC header was in another write. */
export function includeDevToolsAction(_state: unknown, action: Action): boolean {
  return action.type !== SESSION_ADD_DATA && action.type !== SESSION_PTY_DATA;
}
