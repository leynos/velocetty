/** @file Verifies main-process RPC server lifecycle and IPC routing. */
import {EventEmitter} from 'node:events';

import {beforeAll, beforeEach, expect, mock, spyOn, test} from 'bun:test';

import {asCommandId} from '@shared/types/commands';

import {formatCommandExecutedMarker} from '../../app/config/e2e-keymap-probe';
import {silentMarkerSink} from '../../app/config/e2e-marker-sink';

import {getElectronMock, registerElectronMock, resetElectronMock} from '../testUtils/electron-path';
import {importFresh} from '../testUtils/import-fresh';
import {registerModuleMock} from '../testUtils/mock-module';

type IpcMainListener = (event: Electron.IpcMainEvent, payload: {ev: string; data?: unknown}) => void;
import {ownsRendererEvent, rendererEvent} from '../testUtils/renderer-event';
function ownedEvent(source: FakeWebContents) {
  const event = rendererEvent();
  Object.assign(event, {sender: source, senderFrame: source.mainFrame});
  return event;
}
const ipcMainOnMock = mock((_channel: string, _listener: IpcMainListener) => {});
const ipcMainRemoveListenerMock = mock((_channel: string, _listener: IpcMainListener) => {});

registerModuleMock('uuid', () => ({
  v4: () => 'test-rpc-id'
}));

// eslint-disable-next-line unicorn/prefer-event-target -- The Electron WebContents fixture must preserve EventEmitter's `emit` behavior.
class FakeWebContents extends EventEmitter {
  id = 17;
  mainFrame = {url: 'file:///app/index.html'};
  send = mock((..._args: unknown[]) => {});
  removeAllListeners = mock(() => super.removeAllListeners());
}

const createWindowStub = () => {
  const webContents = new FakeWebContents();
  const ownsDocument = ownsRendererEvent(ownedEvent(webContents));
  let isDestroyed = false;

  const win = {
    profileName: 'default-profile',
    webContents,
    isDestroyed: () => isDestroyed,
    // The server only forwards the two full-screen transitions; no test drives
    // them here, so the registration itself is all this stub has to support.
    on: (_event: 'enter-full-screen' | 'leave-full-screen', _listener: () => void) => {}
  };

  return {
    win,
    webContents,
    ownsDocument,
    setDestroyed: (value: boolean) => {
      isDestroyed = value;
    }
  };
};

/**
 * Builds the sink the server reports through, recording what it receives.
 *
 * The server must not read the environment or the console: the sink is the
 * only route a marker takes, so a line this object holds is a line the lane
 * would have seen.
 *
 * @returns The sink plus the lines it recorded, in order.
 */
const createRecordingSink = () => {
  const lines: string[] = [];
  return {
    lines,
    sink: (line: string) => {
      lines.push(line);
    }
  };
};

let Server: typeof import('../../app/rpc').Server;

beforeAll(async () => {
  registerElectronMock();
  resetElectronMock();
  const electronMock = getElectronMock();
  electronMock.ipcMain.on = ipcMainOnMock;
  electronMock.ipcMain.removeListener = ipcMainRemoveListenerMock;
  ({Server} = await importFresh<typeof import('../../app/rpc')>('../../app/rpc', 'rpc_server_unit'));
});

beforeEach(() => {
  ipcMainOnMock.mockClear();
  ipcMainRemoveListenerMock.mockClear();
});

test('registers IPC channel and emits init after renderer loads', () => {
  const {win, webContents, ownsDocument} = createWindowStub();
  const server = new Server(win, silentMarkerSink, ownsDocument);

  expect(ipcMainOnMock).toHaveBeenCalledWith(server.id, expect.any(Function));

  webContents.emit('did-finish-load');

  expect(webContents.send).toHaveBeenCalledWith('init', server.id, 'default-profile');

  server.destroy();
});

test('reports renderer readiness to the sink it was given', () => {
  const {win, webContents, ownsDocument} = createWindowStub();
  const {lines, sink} = createRecordingSink();
  const server = new Server(win, sink, ownsDocument);

  webContents.emit('did-finish-load');

  // The readiness marker is the lane's evidence that the page loaded, and the
  // sink is the only route it takes.
  expect(lines).toEqual(['[e2e] renderer-ready']);
  server.destroy();
});

test('reports a high-severity renderer message to the sink it was given', () => {
  const {win, webContents, ownsDocument} = createWindowStub();
  const {lines, sink} = createRecordingSink();
  const server = new Server(win, sink, ownsDocument);

  webContents.emit('console-message', {level: 'error', message: 'boom', lineNumber: 42, sourceId: 'app.js'});

  // The line names where the renderer failed, so the lane's log is diagnosable
  // without a second channel.
  expect(lines).toEqual(['[e2e][renderer-error] app.js:42 boom']);
  server.destroy();
});

test('ignores a renderer message below the error level', () => {
  const {win, webContents, ownsDocument} = createWindowStub();
  const {lines, sink} = createRecordingSink();
  const server = new Server(win, sink, ownsDocument);

  webContents.emit('console-message', {level: 'warning', message: 'just a warning', lineNumber: 7, sourceId: 'app.js'});

  expect(lines).toEqual([]);
  server.destroy();
});

