/**
 * @file Keep terminal output out of the development action history.
 * The store passes this predicate to Redux DevTools. Middleware and xterm
 * still receive the original actions, including the byte accounting fields.
 */
import {SESSION_ADD_DATA, SESSION_PTY_DATA} from '@shared/constants/sessions';
import type {Action, StoreEnhancer} from 'redux';

/** Example: omit every fragment even if the OSC header was in another write. */
export function includeDevToolsAction(_state: unknown, action: Action): boolean {
  return action.type !== SESSION_ADD_DATA && action.type !== SESSION_PTY_DATA;
}

/** Example: a PTY update reaches the recorder with just its session and time. */
function historyAction(action: Action): Action {
  if (action.type === SESSION_ADD_DATA) return {type: action.type};
  if (action.type !== SESSION_PTY_DATA) return action;
  if (!('uid' in action) || !('now' in action)) return {type: action.type};
  const metadata = {type: action.type, uid: action.uid, now: action.now};
  return metadata;
}

/**
 * Keep the original action only for synchronous reduction. A display predicate
 * cannot protect the lifted history, and a replay must never recover the bytes.
 * Example: privateHistory(instrument) wraps just the DevTools enhancer.
 */
export function privateHistory(instrument: StoreEnhancer): StoreEnhancer {
  return (create) => (reduce, initial) => {
    const originals = new WeakMap<Action, Parameters<typeof reduce>[1]>();
    const liveReducer: typeof reduce = (state, action) => reduce(state, originals.get(action) ?? action);
    const store = instrument(create)(liveReducer, initial);
    const dispatch: typeof store.dispatch = (action) => {
      const record = historyAction(action);
      if (record === action) return store.dispatch(action);
      originals.set(record, action);
      try {
        // SAFETY: only the recorder sees the projection. The reducer receives the original.
        store.dispatch(record as typeof action);
        return action;
      } finally {
        originals.delete(record);
      }
    };
    return {...store, dispatch};
  };
}
