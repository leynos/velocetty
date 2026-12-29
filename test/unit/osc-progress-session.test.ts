/** @file Verify session-owned OSC progress survives split moves and clears on exit. */
import {expect, test} from 'bun:test';
import {applyMiddleware, legacy_createStore as createStore} from 'redux';
import {thunk} from 'redux-thunk';
import {SESSION_USER_EXIT} from '@shared/constants/sessions';
import {asProfileId, asSessionId} from '@shared/types/common';
import {selectTabStrip} from '../../lib/selectors/tab-strip';
import {registerModuleMock} from '../testUtils/mock-module';
import {createTransportMock} from '../testUtils/transport-mock';

const {transportMock} = createTransportMock();
registerModuleMock('../../lib/transport', () => ({transport: transportMock}));
registerModuleMock('../../lib/transport/electron-ipc-transport', () => ({transport: transportMock}));

test('a split tab summarizes live sessions and drops a disposed pane', async () => {
  const {default: rootReducer} = await import('../../lib/reducers');
  const {addSession, setSessionProgress} = await import('../../lib/actions/sessions');
  const {createProgressDispatcher} = await import('../../lib/progress/progress-dispatch');
  const store = createStore(rootReducer, applyMiddleware(thunk));
  const first = asSessionId('first');
  const second = asSessionId('second');
  store.dispatch(addSession({uid: first, shell: '/bin/bash', pid: 1, profile: asProfileId('default')}));
  store.dispatch(
    addSession({
      uid: second,
      shell: '/bin/bash',
      pid: 2,
      profile: asProfileId('default'),
      splitDirection: 'VERTICAL',
      activeUid: first
    })
  );
  expect(selectTabStrip(store.getState())).toHaveLength(1);
  createProgressDispatcher(store.dispatch)({
    uid: first,
    report: {kind: 'normal', value: 80}
  });
  store.dispatch(setSessionProgress(second, {kind: 'normal', value: 35}));
  expect(selectTabStrip(store.getState())[0]?.progress).toEqual({
    kind: 'normal',
    value: 35,
    paneCount: 2,
    reportedCount: 2
  });
  store.dispatch(setSessionProgress(second, {kind: 'error'}));
  expect(selectTabStrip(store.getState())[0]?.progress?.kind).toBe('error');
  store.dispatch(setSessionProgress(second, null));
  expect(selectTabStrip(store.getState())[0]?.progress).toEqual({
    kind: 'normal',
    value: 80,
    paneCount: 2,
    reportedCount: 1
  });
  store.dispatch({type: SESSION_USER_EXIT, uid: second});
  store.dispatch(setSessionProgress(second, {kind: 'normal', value: 90}));
  expect(store.getState().sessions.sessions[second]).toBeUndefined();
  expect(selectTabStrip(store.getState())[0]?.progress).toEqual({
    kind: 'normal',
    value: 80,
    paneCount: 1,
    reportedCount: 1
  });
  const state = store.getState();
  const before = structuredClone(state);
  selectTabStrip(state);
  expect(state).toEqual(before);
});
