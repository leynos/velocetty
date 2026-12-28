/** @file Verify the registered document, frame identity and closed command set. */
import path from 'node:path';
import type {IpcMain, IpcMainInvokeEvent} from 'electron';
import type {BrowserWindowConstructorOptions} from 'electron';
import {createTerminalWindow} from '../../app/ui/terminal-window';
import {expect, test} from 'bun:test';
import {createRendererDocumentRegistry, rendererRequests} from '../../app/renderer-requests';
import {validEvent} from '../../app/ipc/events';
import {requestSchemas} from '../../app/ipc/commands';
import {ownsRendererEvent, rendererEvent} from '../testUtils/renderer-event';

// SAFETY: Renderer IPC events expose the same fields required by invoke handlers in this fixture.
const invokeEvent = (event: Electron.IpcMainEvent): IpcMainInvokeEvent => event as IpcMainInvokeEvent;

test('a registry authorizes only the registered main frame at its expected URL', () => {
  const event = rendererEvent();
  const registry = createRendererDocumentRegistry();
  registry.registerRenderer(event.sender, event.sender.mainFrame.url);

  expect(registry.ownsDocument(event)).toBe(true);
  expect(registry.ownsDocument({...event, senderFrame: null})).toBe(false);
  expect(registry.ownsDocument(rendererEvent())).toBe(false);
  expect(registry.ownsDocument({...event, senderFrame: rendererEvent().senderFrame})).toBe(false);
  Object.assign(event.sender.mainFrame, {url: 'file:///other.html'});
  expect(registry.ownsDocument(event)).toBe(false);
});

test('rendererRequests rejects unregistered senders and subframes through its owner port', () => {
  type Handler = Parameters<IpcMain['handle']>[1];
  const handlers = new Map<string, Handler>();
  const ipc: Pick<IpcMain, 'handle'> = {
    handle: (channel, handler) => {
      handlers.set(channel, handler);
    }
  };
  const trusted = rendererEvent();
  const ownsDocument = ownsRendererEvent(trusted);
  const warnings: Array<[string, string, number?]> = [];
  rendererRequests(ipc, ownsDocument, (channel, category, senderId) =>
    warnings.push([channel, category, senderId])
  ).handle('clipboard.readText', () => 'copied text');
  const handler = handlers.get('clipboard.readText');
  if (!handler) throw new Error('Expected a registered clipboard handler.');

  expect(handler(invokeEvent(trusted))).toBe('copied text');
  expect(() => handler(invokeEvent(rendererEvent()))).toThrow('Unrecognized renderer');
  expect(() => handler(invokeEvent({...trusted, senderFrame: rendererEvent().senderFrame}))).toThrow(
    'Unrecognized renderer'
  );
  expect(warnings).toEqual([
    ['clipboard.readText', 'unregistered-document', 17],
    ['clipboard.readText', 'unregistered-document', 17]
  ]);
});
test('reject unknown capabilities and unexpected argument shapes', () => {
  expect(Object.hasOwn(requestSchemas, 'child_process.exec')).toBe(false);
  expect(requestSchemas['clipboard.readText'].safeParse(['unexpected']).success).toBe(false);
  expect(requestSchemas['clipboard.writeText'].safeParse([false]).success).toBe(false);
  expect(requestSchemas.getDecoratedConfig.safeParse(['']).success).toBe(false);
});

test('the bridge accepts only the supported session input modes', () => {
  const input = {uid: 'active', data: 'my file'};
  expect(validEvent('data', input)).toBe(true);
  for (const escaped of [true, false, 'executable']) {
    expect(validEvent('data', {...input, escaped})).toBe(true);
  }
  for (const escaped of ['insert', 'true', 'command', 1, null]) {
    expect(validEvent('data', {...input, escaped})).toBe(false);
  }
});

test('decorated terminal windows always receive the restricted preload and sandbox flags', () => {
  class WindowDouble {
    constructor(readonly options: BrowserWindowConstructorOptions) {}
  }
  const webPreferences = {contextIsolation: false, sandbox: false, nodeIntegration: true, preload: 'different.cjs'};
  const root = path.resolve('app');
  const {options} = createTerminalWindow(WindowDouble, {width: 820, webPreferences}, root);
  expect(options.width).toBe(820);
  expect(options.webPreferences).toEqual({
    nodeIntegration: false,
    contextIsolation: true,
    sandbox: true,
    navigateOnDragDrop: false,
    preload: path.join(root, 'preload.cjs')
  });
});

test('renderer decorators can select a profile but cannot override its shell', () => {
  const session = {profile: 'work', rows: 24, cols: 80};
  expect(validEvent('new', session)).toBe(true);
  expect(validEvent('new', {...session, shell: 'custom'})).toBe(false);
  expect(validEvent('new', {...session, shellArgs: ['--login']})).toBe(false);
});

test('session requests allow only an optional UUID for launch correlation', () => {
  const requestId = crypto.randomUUID();
  expect(validEvent('new', {})).toBe(true);
  expect(validEvent('new', {requestId})).toBe(true);
  expect(validEvent('new', {requestId, uid: requestId})).toBe(false);
  for (const invalid of ['not-a-uuid', '', 42, null]) {
    expect(validEvent('new', {requestId: invalid})).toBe(false);
  }
});

test('the packaged main process uses the same event validator as the preload', async () => {
  const source = await Bun.file('shared/src/ipc/events.ts').text();
  expect(await Bun.file('app/ipc/events.ts').text()).toBe(source);
});
