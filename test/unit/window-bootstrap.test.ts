/**
 * @file Drive document-scoped window handlers through an injected Electron adapter.
 * Queries remain read-only; explicit open commands consume one operating-system
 * event permit and may create one directory launch grant.
 */
import {afterAll, beforeAll, expect, mock, test} from 'bun:test';
import {realpathSync} from 'node:fs';
import {createRequire} from 'node:module';
import {release} from 'node:os';
import type {OpenPathResult} from '@shared/ipc/bridge';
import {createOpenPermissionStore} from '../../app/open-permissions';
import {createRendererDocumentRegistry, rendererRequests} from '../../app/renderer-requests';
import type {WindowBootstrapPorts} from '../../app/window-bootstrap';
import {registerModuleMock} from '../testUtils/mock-module';
import {rendererEvent} from '../testUtils/renderer-event';

type HandlerResult = OpenPathResult | string | null | undefined;
type Handler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => HandlerResult | Promise<HandlerResult>;
type SyncHandler = (event: Electron.IpcMainEvent, ...args: unknown[]) => void;
const handlers = new Map<string, Handler>();
const syncHandlers = new Map<string, SyncHandler>();
const ipcMain: WindowBootstrapPorts['ipcMain'] = {
  handle: (name, handler) => handlers.set(name, handler),
  on: (name, handler) => syncHandlers.set(name, handler)
};
const electron = () => ({ipcMain, BrowserWindow: {fromWebContents: () => ({profileName: 'work'})}});
const file = import.meta.path;
const directory = `${file}/folder`;
const permissions = createOpenPermissionStore<Electron.WebContents>();
const documents = createRendererDocumentRegistry();
let bell = file;
const warnings: string[][] = [];
const inspections: string[] = [];
let bootstrap: typeof import('../../app/window-bootstrap');

function registeredRendererEvent() {
  const event = rendererEvent();
  documents.registerRenderer(event.sender, event.sender.mainFrame.url);
  return event;
}

beforeAll(async () => {
  const resolve = createRequire(new URL('../../app/window-bootstrap.ts', import.meta.url));
  registerModuleMock('electron', electron);
  registerModuleMock(realpathSync(resolve.resolve('electron')), electron);
  registerModuleMock('../../app/plugins', () => ({
    getDecoratedConfig: () => ({bellSoundURL: bell}),
    getDeprecatedConfig: () => ({})
  }));
  registerModuleMock('../../app/renderer-entries', () => ({rendererEntries: () => []}));
  bootstrap = await import('../../app/window-bootstrap');
  const plugins = await import('../../app/plugins');
  const entries = await import('../../app/renderer-entries');
  bootstrap.registerWindowBootstrap(
    {
      ipcMain,
      ownsDocument: documents.ownsDocument,
      profile: () => 'work',
      getDecoratedConfig: plugins.getDecoratedConfig,
      getDeprecatedConfig: plugins.getDeprecatedConfig,
      rendererEntries: entries.rendererEntries,
      release,
      readFile: async (path) => Bun.file(path).bytes(),
      inspectFile: async (path) => {
        inspections.push(path);
        if (path === directory) return {kind: 'described', directory: true, executable: false};
        if (path.endsWith('.missing')) return {kind: 'missing'};
        return {kind: 'described', directory: false, executable: process.platform === 'win32'};
      },
      permissions
    },
    (channel, category) => warnings.push([channel, category])
  );
});
afterAll(() => mock.restore());

function call(
  channel: string,
  event: Electron.IpcMainInvokeEvent,
  ...args: unknown[]
): HandlerResult | Promise<HandlerResult> {
  const handler = handlers.get(channel);
  if (!handler) throw new Error('Missing IPC handler');
  return handler(event, ...args);
}
function invoke(channel: string, event: Electron.IpcMainEvent, ...args: unknown[]) {
  // SAFETY: rendererEvent supplies the sender and senderFrame used by invoke handlers.
  return call(channel, event as Electron.IpcMainInvokeEvent, ...args);
}
function bootstrapWindow(event: Electron.IpcMainEvent, ...args: unknown[]) {
  const handler = syncHandlers.get('window:bootstrap');
  if (!handler) throw new Error('Missing bootstrap handler');
  handler(event, ...args);
  return event.returnValue;
}
function foreign() {
  const event = registeredRendererEvent();
  Object.assign(event.sender.mainFrame, {url: 'file:///another.html'});
  return event;
}

test.serial('bootstrap requires the registered top frame and no arguments', () => {
  const event = registeredRendererEvent();
  expect(bootstrapWindow(foreign())).toBeNull();
  expect(bootstrapWindow({...event, senderFrame: registeredRendererEvent().senderFrame})).toBeNull();
  expect(bootstrapWindow(event, null)).toBeNull();
  expect(bootstrapWindow(event)).toEqual({
    name: 'work',
    release: release(),
    config: {bellSoundURL: bell},
    entries: [],
    deprecated: {}
  });
});

