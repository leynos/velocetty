/** @file Check tab activation without enumerating sessions in unrelated tabs. */
import {expect, mock, test} from 'bun:test';
import Immutable from 'seamless-immutable';
import {isFunction} from '@shared/types/guards';
import {SESSION_SET_ACTIVE} from '@shared/constants/sessions';
import type {setActiveSession} from '../../lib/actions/sessions';
import type {HyperDispatch, HyperState, ITermState, Mutable} from '../../typings/hyper';
import {registerModuleMock} from '../testUtils/mock-module';
import {createTransportMock} from '../testUtils/transport-mock';
import {activeSessionForGroup} from '../../lib/utils/term-groups';

test('only the requested own session can be activated', () => {
  const sessions = new Proxy(
    {current: 'active'},
    {
      ownKeys() {
        throw new Error('Unexpected scan of all tabs');
      }
    }
  );
  expect(activeSessionForGroup(sessions, 'current')).toBe('active');
  expect(activeSessionForGroup(sessions, 'closed')).toBeUndefined();
  expect(activeSessionForGroup(sessions, 'constructor')).toBeUndefined();
});

const isActivationThunk = (action: unknown): action is ReturnType<typeof setActiveSession> => isFunction(action);

const {transportMock} = createTransportMock();
registerModuleMock('../../lib/transport', () => ({transport: transportMock}));

test('setActiveGroup dispatches activation only for an own session', async () => {
  const {setActiveGroup} = await import('../../lib/actions/term-groups');
  const termGroups = Immutable<Mutable<ITermState>>({
    termGroups: {},
    activeRootGroup: null,
    activeSessions: {current: 'active'}
  });
  // SAFETY: setActiveGroup reads only the termGroups slice.
  const getState = () => ({termGroups}) as HyperState;
  const dispatch = mock<HyperDispatch>(() => {});

  setActiveGroup('closed')(dispatch, getState);
  setActiveGroup('constructor')(dispatch, getState);
  expect(dispatch).not.toHaveBeenCalled();

  setActiveGroup('current')(dispatch, getState);
  expect(dispatch).toHaveBeenCalledTimes(1);
  const activate = dispatch.mock.calls[0]?.[0];
  if (!isActivationThunk(activate)) throw new TypeError('Expected session activation thunk');
  const innerDispatch = mock<HyperDispatch>(() => {});
  activate(innerDispatch);
  expect(innerDispatch).toHaveBeenCalledTimes(1);
  expect(innerDispatch).toHaveBeenCalledWith({type: SESSION_SET_ACTIVE, uid: 'active'});
});
