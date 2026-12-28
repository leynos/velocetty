/**
 * @file Drive the main-process window handlers through a recording Electron adapter.
 * Registered document identity and one-use open permissions remain production code.
 */
import {afterAll, beforeAll, expect, mock, test} from 'bun:test';
import {realpathSync} from 'node:fs';
import {createRequire} from 'node:module';
import {release} from 'node:os';
import {registerModuleMock} from '../testUtils/mock-module';
import {rendererEvent} from '../testUtils/renderer-event';
import {rendererRequests} from '../../app/renderer-requests';

type Event = Electron.IpcMainEvent;
type Handler = (
  event: Event,
  ...args: unknown[]
) => undefined | Promise<string | {directory: boolean; executable: boolean} | null>;
const handlers = new Map<string, Handler>();
const register = (name: string, handler: Handler) => handlers.set(name, handler);
const ipcMain = {handle: register, on: register};
const electron = () => ({ipcMain, BrowserWindow: {fromWebContents: () => ({profileName: 'work'})}});
const file = import.meta.path;
let permitOpen: typeof import('../../app/window-bootstrap').permitOpen;
let bell = file;
const warnings: string[][] = [];

beforeAll(async () => {
  const resolve = createRequire(new URL('../../app/window-bootstrap.ts', import.meta.url));
  registerModuleMock('electron', electron);
  registerModuleMock(realpathSync(resolve.resolve('electron')), electron);
  registerModuleMock('../../app/plugins', () => ({
    getDecoratedConfig: () => ({bellSoundURL: bell}),
    getDeprecatedConfig: () => ({})
  }));
  registerModuleMock('../../app/renderer-entries', () => ({rendererEntries: () => []}));
  const bootstrap = await import('../../app/window-bootstrap');
  permitOpen = bootstrap.permitOpen;
  bootstrap.registerWindowBootstrap((channel, category) => warnings.push([channel, category]));
});
afterAll(() => mock.restore());

function call(channel: string, event: Event, ...args: unknown[]) {
  const handler = handlers.get(channel);
  if (!handler) throw new Error('Missing IPC handler');
  return handler(event, ...args);
}
function bootstrap(event: Event, ...args: unknown[]) {
  void call('window:bootstrap', event, ...args);
  return event.returnValue;
}
function foreign() {
  const event = rendererEvent();
  Object.assign(event.sender.mainFrame, {url: 'file:///another.html'});
  return event;
}

test.serial('bootstrap requires the registered top frame and no arguments', () => {
  const event = rendererEvent();
  expect(bootstrap(foreign())).toBeNull();
  expect(bootstrap({...event, senderFrame: rendererEvent().senderFrame})).toBeNull();
  expect(bootstrap(event, null)).toBeNull();
  expect(bootstrap(event)).toEqual({
    name: 'work',
    release: release(),
    config: {bellSoundURL: bell},
    entries: [],
    deprecated: {}
  });
});

test.serial('only the owning document can read its configured bell', async () => {
  warnings.length = 0;
  expect(await call('window:bell', foreign())).toBeNull();
  expect(await call('window:bell', rendererEvent(), file)).toBeNull();
  expect(await call('window:bell', rendererEvent())).toBe(Buffer.from(await Bun.file(file).bytes()).toString('base64'));
  bell = file + '.missing';
  try {
    expect(await call('window:bell', rendererEvent())).toBeNull();
  } finally {
    bell = file;
    expect(warnings).toEqual([
      ['window:bell', 'unregistered-document'],
      ['window:bell', 'invalid-arguments'],
      ['window:bell', 'ENOENT']
    ]);
  }
});

test.serial('the same document can inspect the permitted file exactly once', async () => {
  const event = rendererEvent();
  const inspect = (...args: unknown[]) => call('window:openFile', event, ...args);
  const beforePermission = await inspect(file);
  expect(beforePermission).toBeNull();
  permitOpen(event.sender, file);
  expect(await call('window:openFile', rendererEvent(), file)).toBeNull();
  expect(await call('window:openFile', {...event, senderFrame: null}, file)).toBeNull();
  expect(await inspect(file, 'extra')).toBeNull();
  expect(await inspect(file + '.other')).toBeNull();
  expect(await inspect(file)).toEqual({directory: false, executable: process.platform === 'win32'});
  const repeated = await inspect(file);
  expect(repeated).toBeNull();
});

test.serial('the request wrapper refuses foreign documents before invoking the handler', async () => {
  const inputs: string[] = [];
  const {ipcMain: ipc} = await import('electron');
  warnings.length = 0;
  rendererRequests(ipc, (channel, category) => warnings.push([channel, category])).handle(
    'clipboard.writeText',
    (_event, text) => {
      inputs.push(text);
    }
  );
  expect(() => call('clipboard.writeText', foreign(), 'rejected')).toThrow('Unrecognized renderer');
  expect(() => call('clipboard.writeText', rendererEvent(), false)).toThrow('Invalid command arguments');
  expect(warnings).toEqual([
    ['clipboard.writeText', 'unregistered-document'],
    ['clipboard.writeText', 'invalid-arguments']
  ]);
  expect(inputs).toEqual([]);
  await call('clipboard.writeText', rendererEvent(), 'accepted');
  expect(inputs).toEqual(['accepted']);
});

test.serial('overlapping opens retain separate permissions for repeated and distinct paths', async () => {
  const event = rendererEvent();
  const directory = import.meta.dir;
  const inspect = (path: string) => call('window:openFile', event, path);
  for (const path of [file, directory, file]) permitOpen(event.sender, path);
  const results = [await inspect(file), await inspect(directory), await inspect(file)];
  const regular = {directory: false, executable: process.platform === 'win32'};
  expect(results).toEqual([regular, {directory: true, executable: false}, regular]);
  expect(await Promise.all([inspect(directory), inspect(file)])).toEqual([null, null]);
});
