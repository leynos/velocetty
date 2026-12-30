/** @file Model and reducer tests for root-tab reordering by stable UID. */
import {beforeAll, expect, test} from 'bun:test';
import {applyMiddleware, legacy_createStore as createStore} from 'redux';
import {thunk} from 'redux-thunk';

import {TERM_GROUP_EXIT, TERM_GROUP_REORDER} from '@shared/constants/term-groups';
import {asProfileId, asSessionId, asTermGroupId} from '@shared/types/common';
import {moveTabUid, type TabMovePosition} from '@shared/tabs/reorder';

import type {HyperState} from '../../typings/hyper';
import {registerModuleMock} from '../testUtils/mock-module';
import {createTransportMock} from '../testUtils/transport-mock';

const {transportMock} = createTransportMock();
registerModuleMock('../../lib/transport', () => ({transport: transportMock}));
registerModuleMock('../../lib/transport/electron-ipc-transport', () => ({transport: transportMock}));

let rootReducer: typeof import('../../lib/reducers').default;
let addSession: typeof import('../../lib/actions/sessions').addSession;
let setActiveSession: typeof import('../../lib/actions/sessions').setActiveSession;
let openSettingsTab: typeof import('../../lib/actions/tab-strip').openSettingsTab;
let selectTabStrip: typeof import('../../lib/selectors/tab-strip').selectTabStrip;
let effects: typeof import('../../lib/utils/effects').default;

beforeAll(async () => {
  ({default: rootReducer} = await import('../../lib/reducers'));
  ({addSession, setActiveSession} = await import('../../lib/actions/sessions'));
  ({openSettingsTab} = await import('../../lib/actions/tab-strip'));
  ({selectTabStrip} = await import('../../lib/selectors/tab-strip'));
  ({default: effects} = await import('../../lib/utils/effects'));
});

const add = (store: ReturnType<typeof makeStore>, uid: string, splitUid?: string) => {
  const base = {uid: asSessionId(uid), shell: '/bin/bash', pid: 1, profile: asProfileId('default')};
  const options = splitUid ? {...base, splitDirection: 'VERTICAL' as const, activeUid: asSessionId(splitUid)} : base;
  store.dispatch(addSession(options));
};

const makeStore = () => createStore(rootReducer, applyMiddleware(thunk, effects));

const terminalUids = (state: HyperState) =>
  selectTabStrip(state)
    .filter((tab) => tab.tabType === 'terminal')
    .map((tab) => tab.uid);

test('all valid moves are permutations and preserve every other relative order', () => {
  for (let size = 1; size <= 5; size += 1) {
    const order = Array.from({length: size}, (_, index) => `root-${index}`);
    const moves = order.flatMap((source) =>
      order.flatMap((target) => (['before', 'after'] as const).map((position) => ({source, target, position})))
    );
    for (const {source, target, position} of moves) {
      const moved = moveTabUid(order, source, target, position);
      if (source === target) expect(moved).toEqual(order);
      else expect(moved.indexOf(source) - moved.indexOf(target)).toBe(position === 'before' ? -1 : 1);
      expect(moved.toSorted()).toEqual(order.toSorted());
      expect(moved.filter((uid) => uid !== source)).toEqual(order.filter((uid) => uid !== source));
    }
  }
});

test('first, last, adjacent, unchanged, missing, and single-tab moves', () => {
  const cases: Array<[string[], string, string, TabMovePosition, string[]]> = [
    [['a', 'b', 'c'], 'c', 'a', 'before', ['c', 'a', 'b']],
    [['a', 'b', 'c'], 'a', 'c', 'after', ['b', 'c', 'a']],
    [['a', 'b', 'c'], 'a', 'b', 'after', ['b', 'a', 'c']],
    [['a', 'b', 'c'], 'b', 'c', 'before', ['a', 'b', 'c']],
    [['a', 'b', 'c'], 'b', 'b', 'after', ['a', 'b', 'c']],
    [['a', 'b', 'c'], 'missing', 'a', 'before', ['a', 'b', 'c']],
    [['a', 'b', 'c'], 'a', 'missing', 'after', ['a', 'b', 'c']],
    [['a'], 'a', 'a', 'before', ['a']]
  ];
  for (const [order, source, target, position, expected] of cases) {
    const moved = moveTabUid(order, source, target, position);
    expect(moved).toEqual(expected);
    if (expected.join(',') === order.join(',')) expect(moved).toBe(order);
  }
});

test('moving C before A changes every navigation order but preserves B split state', () => {
  const store = makeStore();
  add(store, 'a');
  add(store, 'b');
  add(store, 'c');
  const [a, b, c] = terminalUids(store.getState());
  store.dispatch(setActiveSession('b'));
  add(store, 'b-split', 'b');
  store.dispatch(openSettingsTab());
  store.dispatch(setActiveSession('b'));
  const before = store.getState();
  const activeBefore = before.termGroups.activeRootGroup;
  const splitGroupBefore = before.termGroups.termGroups[b];

  store.dispatch({
    type: TERM_GROUP_REORDER,
    sourceUid: asTermGroupId(c),
    targetUid: asTermGroupId(a),
    position: 'before'
  });
  const after = store.getState();
  expect(terminalUids(after)).toEqual([c, a, b]);
  expect(selectTabStrip(after).at(-1)?.tabType).toBe('settings');
  expect(after.termGroups.activeRootGroup).toBe(activeBefore);
  expect(after.termGroups.termGroups[b]).toBe(splitGroupBefore);
  expect(after.sessions).toBe(before.sessions);
  expect(after.ui).toBe(before.ui);
  expect(after.termGroups.activeSessions).toBe(before.termGroups.activeSessions);

  store.dispatch({
    type: TERM_GROUP_REORDER,
    sourceUid: asTermGroupId('missing'),
    targetUid: asTermGroupId(a),
    position: 'before'
  });
  expect(store.getState()).toBe(after);
});

for (const active of ['c-split', 'a']) {
  test(`promoting the last pane retains the moved root position with ${active} active`, () => {
    const store = makeStore();
    for (const uid of ['a', 'b', 'c']) add(store, uid);
    const [a, b, c] = terminalUids(store.getState());
    add(store, 'c-split', 'c');
    store.dispatch(setActiveSession(active));
    const before = store.getState().termGroups.termGroups[c];
    if (!before) throw new Error('Missing split root');
    const [closed, survivor] = active === 'a' ? before.children.toReversed() : before.children;
    store.dispatch({
      type: TERM_GROUP_REORDER,
      sourceUid: asTermGroupId(c),
      targetUid: asTermGroupId(a),
      position: 'before'
    });
    expect(terminalUids(store.getState())).toEqual([c, a, b]);
    store.dispatch({type: TERM_GROUP_EXIT, uid: asTermGroupId(closed)});
    const after = store.getState();
    expect(terminalUids(after)).toEqual([survivor, a, b]);
    expect(after.termGroups.activeRootGroup).toBe(active === 'a' ? a : survivor);
    expect(after.termGroups.activeSessions[survivor]).toBe(active === 'a' ? 'c' : 'c-split');
  });
}