test('a silent sink reports nothing, as a shipped build requires', () => {
  const logSpy = spyOn(console, 'log').mockImplementation(() => {});
  const errorSpy = spyOn(console, 'error').mockImplementation(() => {});
  try {
    const {win, webContents, ownsDocument} = createWindowStub();
    const server = new Server(win, silentMarkerSink, ownsDocument);

    webContents.emit('did-finish-load');
    webContents.emit('console-message', {level: 'error', message: 'boom', lineNumber: 42, sourceId: 'app.js'});

    // Only the markers are asserted: other suites share the console, so an
    // unrelated line must not be mistaken for the server reporting.
    expect(logSpy.mock.calls).not.toContainEqual(['[e2e] renderer-ready']);
    expect(errorSpy.mock.calls).not.toContainEqual(['[e2e][renderer-error] app.js:42 boom']);
    // The page still receives its init message.
    expect(webContents.send).toHaveBeenCalledWith('init', server.id, 'default-profile');
    server.destroy();
  } finally {
    logSpy.mockRestore();
    errorSpy.mockRestore();
  }
});

test('routes renderer-to-main events through typed listeners', () => {
  const {win, ownsDocument, webContents} = createWindowStub();
  const server = new Server(win, silentMarkerSink, ownsDocument);

  const commandListener = mock((_command: string) => {});
  server.on('command', commandListener);

  server.ipcListener(ownedEvent(webContents), {ev: 'command', data: asCommandId('tab:new')});

  expect(commandListener).toHaveBeenCalledWith('tab:new');

  server.destroy();
});

test('a command carrying a press token prints that token, and leaves none behind', () => {
  const {win, ownsDocument, webContents} = createWindowStub();
  const server = new Server(win, silentMarkerSink, ownsDocument);
  const markers: string[] = [];
  server.on('command', (command) => markers.push(formatCommandExecutedMarker(command)));

  // The first press's command lands while the second press is running, and it
  // still prints its own token: attribution comes from the message, not from
  // whichever press happens to be current.
  server.ipcListener(ownedEvent(webContents), {
    ev: 'command',
    data: asCommandId('window:new'),
    pressToken: '#1'
  });
  server.ipcListener(ownedEvent(webContents), {
    ev: 'command',
    data: asCommandId('window:new'),
    pressToken: '#2'
  });
  // A message with no token, which is every message a real renderer sends, is
  // untagged: the previous press's token must not survive its dispatch.
  server.ipcListener(ownedEvent(webContents), {ev: 'command', data: asCommandId('window:new')});

  expect(markers).toEqual([
    '[e2e] command-executed window:new press=#1',
    '[e2e] command-executed window:new press=#2',
    '[e2e] command-executed window:new'
  ]);

  server.destroy();
});

test('a press token that is not a string is ignored rather than echoed', () => {
  const {win, ownsDocument, webContents} = createWindowStub();
  const server = new Server(win, silentMarkerSink, ownsDocument);
  const markers: string[] = [];
  server.on('command', (command) => markers.push(formatCommandExecutedMarker(command)));

  // The token arrives over IPC, so it is parsed rather than trusted.
  server.ipcListener(ownedEvent(webContents), {
    ev: 'command',
    data: asCommandId('window:new'),
    pressToken: 42
  });

  expect(markers).toEqual(['[e2e] command-executed window:new']);

  server.destroy();
});

test('emits events to renderer only while window is alive', () => {
  const {win, webContents, ownsDocument, setDestroyed} = createWindowStub();
  const server = new Server(win, silentMarkerSink, ownsDocument);

  expect(server.emit('reload')).toBe(true);
  expect(webContents.send).toHaveBeenCalledWith(server.id, {ch: 'reload', data: undefined});

  setDestroyed(true);
  expect(server.emit('reload')).toBe(false);

  server.destroy();
});

test('destroy removes listeners from emitter, webContents, and ipcMain', () => {
  const {win, webContents, ownsDocument} = createWindowStub();
  const server = new Server(win, silentMarkerSink, ownsDocument);

  const listener = mock(() => {});
  server.on('close', listener);

  server.destroy();

  expect(webContents.removeAllListeners).toHaveBeenCalledTimes(1);
  expect(ipcMainRemoveListenerMock).toHaveBeenCalledWith(server.id, expect.any(Function));
});

test('only the owning document can dispatch schema-valid RPC payloads', () => {
  const {win, ownsDocument, webContents} = createWindowStub();
  const {sink, lines} = createRecordingSink();
  const warnings: Array<[string, string, number?]> = [];
  const server = new Server(win, sink, ownsDocument, (channel, category, senderId) =>
    warnings.push([channel, category, senderId])
  );
  const received: unknown[] = [];
  server.on('new', (options) => received.push(options));
  server.on('command', (command) => lines.push(formatCommandExecutedMarker(command)));
  const owned = ownedEvent(webContents);
  const foreign = ownedEvent(createWindowStub().webContents);
  const command = {ev: 'command', data: asCommandId('tab:new')} as const;
  try {
    expect(server.ipcListener(foreign, command)).toBe(false);
    expect(server.ipcListener({...owned, senderFrame: foreign.senderFrame}, command)).toBe(false);
    // @ts-expect-error IPC can deliver a malformed top-level envelope despite its TypeScript type.
    expect(server.ipcListener(owned, null)).toBe(false);
    // @ts-expect-error The transport must also reject executable overrides arriving without type checks.
    expect(server.ipcListener(owned, {ev: 'new', data: {shell: 'override'}})).toBe(false);
    expect(server.ipcListener(owned, {ev: 'command', data: asCommandId('')})).toBe(false);
    expect(received).toEqual([]);
    expect(lines).toEqual([]);
    server.ipcListener(owned, {ev: 'new', data: {rows: 24}});
    server.ipcListener(owned, command);
    expect(warnings).toEqual([
      ['window:event', 'unregistered-document', 17],
      ['window:event', 'unregistered-document', 17],
      ['window:event', 'invalid-event', 17],
      ['window:event', 'invalid-event', 17],
      ['window:event', 'invalid-event', 17]
    ]);
    expect(received).toEqual([{rows: 24}]);
    expect(lines).toEqual(['[e2e] command-executed tab:new']);
  } finally {
    server.destroy();
  }
});
