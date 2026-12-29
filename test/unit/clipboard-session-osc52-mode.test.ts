/** @file Verifies the per-session OSC 52 mode bridge using fake windows. */
import {beforeAll, beforeEach, expect, test} from 'bun:test';

import type {Osc52Mode} from '@shared/types/clipboard';
import {ipcResponseSchemas} from '../../lib/transport/ipc-schemas';
import type {IpcHandleListener} from '../testUtils/electron-path';
import {getElectronMock, registerElectronMock, resetElectronMock} from '../testUtils/electron-path';
import {importFresh} from '../testUtils/import-fresh';

type SessionFixture = Readonly<{profile: string}>;
type WindowFixture = Readonly<{sessions: Map<string, SessionFixture>}>;

const command = 'clipboard.getSessionOsc52Mode';
const senderOne = createSenderFixture(1);
const senderTwo = createSenderFixture(2);

let handlers: Map<string, IpcHandleListener>;
let profileNames: string[];
let modes: Map<string, unknown>;
let windowsBySender: Map<Electron.WebContents, WindowFixture>;
let registerClipboardIpcHandlers: () => void;

function createSenderFixture(id: number): Electron.WebContents {
  // SAFETY: the adapter uses this fake only as an identity key for the owning
  // window; it never calls WebContents methods on the fixture.
  return {id} as Electron.WebContents;
}

function makeIpcEvent(sender: Electron.WebContents): Electron.IpcMainEvent {
  return {
    preventDefault: () => {},
    defaultPrevented: false,
    frameId: 0,
    ports: [],
    processId: 0,
    reply: () => {},
    returnValue: null,
    sender,
    senderFrame: null,
    type: 'frame'
  };
}

const handlerFor = (channel: string): IpcHandleListener => {
  const handler = handlers.get(channel);
  if (!handler) {
    throw new Error(`Expected a handler for ${channel}.`);
  }
  return handler;
};

const invoke = (sender: Electron.WebContents, uid: unknown): Osc52Mode => {
  return ipcResponseSchemas[command].parse(handlerFor(command)(makeIpcEvent(sender), uid));
};

const setWindowLookup = () => {
  Object.assign(getElectronMock().BrowserWindow, {
    fromWebContents: (sender: Electron.WebContents): WindowFixture | null => windowsBySender.get(sender) ?? null
  });
};

const setConfiguration = () => {
  Object.assign(getElectronMock().app, {
    config: {getConfig: () => ({profiles: profileNames.map((name) => ({name}))})},
    plugins: {getDecoratedConfig: (profile: string) => ({osc52: modes.get(profile)})}
  });
};

beforeAll(async () => {
  handlers = new Map();
  resetElectronMock();
  registerElectronMock();
  getElectronMock().ipcMain.handle = (channel, handler) => {
    handlers.set(channel, handler);
  };

  ({registerClipboardIpcHandlers} = await importFresh<typeof import('../../app/clipboard')>(
    '../../app/clipboard',
    'clipboard_session_osc52_mode_unit'
  ));
});

beforeEach(() => {
  handlers.clear();
  profileNames = [];
  modes = new Map();
  windowsBySender = new Map();
  setWindowLookup();
  setConfiguration();
  registerClipboardIpcHandlers();
});

test('returns the configured mode for the session in the invoking window', () => {
  profileNames = ['trusted', 'prompted'];
  modes.set('trusted', 'write');
  modes.set('prompted', 'ask');
  windowsBySender.set(senderOne, {
    sessions: new Map([
      ['first', {profile: 'trusted'}],
      ['second', {profile: 'prompted'}]
    ])
  });
  setConfiguration();

  expect(invoke(senderOne, 'first')).toBe('write');
  expect(invoke(senderOne, 'second')).toBe('ask');
});

test('does not resolve a uid from another window session map', () => {
  profileNames = ['trusted'];
  modes.set('trusted', 'write');
  windowsBySender.set(senderOne, {sessions: new Map()});
  windowsBySender.set(senderTwo, {sessions: new Map([['private', {profile: 'trusted'}]])});
  setConfiguration();

  expect(invoke(senderOne, 'private')).toBe('off');
  expect(invoke(senderTwo, 'private')).toBe('write');
});

test('fails closed for missing windows, sessions, or removed profiles', () => {
  profileNames = ['present'];
  modes.set('present', 'ask');
  windowsBySender.set(senderOne, {
    sessions: new Map([
      ['present', {profile: 'present'}],
      ['removed', {profile: 'removed'}]
    ])
  });
  setConfiguration();

  expect(invoke(senderTwo, 'present')).toBe('off');
  expect(invoke(senderOne, 'unknown')).toBe('off');
  expect(invoke(senderOne, 'removed')).toBe('off');
});

test('fails closed when configuration resolution throws or returns an invalid mode', () => {
  profileNames = ['broken', 'invalid'];
  windowsBySender.set(senderOne, {
    sessions: new Map([
      ['broken', {profile: 'broken'}],
      ['invalid', {profile: 'invalid'}]
    ])
  });
  Object.assign(getElectronMock().app, {
    plugins: {
      getDecoratedConfig: (profile: string) => {
        if (profile === 'broken') {
          throw new Error('fixture failure');
        }
        return {osc52: 'unexpected'};
      }
    }
  });

  expect(invoke(senderOne, 'broken')).toBe('off');
  expect(invoke(senderOne, 'invalid')).toBe('off');
});

test('rejects a non-string uid at the IPC boundary', () => {
  expect(invoke(senderOne, null)).toBe('off');
});

test('validates only the restricted OSC 52 mode values at the transport boundary', () => {
  const schema = ipcResponseSchemas[command];
  expect(schema.parse('off')).toBe('off');
  expect(schema.parse('write')).toBe('write');
  expect(schema.parse('ask')).toBe('ask');
  expect(schema.safeParse('read').success).toBe(false);
});
