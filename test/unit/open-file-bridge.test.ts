/** @file Exercise two concurrent path opens through the real preload and main-process bridge adapters. */
import {asSessionId, type IpcCommands} from '@shared/types/common';
import {afterAll, expect, mock, test} from 'bun:test';
import {realpathSync} from 'node:fs';
import {createRequire} from 'node:module';
import type {OpenPathResult, RendererBridge} from '@shared/ipc/bridge';
import {createOpenPermissionStore} from '../../app/open-permissions';
import {createRendererDocumentRegistry} from '../../app/renderer-requests';
import type {WindowBootstrapPorts} from '../../app/window-bootstrap';
import {registerModuleMock} from '../testUtils/mock-module';
import {importFresh} from '../testUtils/import-fresh';
import {rendererEvent} from '../testUtils/renderer-event';

type InvokeResult = OpenPathResult | null | string | undefined;
type InvokeHandler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => InvokeResult | Promise<InvokeResult>;
const handlers = new Map<string, InvokeHandler>();
function registerHandle(channel: string, handler: InvokeHandler) {
  handlers.set(channel, handler);
}
const calls: Array<[string, ...unknown[]]> = [];
const sent: Array<[string, unknown]> = [];
const event = rendererEvent();
const documents = createRendererDocumentRegistry();
documents.registerRenderer(event.sender, event.sender.mainFrame.url);
let initListener: ((event: Electron.IpcRendererEvent, uid: string, profile: string) => void) | undefined;
const ipcMain: WindowBootstrapPorts['ipcMain'] = {
  handle: registerHandle,
  on: (_channel, _listener) => {}
};
const ipcRenderer = {
  invoke: async (channel: string, ...args: unknown[]) => {
    calls.push([channel, ...args]);
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`Missing main-process handler for ${channel}`);
    // SAFETY: rendererEvent provides sender and senderFrame for the main-process ownership check.
    return handler(event as Electron.IpcMainInvokeEvent, ...args);
  },
  once: (_channel: string, listener: typeof initListener) => {
    initListener = listener;
  },
  on: () => {},
  removeListener: () => {},
  send: (channel: string, payload: unknown) => sent.push([channel, payload]),
  sendSync: () => null
};
const electron = () => ({
  ipcMain,
  ipcRenderer,
  webFrame: {setZoomFactor: () => {}},
  BrowserWindow: {fromWebContents: () => null}
});
const path = '/opened-directory';
const directory: OpenPathResult = {kind: 'described', directory: true, executable: false};
const permissions = createOpenPermissionStore<Electron.WebContents>();

registerModuleMock('electron', electron);
const requireFromMain = createRequire(new URL('../../app/window-bootstrap.ts', import.meta.url));
registerModuleMock(realpathSync(requireFromMain.resolve('electron')), electron);
registerModuleMock('../../app/plugins', () => ({getDecoratedConfig: () => ({}), getDeprecatedConfig: () => ({})}));
registerModuleMock('../../app/renderer-entries', () => ({rendererEntries: () => []}));

test('two rapid open commands consume two independent permits through the named bridge methods', async () => {
  calls.length = 0;
  const bootstrap = await importFresh<typeof import('../../app/window-bootstrap')>(
    '../../app/window-bootstrap',
    'open_file_bridge_main'
  );
  const plugins = await import('../../app/plugins');
  const entries = await import('../../app/renderer-entries');
  const ports: WindowBootstrapPorts = {
    ipcMain,
    ownsDocument: documents.ownsDocument,
    profile: () => 'work',
    getDecoratedConfig: plugins.getDecoratedConfig,
    getDeprecatedConfig: plugins.getDeprecatedConfig,
    rendererEntries: entries.rendererEntries,
    release: () => 'test',
    readFile: async () => new Uint8Array(),
    inspectFile: async () => directory,
    permissions
  };
  bootstrap.registerWindowBootstrap(ports, () => {});
  const preload = await importFresh<typeof import('../../preload/bridge')>(
    '../../preload/bridge',
    'open_file_bridge_preload'
  );
  const bridge: RendererBridge = preload.createRendererBridge();
  // SAFETY: createRendererBridge ignores this event and uses the following uid/profile arguments.
  initListener?.({} as Electron.IpcRendererEvent, 'window-id', 'work');
  // @ts-expect-error The preload must also refuse untyped shell overrides at runtime.
  expect(() => bridge.events.new({shell: 'rejected'})).toThrow('Invalid renderer event');
  bridge.events.new({requestId: '00000000-0000-4000-8000-000000000001'});
  expect(sent).toEqual([['window-id', {ev: 'new', data: {requestId: '00000000-0000-4000-8000-000000000001'}}]]);
  permissions.permitOpen(event.sender, path);
  permissions.permitOpen(event.sender, path);

  const queries = await Promise.all([bridge.inspectOpenPath(path), bridge.inspectOpenPath(path)]);
  expect(queries).toEqual([directory, directory]);
  expect(permissions.hasOpenPermission(event.sender, path)).toBe(true);

  expect(await Promise.all([bridge.openPermittedPath(path), bridge.openPermittedPath(path)])).toEqual([
    directory,
    directory
  ]);
  const replay = await bridge.openPermittedPath(path);
  expect(replay).toEqual({kind: 'not-permitted'});
  const directoryGrants = [
    permissions.takeDirectory(event.sender, path),
    permissions.takeDirectory(event.sender, path),
    permissions.takeDirectory(event.sender, path)
  ];
  expect(directoryGrants).toEqual([true, true, false]);
  expect(calls).toEqual([
    ['window:inspectOpenPath', path],
    ['window:inspectOpenPath', path],
    ['window:openPermittedPath', path],
    ['window:openPermittedPath', path],
    ['window:openPermittedPath', path]
  ]);
});

afterAll(() => mock.restore());

test('every named command forwards its own channel and argument tuple', async () => {
  const {createRendererBridge} = await import('../../preload/bridge');
  const {commands} = createRendererBridge();
  const target = {scope: 'core', key: 'fontSize'} as const;
  const argumentsByName = {
    getLoadedPluginVersions: [],
    getPaths: [],
    getBasePaths: [],
    getDeprecatedConfig: [],
    getDecoratedConfig: ['work'],
    getDecoratedKeymaps: [],
    getRuntimePluginCommands: [],
    'clipboard.readFileArguments': [asSessionId('session')],
    'clipboard.readFilePaths': [],
    'clipboard.readText': [],
    'clipboard.writeText': ['copied'],
    'settings:getSnapshot': [],
    'settings:setValue': [target, 16],
    'settings:resetValue': [target]
  } satisfies {[K in keyof IpcCommands]: Parameters<IpcCommands[K]>};
  expect(Object.keys(commands).toSorted()).toEqual(Object.keys(argumentsByName).toSorted());
  // SAFETY: The exhaustive fixture above has exactly the command keys.
  for (const name of Object.keys(argumentsByName) as (keyof IpcCommands)[]) {
    const command = commands[name];
    const args = argumentsByName[name];
    const before = calls.length;
    registerHandle(name, () => null);
    await Reflect.apply(command, commands, args);
    expect(calls.slice(before)).toEqual([[name, ...args]]);
  }
});
