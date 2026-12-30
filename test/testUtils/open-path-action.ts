/**
 * @file Dispatch production openFile actions through the reducer and effects.
 * Unit tests and the PTY probe replace only renderer IPC and desktop notifications.
 */
import {mock} from 'bun:test';
import {createOpenPermissionStore} from '../../app/open-permissions';
import {describeOpenFile} from '../../app/utils/describe-open-file';
import {applyMiddleware, legacy_createStore as createStore, type Store} from 'redux';
import {thunk} from 'redux-thunk';
import type {HyperActions, HyperState} from '../../typings/hyper';
import effects from '../../lib/utils/effects';
import {registerModuleMock} from './mock-module';
import {createTransportMock} from './transport-mock';

export const {transportMock, state, resetTransportMock} = createTransportMock();
export const notification = mock((_title: string, _body: string) => {});
export const inspectPath = mock((path: string) => describeOpenFile(path));
const grants = createOpenPermissionStore<object>();
let owner = {};

/** Begin with a new window identity. Example: resetOpenOwner() drops unused grants. */
export function resetOpenOwner() {
  owner = {};
}

/** Example: openFile(permittedPath(file)) models one desktop activation. */
export function permittedPath(path: string) {
  grants.permitOpen(owner, path);
  return path;
}

export const hasPermit = (path: string) => grants.hasOpenPermission(owner, path);

registerModuleMock('../../lib/transport/window-bridge', () => ({
  subscribeWindowChanges: () => () => {},
  bridge: () => ({
    inspectOpenPath: (path: string) => grants.inspectOpenPath(owner, path, inspectPath),
    openPermittedPath: (path: string) => grants.consumeOpenPermission(owner, path, describeOpenFile),
    onConfig: () => () => {},
    onPlugins: () => () => {}
  }),
  platform: () => process.platform,
  readWindowProfileSync: () => 'default',
  readWindowOrThrow: () => {
    throw new Error('unexpected window bootstrap');
  },
  windowPort: {},
  hasBridge: () => false
}));
registerModuleMock('../../lib/utils/ipc', () => ({ipcRenderer: {on: mock(() => {}), removeListener: mock(() => {})}}));
registerModuleMock('../../lib/transport', () => ({transport: transportMock}));
registerModuleMock('../../lib/utils/notify', () => ({default: notification}));

/** Example: createOpenStore() supplies thunk and effect handling for a real requestSession. */
export async function createOpenStore(): Promise<Store<HyperState, HyperActions>> {
  const {default: rootReducer} = await import('../../lib/reducers/index');
  return createStore(rootReducer, applyMiddleware(thunk, effects));
}

/** Example: await openThroughStore(directory) waits for the launch or refusal after stat. */
export async function openThroughStore(path: string, createRequestId?: () => string) {
  const store = await createOpenStore();
  const {openFile} = await import('../../lib/actions/ui');
  const {promise, resolve} = Promise.withResolvers<void>();
  const launched = () => resolve();
  transportMock.on('new', launched);
  notification.mockImplementation(launched);
  try {
    store.dispatch(openFile(permittedPath(path), createRequestId));
    await promise;
  } finally {
    transportMock.off('new', launched);
  }
}
