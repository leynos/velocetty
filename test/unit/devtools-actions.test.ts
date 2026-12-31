/** @file Check the DevTools action filter with split synthetic clipboard output. */
import {expect, test} from 'bun:test';
import {SESSION_ADD_DATA, SESSION_PTY_DATA} from '@shared/constants/sessions';
import {includeDevToolsAction} from '../../lib/store/devtools-actions';

test('no part of a remote write enters either output action history', () => {
  const output = 'ordinary text\x1B]52;c;Zml4dHVyZQ==\x07';
  for (let boundary = 1; boundary < output.length; boundary++) {
    const fragments = [output.slice(0, boundary), output.slice(boundary)];
    const actions = fragments.flatMap((data) => [SESSION_ADD_DATA, SESSION_PTY_DATA].map((type) => ({type, data})));
    expect(actions.filter((action) => includeDevToolsAction({}, action))).toEqual([]);
    expect(actions.flatMap((action) => (action.type === SESSION_PTY_DATA ? [action.data] : [])).join('')).toBe(output);
  }
  expect(includeDevToolsAction({}, {type: 'SESSION_RESIZE'})).toBe(true);
});

test('the live reducer alone receives original data and replay cannot recover it', async () => {
  const {privateHistory} = await import('../../lib/store/devtools-actions');
  const {applyMiddleware, legacy_createStore: createStore} = await import('redux');
  const recorded: unknown[] = [];
  const replay: Array<() => void> = [];
  const retained: unknown[] = [];
  const store = createStore(
    (state = 0, action) => {
      if (action.type === SESSION_PTY_DATA) retained.push(action);
      return state;
    },
    privateHistory(
      applyMiddleware(() => (next) => (action) => {
        recorded.push(action);
        replay.push(() => {
          next(action);
        });
        return next(action);
      })
    )
  );
  const original = {type: SESSION_PTY_DATA, uid: 'pane', now: 1, data: 'synthetic'};
  const projection = {type: SESSION_PTY_DATA, uid: 'pane', now: 1};
  expect(store.dispatch(original)).toBe(original);
  expect(recorded).toEqual([projection]);
  expect(retained[0]).toBe(original);
  replay[0]?.();
  expect(retained[1]).toEqual(projection);
});
