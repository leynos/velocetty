/** @file Verify the development store strips PTY data before instrumentation can retain or export it.
 * Exercise the store with the devtools-actions.ts projection enabled.
 */
import {expect, test} from 'bun:test';
import {applyMiddleware, type Middleware} from 'redux';
import {SESSION_ADD_DATA, SESSION_PTY_DATA} from '@shared/constants/sessions';
import {includeDevToolsAction} from '../../lib/store/devtools-actions';
import {registerModuleMock} from '../testUtils/mock-module';
import {createTransportMock} from '../testUtils/transport-mock';
import {fixture} from '../testUtils/plugin-output-fixture';

const {transportMock} = createTransportMock();
registerModuleMock('../../lib/transport', () => ({transport: transportMock}));
registerModuleMock('../../lib/transport/electron-ipc-transport', () => ({transport: transportMock}));

test('even a recorder ignoring the display predicate receives no output or effect closure', async () => {
  const {default: configure} = await import('../../lib/store/configure-store.dev');
  const {outputs, writes} = fixture();
  const retained: unknown[] = [];
  const record: Middleware = () => (next) => (action) => {
    retained.push(action);
    return next(action);
  };
  const store = configure(
    {outputs, acknowledge: () => {}, diagnostics: {rejectOutputOffset: () => {}, reportPluginFailure: () => {}}},
    (options) => {
      expect(options?.predicate).toBe(includeDevToolsAction);
      return applyMiddleware(record);
    }
  );
  const fragments = ['\x1B]5', '2;c;Zml4', 'dHVyZQ==\x07'];
  for (const data of fragments) {
    store.dispatch({
      type: SESSION_ADD_DATA,
      data,
      effect: () => store.dispatch({type: SESSION_PTY_DATA, uid: 'session', data, now: 42})
    });
  }
  expect(writes.map((write) => write.data)).toEqual(fragments);
  const metadata = fragments.flatMap(() => [
    {type: SESSION_ADD_DATA},
    {type: SESSION_PTY_DATA, uid: 'session', now: 42}
  ]);
  expect(retained).toEqual(metadata);
  expect(JSON.stringify(retained)).toBe(JSON.stringify(metadata));
});
