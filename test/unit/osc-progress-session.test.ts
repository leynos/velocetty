/** @file Verify session-owned OSC progress survives split moves and clears on exit. */
import fc from 'fast-check';
import type {ProgressReport} from '@shared/types/progress';
import {summarizeProgress} from '../../lib/progress/progress-state';
import {fastCheckRunCount} from '../testUtils/fast-check-runs';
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

const transition = fc.record({
  kind: fc.constantFrom('add', 'split', 'exit', 'report', 'clear'),
  target: fc.integer({min: 0, max: 6}),
  report: fc.oneof(
    fc.integer({min: 0, max: 100}).map((value): ProgressReport => ({kind: 'normal', value})),
    fc.constantFrom<ProgressReport>({kind: 'error'}, {kind: 'paused'}, {kind: 'indeterminate'})
  )
});

type Transition = typeof transition extends fc.Arbitrary<infer T> ? T : never;

async function lifecycleModelFactory() {
  const {default: rootReducer} = await import('../../lib/reducers');
  const {addSession, setSessionProgress} = await import('../../lib/actions/sessions');
  return () => {
    const store = createStore(rootReducer, applyMiddleware(thunk));
    const live = new Map<string, ProgressReport | null>();
    const groups = new Map<string, string[]>();
    let next = 0;
    function openSession(step: Transition) {
      const target = asSessionId(String(step.target));
      const uid = asSessionId(String(next++));
      const split = step.kind === 'split' && live.has(target);
      const session = {uid, shell: '/bin/bash', pid: next, profile: asProfileId('default')};
      store.dispatch(addSession(split ? {...session, splitDirection: 'VERTICAL', activeUid: target} : session));
      live.set(uid, null);
      const root = store.getState().termGroups.activeRootGroup;
      if (!root) throw new Error('New session has no tab');
      groups.set(root, [...(groups.get(root) ?? []), uid]);
    }
    function publish(step: Transition) {
      const target = asSessionId(String(step.target));
      const report = step.kind === 'clear' ? null : step.report;
      store.dispatch(setSessionProgress(target, report));
      if (live.has(target)) live.set(target, report);
    }
    function apply(step: Transition) {
      const target = asSessionId(String(step.target));
      if (step.kind === 'add' || step.kind === 'split') {
        openSession(step);
      } else if (step.kind === 'exit') {
        if (live.delete(target)) store.dispatch({type: SESSION_USER_EXIT, uid: target});
      } else {
        publish(step);
      }
    }
    function check() {
      const state = store.getState();
      expect(Object.keys(state.sessions.sessions).toSorted()).toEqual([...live.keys()].toSorted());
      const tabs = selectTabStrip(state);
      expect(tabs).toHaveLength(groups.size);
      for (const tab of tabs) {
        const members = groups.get(tab.uid);
        if (!members) throw new Error('Unexpected tab');
        const reports = members.filter((id) => live.has(id)).map((id) => live.get(id) ?? null);
        expect(tab.progress).toEqual(summarizeProgress(reports));
      }
    }
    return {apply, check};
  };
}

test('only live sessions contribute to their tab after each transition', async () => {
  const createModel = await lifecycleModelFactory();
  fc.assert(
    fc.property(fc.array(transition, {minLength: 1, maxLength: 36}), (steps) => {
      const model = createModel();
      for (const step of steps) {
        model.apply(step);
        model.check();
      }
    }),
    {numRuns: fastCheckRunCount()}
  );
});