test.serial('only the owning document can read its configured bell', async () => {
  warnings.length = 0;
  expect(await invoke('window:bell', foreign())).toBeNull();
  expect(await invoke('window:bell', registeredRendererEvent(), file)).toBeNull();
  expect(await invoke('window:bell', registeredRendererEvent())).toBe(
    Buffer.from(await Bun.file(file).bytes()).toString('base64')
  );
  bell = `${file}.missing`;
  try {
    expect(await invoke('window:bell', registeredRendererEvent())).toBeNull();
  } finally {
    bell = file;
    expect(warnings).toEqual([
      ['window:bell', 'unregistered-document'],
      ['window:bell', 'invalid-arguments'],
      ['window:bell', 'ENOENT']
    ]);
  }
});

test.serial('read-only inspection and explicit open each enforce document-scoped grants', async () => {
  warnings.length = 0;
  inspections.length = 0;
  const event = registeredRendererEvent();
  const inspect = (path: string, ...args: unknown[]) => invoke('window:inspectOpenPath', event, path, ...args);
  const open = (path: string, ...args: unknown[]) => invoke('window:openPermittedPath', event, path, ...args);
  const regular: OpenPathResult = {
    kind: 'described',
    directory: false,
    executable: process.platform === 'win32'
  };

  expect(await inspect(file)).toEqual({kind: 'not-permitted'});
  expect(await inspect('')).toEqual({kind: 'not-permitted'});
  expect(await inspect(`${file}\0tail`)).toEqual({kind: 'not-permitted'});
  expect(await open(file)).toEqual({kind: 'not-permitted'});
  const malformed = await inspect(file, 'extra');
  expect(malformed).toEqual({kind: 'not-permitted'});
  expect(await inspect(file)).toEqual({kind: 'not-permitted'});
  expect(inspections).toEqual([]);

  permissions.permitOpen(event.sender, file);
  expect(await invoke('window:inspectOpenPath', registeredRendererEvent(), file)).toEqual({kind: 'not-permitted'});
  const repeatedQueries = await Promise.all([inspect(file), inspect(file)]);
  expect(repeatedQueries).toEqual([regular, regular]);
  expect(permissions.hasOpenPermission(event.sender, file)).toBe(true);
  expect(await open(file)).toEqual(regular);
  expect(await inspect(file)).toEqual({kind: 'not-permitted'});
  expect(await open(file)).toEqual({kind: 'not-permitted'});
  expect(permissions.hasOpenPermission(event.sender, file)).toBe(false);
  expect(inspections).toEqual([file, file, file]);
  expect(warnings).toContainEqual(['window:inspectOpenPath', 'denied']);
  expect(warnings).toContainEqual(['window:openPermittedPath', 'denied']);
});

test.serial('directory launch grants are created only by successful commands and stay per owner', async () => {
  const event = registeredRendererEvent();
  const other = registeredRendererEvent();
  permissions.permitOpen(event.sender, directory);
  permissions.permitOpen(event.sender, directory);
  permissions.permitOpen(event.sender, `${file}.missing`);

  expect(await invoke('window:inspectOpenPath', event, directory)).toEqual({
    kind: 'described',
    directory: true,
    executable: false
  });
  expect(permissions.takeDirectory(event.sender, directory)).toBe(false);
  expect(await invoke('window:openPermittedPath', other, directory)).toEqual({kind: 'not-permitted'});
  expect(await invoke('window:openPermittedPath', event, `${file}.missing`)).toEqual({kind: 'missing'});
  expect(permissions.takeDirectory(event.sender, `${file}.missing`)).toBe(false);
  expect(await invoke('window:openPermittedPath', event, directory)).toEqual({
    kind: 'described',
    directory: true,
    executable: false
  });
  expect(permissions.takeDirectory(other.sender, directory)).toBe(false);
  const directoryGrants = [
    permissions.takeDirectory(event.sender, directory),
    permissions.takeDirectory(event.sender, directory)
  ];
  expect(directoryGrants).toEqual([true, false]);
  expect(await invoke('window:openPermittedPath', event, directory)).toEqual({
    kind: 'described',
    directory: true,
    executable: false
  });
  expect(permissions.takeDirectory(event.sender, directory)).toBe(true);
});

test.serial('the typed request wrapper refuses foreign documents before invoking handlers', async () => {
  const inputs: string[] = [];
  const {ipcMain: ipc} = await import('electron');
  warnings.length = 0;
  rendererRequests(ipc, documents.ownsDocument, (channel, category) => warnings.push([channel, category])).handle(
    'clipboard.writeText',
    (_event, text) => {
      inputs.push(text);
    }
  );
  expect(() => invoke('clipboard.writeText', foreign(), 'rejected')).toThrow('Unrecognized renderer');
  expect(() => invoke('clipboard.writeText', registeredRendererEvent(), false)).toThrow('Invalid command arguments');
  expect(warnings).toEqual([
    ['clipboard.writeText', 'unregistered-document'],
    ['clipboard.writeText', 'invalid-arguments']
  ]);
  expect(inputs).toEqual([]);
  await invoke('clipboard.writeText', registeredRendererEvent(), 'accepted');
  expect(inputs).toEqual(['accepted']);
});

test('open replies expose only public file flags and outcome categories', () => {
  const described = {kind: 'described', directory: true, executable: false, path: file} as const;
  expect(bootstrap.openPathReply(described)).toEqual({kind: 'described', directory: true, executable: false});
  for (const kind of ['missing', 'denied', 'unavailable', 'not-permitted'] as const) {
    const failure = {kind, cause: new Error(file)};
    expect(bootstrap.openPathReply(failure)).toEqual({kind});
  }
});
