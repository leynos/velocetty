/** @file Verifies the per-session OSC 52 mode bridge using fake windows.
 * Connect the handler in session-osc52-mode.ts to the renderer policy.
 */
import {beforeAll, beforeEach, expect, test} from 'bun:test';
import defaultConfiguration from '../../app/config/config-default.json';

import type {Osc52Mode} from '@shared/types/clipboard';
import {createWindowClipboardConsentLimiter, paneClipboard} from '../../lib/utils/osc52';
import {createOsc52ProtocolHandler} from '../../lib/utils/osc52-protocol';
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

test('the bundled default keeps a profile without an override off through IPC and policy', async () => {
  const defaultProfile = defaultConfiguration.config.profiles.find(({name}) => name === 'default');
  expect(defaultProfile?.config).toEqual({});
  expect(defaultConfiguration.config.osc52).toBe('off');

  profileNames = ['default'];
  modes.set('default', defaultConfiguration.config.osc52);
  windowsBySender.set(senderOne, {sessions: new Map([['default-session', {profile: 'default'}]])});
  setConfiguration();

  const writes: string[] = [];
  const readMode = async () => invoke(senderOne, 'default-session');
  const policy = paneClipboard(
    {
      isActive: () => true,
      mode: readMode,
      confirmRead: async () => true,
      now: () => 0,
      read: async () => 'synthetic clipboard text'
    },
    {
      isActive: () => true,
      mode: readMode,
      write: async (text) => {
        writes.push(text);
      }
    },
    createWindowClipboardConsentLimiter()
  );
  const handle = createOsc52ProtocolHandler({
    policy,
    report: () => {},
    reply: () => {}
  });
  try {
    expect(invoke(senderOne, 'default-session')).toBe('off');
    await handle('c;YQ==');
    expect(writes).toEqual([]);
  } finally {
    policy.dispose();
  }
});

test('successful clipboard mode lookup reports only the mode and has no clipboard effects', () => {
  profileNames = ['prompted'];
  modes.set('prompted', 'ask');
  windowsBySender.set(senderOne, {sessions: new Map([['prompted-session', {profile: 'prompted'}]])});
  setConfiguration();

  const reads: string[] = [];
  const writes: string[] = [];
  const clipboard = getElectronMock().clipboard;
  if (!clipboard) throw new Error('Expected an Electron clipboard mock.');
  const originalReadText = clipboard.readText;
  const originalWriteText = clipboard.writeText;
  Object.assign(clipboard, {
    readText: () => {
      reads.push('read');
      return 'synthetic clipboard text';
    },
    writeText: (text: string) => writes.push(text)
  });
  const warnings: unknown[][] = [];
  const originalWarn = console.warn;
  console.warn = (...values: unknown[]) => warnings.push(values);
  try {
    expect(invoke(senderOne, 'prompted-session')).toBe('ask');
  } finally {
    console.warn = originalWarn;
    clipboard.readText = originalReadText;
    clipboard.writeText = originalWriteText;
  }

  expect(warnings).toEqual([]);
  expect(reads).toEqual([]);
  expect(writes).toEqual([]);
});

test('logs only a fixed category and error class when plug-in configuration throws', () => {
  profileNames = ['private-profile'];
  windowsBySender.set(senderOne, {
    sessions: new Map([['private-session-id', {profile: 'private-profile'}]])
  });
  Object.assign(getElectronMock().app, {
    plugins: {
      getDecoratedConfig: () => {
        throw new Error('clipboard payload and private session details');
      }
    }
  });

  const warnings: unknown[][] = [];
  const originalWarn = console.warn;
  console.warn = (...values: unknown[]) => warnings.push(values);
  try {
    expect(invoke(senderOne, 'private-session-id')).toBe('off');
  } finally {
    console.warn = originalWarn;
  }

  expect(warnings).toEqual([['clipboard.getSessionOsc52Mode', 'plugin-config-failed', 1, 'Error']]);
  const diagnostic = JSON.stringify(warnings);
  expect(diagnostic).not.toContain('private-session-id');
  expect(diagnostic).not.toContain('private-profile');
  expect(diagnostic).not.toContain('clipboard payload');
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
